import fs from "node:fs/promises";
import path from "node:path";
import {
  CROSS_PC_ID_PATTERN,
  CROSS_PC_VERSION,
  PC_CLAIMS_FORMAT,
  PC_HANDOFF_FORMAT,
  PC_SNAPSHOT_FORMAT,
  type PcClaim,
  type PcHandoffFile,
  type PcSnapshot,
} from "../../shared/cross-pc-types";
import { isUnderRoot } from "../../shared/logical-path";
import { writeFileAtomic } from "./atomic-write";

export interface PcStamp {
  mtimeMs: number;
  size: number;
}

export type OtherPcRead =
  | { hostId: string; status: "unchanged"; stamp: PcStamp }
  | { hostId: string; status: "read"; stamp: PcStamp; snapshot: PcSnapshot }
  | { hostId: string; status: "broken" | "skip"; stamp: PcStamp };

export type ClaimsRead =
  | { hostId: string; status: "unchanged"; stamp: PcStamp }
  | { hostId: string; status: "read"; stamp: PcStamp; claims: PcClaim[] }
  | { hostId: string; status: "broken" | "skip"; stamp: PcStamp };

export interface DriveStoreOptions {
  base: string;
  hostId: string;
  now?(): number;
  log?(message: string, error?: unknown): void;
}

const TMP_MAX_AGE_MS = 60_000;
const HANDOFF_REL = /^handoffs\/([A-Za-z0-9-]{1,64})\.json$/;

function isCode(error: unknown, ...codes: string[]): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && codes.includes(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStringOrNull(value: unknown): boolean {
  return value === null || isString(value);
}

function isCountOrNull(value: unknown): boolean {
  return value === null || typeof value === "number";
}

// Other PCs' files are untrusted: check every field the home card, the handoff panel and
// buildHandoffPrompt dereference, so one malformed file cannot throw during render.

function isGitSummary(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.branch) &&
    isString(value.head) &&
    isStringOrNull(value.remote) &&
    isCountOrNull(value.changedCount) &&
    isCountOrNull(value.ahead) &&
    isCountOrNull(value.behind)
  );
}

function isSessionSummary(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const { project, lastPrompt, git } = value;
  return (
    isString(value.sessionId) &&
    CROSS_PC_ID_PATTERN.test(value.sessionId) &&
    isString(value.label) &&
    isString(value.lastActivityAt) &&
    isStringOrNull(value.workProject) &&
    isRecord(project) &&
    isString(project.name) &&
    isString(project.path) &&
    (project.pathKind === "logical" || project.pathKind === "absolute") &&
    (lastPrompt === null || (isRecord(lastPrompt) && isString(lastPrompt.text) && isString(lastPrompt.at))) &&
    (git === null || isGitSummary(git))
  );
}

function isHandoffPrompt(value: unknown): boolean {
  return value === null || (isRecord(value) && isString(value.text) && isString(value.at) && typeof value.truncated === "boolean");
}

function isHandoffReply(value: unknown): boolean {
  return (
    value === null ||
    (isRecord(value) && isStringOrNull(value.text) && isString(value.at) && typeof value.truncated === "boolean")
  );
}

function isHandoffGit(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value) || !isGitSummary(value)) return false;
  const files = value.changedFiles;
  return files === null || (Array.isArray(files) && files.every((f) => isRecord(f) && isString(f.status) && isString(f.path)));
}

function isClaim(value: unknown): value is PcClaim {
  return (
    isRecord(value) &&
    isString(value.sourceHostId) &&
    CROSS_PC_ID_PATTERN.test(value.sourceHostId) &&
    isString(value.sourceSessionId) &&
    CROSS_PC_ID_PATTERN.test(value.sourceSessionId) &&
    isString(value.claimedAt) &&
    isString(value.sourceLastActivityAt)
  );
}

/** Only the four claim fields survive, so nothing else in a claims.json reaches the renderer. */
function pickClaim(c: PcClaim): PcClaim {
  return {
    sourceHostId: c.sourceHostId,
    sourceSessionId: c.sourceSessionId,
    claimedAt: c.claimedAt,
    sourceLastActivityAt: c.sourceLastActivityAt,
  };
}

/** "broken" when unusable, "skip" when it is not a v1 claims file of `hostId`. */
function parseClaims(text: string, hostId: string): PcClaim[] | "broken" | "skip" {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return "broken";
  }
  if (!isRecord(data)) return "broken";
  if (data.format !== PC_CLAIMS_FORMAT || data.version !== CROSS_PC_VERSION) return "skip";
  if (data.hostId !== hostId || !Array.isArray(data.claims)) return "skip";
  if (!isString(data.writtenAt)) return "broken";
  return data.claims.filter(isClaim).map(pickClaim);
}

/** The only module that touches Google Drive paths. Writes stay inside the own PC folder. */
export class DriveStore {
  readonly ownDir: string;
  private readonly pcsDir: string;
  private readonly now: () => number;
  private readonly log: (message: string, error?: unknown) => void;

  constructor(private readonly options: DriveStoreOptions) {
    // An id such as ".." would put the own folder at the base, and clearOwn would delete every PC's folder.
    if (!CROSS_PC_ID_PATTERN.test(options.hostId)) throw new Error(`Invalid host id: ${JSON.stringify(options.hostId)}`);
    this.pcsDir = path.join(options.base, "pcs");
    this.ownDir = path.join(this.pcsDir, options.hostId);
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
  }

  async cleanupTmp(): Promise<void> {
    for (const dir of [this.ownDir, path.join(this.ownDir, "handoffs")]) {
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch (error) {
        if (isCode(error, "ENOENT", "ENOTDIR")) continue;
        throw error;
      }
      for (const name of names) {
        if (!name.endsWith(".tmp")) continue;
        const file = path.join(dir, name);
        try {
          const stat = await fs.stat(file);
          if (stat.isFile() && this.now() - stat.mtimeMs > TMP_MAX_AGE_MS) await fs.rm(file, { force: true });
        } catch (error) {
          if (!isCode(error, "ENOENT")) throw error;
        }
      }
    }
  }

  async write(rel: string, text: string): Promise<void> {
    const target = this.resolveOwn(rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await writeFileAtomic(target, text, { retry: true });
  }

  async remove(rel: string): Promise<void> {
    const target = this.resolveOwn(rel);
    try {
      await fs.unlink(target);
    } catch (error) {
      if (!isCode(error, "ENOENT")) throw error;
    }
  }

  async listOwnHandoffIds(): Promise<string[]> {
    let names: string[];
    try {
      names = await fs.readdir(path.join(this.ownDir, "handoffs"));
    } catch (error) {
      if (isCode(error, "ENOENT", "ENOTDIR")) return [];
      throw error;
    }
    const ids: string[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -".json".length);
      if (CROSS_PC_ID_PATTERN.test(id)) ids.push(id);
    }
    return ids;
  }

  async listOtherPcs(known: ReadonlyMap<string, PcStamp>): Promise<OtherPcRead[]> {
    const results: OtherPcRead[] = [];
    for (const { hostId, file, stamp } of await this.statPcFiles("pc.json", false)) {
      const prev = known.get(hostId);
      if (prev && prev.mtimeMs === stamp.mtimeMs && prev.size === stamp.size) {
        results.push({ hostId, status: "unchanged", stamp });
        continue;
      }
      results.push(await this.readSnapshot(hostId, file, stamp));
    }
    return results;
  }

  /** Every PC's claims.json, the own one included. Read only: other PCs' files are never written. */
  async listClaims(known: ReadonlyMap<string, PcStamp>): Promise<ClaimsRead[]> {
    const results: ClaimsRead[] = [];
    for (const { hostId, file, stamp } of await this.statPcFiles("claims.json", true)) {
      const prev = known.get(hostId);
      if (prev && prev.mtimeMs === stamp.mtimeMs && prev.size === stamp.size) {
        results.push({ hostId, status: "unchanged", stamp });
        continue;
      }
      let text: string;
      try {
        text = await fs.readFile(file, "utf8");
      } catch {
        results.push({ hostId, status: "broken", stamp });
        continue;
      }
      const parsed = parseClaims(text, hostId);
      results.push(typeof parsed === "string" ? { hostId, status: parsed, stamp } : { hostId, status: "read", stamp, claims: parsed });
    }
    return results;
  }

  /** The own claims; a missing, broken or foreign file reads as an empty list to start again from. */
  async readOwnClaims(): Promise<PcClaim[]> {
    let text: string;
    try {
      text = await fs.readFile(path.join(this.ownDir, "claims.json"), "utf8");
    } catch (error) {
      if (!isCode(error, "ENOENT", "ENOTDIR")) this.log("Cannot read the own claims.json; starting again", error);
      return [];
    }
    const parsed = parseClaims(text, this.options.hostId);
    if (typeof parsed !== "string") return parsed;
    this.log(`The own claims.json is ${parsed === "broken" ? "broken" : "not a v1 claims file"}; starting again`);
    return [];
  }

  async readHandoff(hostId: string, sessionId: string): Promise<PcHandoffFile | null> {
    if (!CROSS_PC_ID_PATTERN.test(hostId) || !CROSS_PC_ID_PATTERN.test(sessionId)) return null;
    const file = path.join(this.pcsDir, hostId, "handoffs", `${sessionId}.json`);
    let data: unknown;
    try {
      data = JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
      return null;
    }
    if (!isRecord(data)) return null;
    if (data.format !== PC_HANDOFF_FORMAT || data.version !== CROSS_PC_VERSION) return null;
    if (data.hostId !== hostId) return null;
    if (!isSessionSummary(data.session) || data.session.sessionId !== sessionId) return null;
    if (!isString(data.pcName) || typeof data.replyMatchesPrompt !== "boolean") return null;
    if (!isHandoffPrompt(data.lastPrompt) || !isHandoffReply(data.lastReply) || !isHandoffGit(data.git)) return null;
    return data as unknown as PcHandoffFile;
  }

  async clearOwn(): Promise<void> {
    await fs.rm(this.ownDir, { recursive: true, force: true });
  }

  /** The PC folders (valid ids only) that hold `name`, with its stamp. */
  private async statPcFiles(
    name: "pc.json" | "claims.json",
    includeOwn: boolean,
  ): Promise<Array<{ hostId: string; file: string; stamp: PcStamp }>> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(this.pcsDir, { withFileTypes: true });
    } catch (error) {
      if (!isCode(error, "ENOENT")) throw error;
      // No pcs folder: fine when the base exists (first PC), an error when the base itself is gone.
      await fs.stat(this.options.base);
      return [];
    }
    const found: Array<{ hostId: string; file: string; stamp: PcStamp }> = [];
    for (const entry of entries) {
      const hostId = entry.name;
      if (!entry.isDirectory() || !CROSS_PC_ID_PATTERN.test(hostId)) continue;
      if (!includeOwn && hostId === this.options.hostId) continue;
      const file = path.join(this.pcsDir, hostId, name);
      try {
        const stat = await fs.stat(file);
        found.push({ hostId, file, stamp: { mtimeMs: stat.mtimeMs, size: stat.size } });
      } catch (error) {
        if (!isCode(error, "ENOENT", "ENOTDIR")) this.log(`Cannot stat ${file}`, error);
      }
    }
    return found;
  }

  private resolveOwn(rel: string): string {
    if (rel !== "pc.json" && rel !== "claims.json" && !HANDOFF_REL.test(rel)) {
      throw new Error(`Refusing unsupported Drive path: ${rel}`);
    }
    const abs = path.join(this.ownDir, ...rel.split("/"));
    if (!isUnderRoot(abs, this.ownDir)) throw new Error(`Refusing path outside the own folder: ${rel}`);
    return abs;
  }

  private async readSnapshot(hostId: string, file: string, stamp: PcStamp): Promise<OtherPcRead> {
    let data: unknown;
    try {
      data = JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
      return { hostId, status: "broken", stamp };
    }
    if (!isRecord(data)) return { hostId, status: "broken", stamp };
    if (data.format !== PC_SNAPSHOT_FORMAT) return { hostId, status: "skip", stamp };
    if (data.version !== CROSS_PC_VERSION) {
      if (typeof data.version === "number" && data.version > CROSS_PC_VERSION) {
        this.log(`Skipping ${hostId}: unsupported pc.json version ${data.version}`);
      }
      return { hostId, status: "skip", stamp };
    }
    if (data.hostId !== hostId || !Array.isArray(data.sessions)) return { hostId, status: "skip", stamp };
    if (!isString(data.pcName) || !isString(data.appVersion) || !isString(data.writtenAt) || typeof data.online !== "boolean") {
      return { hostId, status: "broken", stamp };
    }
    const sessions = data.sessions.filter(isSessionSummary);
    const snapshot = { ...data, sessions } as unknown as PcSnapshot;
    return { hostId, status: "read", stamp, snapshot };
  }
}
