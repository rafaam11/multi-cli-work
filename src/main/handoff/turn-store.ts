import fs from "node:fs/promises";
import path from "node:path";
import type {
  TurnFiles,
  TurnPromptRecord,
  TurnProvider,
  TurnReplyRecord
} from "../../shared/handoff-types";

export const TURN_FILE_PATTERN = /^([a-zA-Z0-9-]+)\.(prompt|reply)\.json$/;

const ORPHAN_TURN_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const TMP_MAX_AGE_MS = 60 * 1000;

type Kind = "prompt" | "reply";

function stringOrNull(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function parseRecord(raw: unknown, sessionId: string, kind: Kind): TurnPromptRecord | TurnReplyRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.sessionId !== sessionId) return null;
  if (r.provider !== "claude" && r.provider !== "codex" && r.provider !== "agy") return null;
  if (typeof r.at !== "string" || Number.isNaN(Date.parse(r.at))) return null;
  if (typeof r.truncated !== "boolean") return null;
  const providerConversationId = stringOrNull(r.providerConversationId);
  const generation = stringOrNull(r.generation);
  const turnKey = stringOrNull(r.turnKey);
  if (providerConversationId === undefined || generation === undefined || turnKey === undefined) {
    return null;
  }
  const base = {
    sessionId,
    provider: r.provider as TurnProvider,
    providerConversationId,
    generation,
    turnKey,
    at: r.at,
    truncated: r.truncated
  };
  if (kind === "prompt") {
    if (typeof r.prompt !== "string") return null;
    return { ...base, prompt: r.prompt };
  }
  if (typeof r.event !== "string") return null;
  const message = r.message === undefined || r.message === null ? null : r.message;
  if (message !== null && typeof message !== "string") return null;
  return { ...base, event: r.event, message };
}

async function readOne(dir: string, sessionId: string, kind: Kind) {
  try {
    const text = await fs.readFile(path.join(dir, `${sessionId}.${kind}.json`), "utf8");
    return parseRecord(JSON.parse(text), sessionId, kind);
  } catch {
    return null;
  }
}

export async function readTurns(dir: string, sessionId: string): Promise<TurnFiles> {
  if (!/^[a-zA-Z0-9-]+$/.test(sessionId)) return { prompt: null, reply: null };
  const [prompt, reply] = await Promise.all([
    readOne(dir, sessionId, "prompt"),
    readOne(dir, sessionId, "reply")
  ]);
  return {
    prompt: prompt as TurnPromptRecord | null,
    reply: reply as TurnReplyRecord | null
  };
}

export async function cleanupTurns(
  dir: string,
  liveIds: ReadonlySet<string>,
  now: number
): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = TURN_FILE_PATTERN.exec(name);
    const isTmp = name.endsWith(".tmp");
    if (!match && !isTmp) continue;
    if (match && liveIds.has(match[1])) continue;
    try {
      const file = path.join(dir, name);
      const { mtimeMs } = await fs.stat(file);
      const maxAge = match ? ORPHAN_TURN_MAX_AGE_MS : TMP_MAX_AGE_MS;
      if (now - mtimeMs > maxAge) await fs.unlink(file);
    } catch {
      // Ignore files that vanish or cannot be removed.
    }
  }
}
