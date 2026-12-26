import fs from "node:fs/promises";
import path from "node:path";
import {
  CROSS_PC_ID_PATTERN,
  type CrossPcClaim,
  type CrossPcEntry,
  type CrossPcReadResult,
  type DriveStatus,
  type PcClaim,
} from "../../shared/cross-pc-types";
import type { LocalHandoffSnapshot } from "../../shared/handoff-types";
import { fromLogicalPath, type LogicalRoots } from "../../shared/logical-path";
import type { PcRootsInfo } from "../../shared/pc-roots-types";
import type { SharedProject } from "../../shared/project-types";
import type { HandoffSettings } from "../../shared/settings-types";
import type { WorkProject } from "../../shared/work-project-types";
import { ClaimStore } from "./claim-store";
import { CrossPcReader } from "./cross-pc-reader";
import { DrivePublisher, type PublishTarget } from "./drive-publisher";
import { DriveStore } from "./drive-store";
import { buildPcSnapshot } from "./pc-snapshot";

/** Redetect times measured from the start; after the last one it repeats every REDETECT_REPEAT_MS. */
export const REDETECT_SCHEDULE_MS = [60_000, 120_000, 300_000, 600_000];
export const REDETECT_REPEAT_MS = 600_000;

export interface ResolveHandoffBaseInput {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
  driveRoot: string | null;
  isDirectory(path: string): Promise<boolean>;
}

function envValue(env: NodeJS.ProcessEnv, key: string): string {
  return (env[key] ?? "").trim();
}

/** True when base resolution reaches the Drive step (no override, packaged, not isolated). */
function reachesDriveStep(env: NodeJS.ProcessEnv, isPackaged: boolean): boolean {
  return (
    envValue(env, "MULTI_CLI_WORK_HANDOFF_DIR").length === 0 &&
    !env.MULTI_CLI_WORK_USER_DATA &&
    isPackaged
  );
}

export async function resolveHandoffBase(input: ResolveHandoffBaseInput): Promise<string | null> {
  const override = envValue(input.env, "MULTI_CLI_WORK_HANDOFF_DIR");
  if (override.length > 0) return override;
  if (!reachesDriveStep(input.env, input.isPackaged)) return null;
  if (input.driveRoot === null || !(await input.isDirectory(input.driveRoot))) return null;
  return path.join(input.driveRoot, "_config", "multi-cli-work");
}

async function defaultIsDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isUncPath(p: string): boolean {
  return p.startsWith("\\\\") || p.startsWith("//");
}

function claimedAtMs(claim: PcClaim): number {
  const parsed = Date.parse(claim.claimedAt);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

export interface CrossPcServiceOptions {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
  pcRoots: {
    info(): PcRootsInfo;
    redetect(): PcRootsInfo;
    logicalRoots(): LogicalRoots;
  };
  hostId(): Promise<string>;
  settings(): HandoffSettings;
  local(): LocalHandoffSnapshot;
  lookups(): Promise<{
    projects: Record<string, SharedProject>;
    workProjects: Record<string, WorkProject>;
  }>;
  appVersion: string;
  userDataDir: string;
  hostname(): string;
  send(channel: "handoff:pcs-changed" | "handoff:drive-status-changed"): void;
  isDirectory?(path: string): Promise<boolean>;
  now?(): number;
  log?(message: string, error?: unknown): void;
}

/** Ties the Drive base, host id, publisher and reader together and reports the Drive status. */
export class CrossPcService {
  private readonly isDirectory: (p: string) => Promise<boolean>;
  private readonly log: (message: string, error?: unknown) => void;
  private readonly publisher: DrivePublisher;
  private readonly reader: CrossPcReader;
  private readonly claimStore: ClaimStore;
  private base: string | null = null;
  private hostId: string | null = null;
  private hostIdError: string | null = null;
  private publish = false;
  private stopped = false;
  private startPromise: Promise<void> | null = null;
  private rootsChain: Promise<void> = Promise.resolve();
  private redetectTimer: ReturnType<typeof setTimeout> | null = null;
  private redetectStep = 0;
  private lastSentStatus: string | null = null;

  constructor(private readonly options: CrossPcServiceOptions) {
    this.isDirectory = options.isDirectory ?? defaultIsDirectory;
    this.log = options.log ?? (() => undefined);
    this.publisher = new DrivePublisher({
      target: () => this.target(),
      build: async (online, writtenAt) => {
        const hostId = this.hostId;
        if (hostId === null) throw new Error("Host id is not available");
        return buildPcSnapshot({
          local: options.local(),
          roots: options.pcRoots.logicalRoots(),
          ...(await options.lookups()),
          excludedWorkProjectIds: options.settings().excludedWorkProjects,
          hostId,
          pcName: this.pcName(),
          appVersion: options.appVersion,
          online,
          writtenAt,
        });
      },
      store: (target) => this.storeFor(target),
      publishedPath: path.join(options.userDataDir, "handoff", "published.json"),
      now: options.now,
      log: this.log,
      onStateChange: () => this.checkStatus(),
    });
    this.reader = new CrossPcReader({
      store: () => {
        const target = this.target();
        return target ? this.storeFor(target) : null;
      },
      onChange: () => this.sendSafely("handoff:pcs-changed"),
      log: this.log,
    });
    this.claimStore = new ClaimStore({ now: options.now, log: this.log });
  }

  start(): Promise<void> {
    if (!this.startPromise) this.startPromise = this.doStart();
    return this.startPromise;
  }

  status(): DriveStatus {
    const published = this.publisher.state();
    let state: DriveStatus["state"];
    if (this.base === null) state = "drive-missing";
    else if (!this.publish) state = "off";
    else if (this.hostIdError !== null || published.lastError !== null) state = "write-failed";
    else state = "ok";
    return {
      state,
      base: this.base,
      hostId: this.hostId,
      pcName: this.pcName(),
      lastPublishedAt: published.lastPublishedAt,
      lastError: this.hostIdError ?? published.lastError,
    };
  }

  listPcs(): CrossPcEntry[] {
    return this.reader.list();
  }

  /** Every PC's claims, the own ones included, each with the name of the PC that resumed; newest first. */
  claims(): CrossPcClaim[] {
    const names = new Map(this.reader.list().map((entry) => [entry.hostId, entry.pcName]));
    const out: CrossPcClaim[] = [];
    for (const { hostId, claims } of this.reader.claims()) {
      const byPcName = hostId === this.hostId ? this.pcName() : (names.get(hostId) ?? hostId.slice(0, 8));
      for (const claim of claims) out.push({ ...claim, byHostId: hostId, byPcName });
    }
    return out.sort((a, b) => {
      const left = claimedAtMs(a);
      const right = claimedAtMs(b);
      if (left === right) return 0;
      return right > left ? 1 : -1;
    });
  }

  /**
   * Writes a claim to the own claims.json at once (not through the publisher's batching) and reads
   * the claims again. False when publishing is off, Drive is not there, or the write failed.
   */
  async recordClaim(claim: PcClaim): Promise<boolean> {
    const target = this.target();
    if (this.stopped || !this.publish || !target) return false;
    const written = await this.claimStore.record({ store: this.storeFor(target), hostId: target.hostId }, claim);
    if (written) await this.reader.refresh();
    return written;
  }

  async read(hostId: string, sessionId: string): Promise<CrossPcReadResult | null> {
    const target = this.target();
    if (!target) return null;
    const file = await this.storeFor(target).readHandoff(hostId, sessionId);
    if (!file) return null;
    const project = file.session.project;
    const candidate =
      project.pathKind === "logical"
        ? fromLogicalPath(project.path, this.options.pcRoots.logicalRoots())
        : project.path;
    // Looking up a UNC path from another PC would start an SMB lookup; treat it as absent here.
    const localPath =
      candidate !== null && !isUncPath(candidate) && (await this.isDirectorySafely(candidate)) ? candidate : null;
    return { file, localPath };
  }

  async clearOwn(): Promise<DriveStatus> {
    if (this.publish) throw new Error("Drive 발행을 먼저 끄세요");
    // A disable may still be writing online:false; removing the folder first would let that write recreate it.
    await this.publisher.idle();
    if (this.publish) throw new Error("Drive 발행을 먼저 끄세요");
    const target = this.target();
    if (!target) return this.status();
    await this.storeFor(target).clearOwn();
    this.checkStatus();
    return this.status();
  }

  notify(): void {
    this.publisher.notify();
  }

  async setPublish(enabled: boolean): Promise<void> {
    await this.startPromise;
    this.publish = enabled;
    try {
      await this.publisher.setEnabled(enabled);
    } finally {
      this.checkStatus();
    }
  }

  pcNameChanged(): void {
    this.publisher.notify();
    this.checkStatus();
  }

  async rootsChanged(): Promise<void> {
    await this.startPromise;
    await this.enqueueRootsUpdate();
  }

  async stop(options: { timeoutMs: number }): Promise<void> {
    this.stopped = true;
    this.clearRedetectTimer();
    this.reader.stop();
    await this.publisher.stop(options);
  }

  /** Resolves once start and any publisher run have finished. Exists for tests. */
  async idle(): Promise<void> {
    await this.startPromise;
    await this.publisher.idle();
  }

  private async doStart(): Promise<void> {
    this.publish = this.options.settings().publish;
    try {
      const hostId = await this.options.hostId();
      // Same handling as an unreadable id: an invalid one must never become a Drive folder name.
      if (!CROSS_PC_ID_PATTERN.test(hostId)) throw new Error(`Invalid host id: ${JSON.stringify(hostId)}`);
      this.hostId = hostId;
    } catch (error) {
      this.hostIdError = errorMessage(error);
      this.log("cross-pc: host id unavailable", error);
    }
    if (this.stopped) return;
    this.base = await this.resolveBase(null);
    if (this.stopped) return;
    if (this.hostId !== null) {
      this.publisher.start(this.publish);
      this.reader.start();
    }
    this.armRedetect();
    this.checkStatus();
  }

  /** 지금 쓰는 Drive 공유 폴더. 찾지 못했으면 null. */
  baseDir(): string | null {
    return this.base;
  }

  private target(): PublishTarget | null {
    return this.base !== null && this.hostId !== null ? { base: this.base, hostId: this.hostId } : null;
  }

  private storeFor(target: PublishTarget): DriveStore {
    return new DriveStore({
      base: target.base,
      hostId: target.hostId,
      now: this.options.now,
      log: this.log,
    });
  }

  private pcName(): string {
    return this.options.settings().pcName ?? this.options.hostname();
  }

  private async resolveBase(previous: string | null): Promise<string | null> {
    try {
      return await resolveHandoffBase({
        env: this.options.env,
        isPackaged: this.options.isPackaged,
        driveRoot: this.options.pcRoots.info().effective.drive,
        isDirectory: (p) => this.isDirectory(p),
      });
    } catch (error) {
      this.log("cross-pc: resolving the Drive base failed", error);
      return previous;
    }
  }

  private async isDirectorySafely(p: string): Promise<boolean> {
    try {
      return await this.isDirectory(p);
    } catch {
      return false;
    }
  }

  private enqueueRootsUpdate(): Promise<void> {
    const next = this.rootsChain.then(() => this.applyRoots());
    this.rootsChain = next.catch((error) => this.log("cross-pc: roots update failed", error));
    return next;
  }

  private async applyRoots(): Promise<void> {
    if (this.stopped) return;
    const next = await this.resolveBase(this.base);
    if (this.stopped) return;
    if (next !== this.base) {
      this.base = next;
      this.reader.reset();
      this.publisher.notify();
      await this.reader.refresh();
    }
    this.checkStatus();
    this.armRedetect();
  }

  /** True while the Drive base can still turn up through a redetect. */
  private shouldRedetect(): boolean {
    if (this.stopped || this.base !== null) return false;
    if (!reachesDriveStep(this.options.env, this.options.isPackaged)) return false;
    try {
      const info = this.options.pcRoots.info();
      return info.configured.drive === null && info.effective.drive === null;
    } catch (error) {
      this.log("cross-pc: reading the PC roots failed", error);
      return false;
    }
  }

  private clearRedetectTimer(): void {
    if (this.redetectTimer) clearTimeout(this.redetectTimer);
    this.redetectTimer = null;
  }

  private redetectDelay(step: number): number {
    if (step >= REDETECT_SCHEDULE_MS.length) return REDETECT_REPEAT_MS;
    return REDETECT_SCHEDULE_MS[step] - (step > 0 ? REDETECT_SCHEDULE_MS[step - 1] : 0);
  }

  /** Keeps at most one timer alive: clears it when redetect no longer applies, arms it when it does. */
  private armRedetect(): void {
    if (!this.shouldRedetect()) {
      this.clearRedetectTimer();
      return;
    }
    if (this.redetectTimer) return;
    this.redetectTimer = setTimeout(() => {
      this.redetectTimer = null;
      void this.redetectTick();
    }, this.redetectDelay(this.redetectStep));
  }

  private async redetectTick(): Promise<void> {
    if (this.stopped) return;
    try {
      this.options.pcRoots.redetect();
    } catch (error) {
      this.log("cross-pc: redetect failed", error);
    }
    this.redetectStep += 1;
    try {
      await this.enqueueRootsUpdate();
    } catch (error) {
      this.log("cross-pc: roots update after redetect failed", error);
    }
    this.armRedetect();
  }

  private checkStatus(): void {
    if (this.stopped) return;
    try {
      const serialized = JSON.stringify(this.status());
      if (serialized === this.lastSentStatus) return;
      this.lastSentStatus = serialized;
      this.options.send("handoff:drive-status-changed");
    } catch (error) {
      this.log("cross-pc: sending the Drive status failed", error);
    }
  }

  private sendSafely(channel: "handoff:pcs-changed"): void {
    try {
      this.options.send(channel);
    } catch (error) {
      this.log("cross-pc: send failed", error);
    }
  }
}
