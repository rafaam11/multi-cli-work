import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stripTerminalControls } from "../../shared/terminal-text";

/**
 * Antigravity CLI mints its own conversation id. The app's agy plugin reports it from its hooks
 * (`readAgyConversationLink`); without the plugin, two things still tell: the resume command agy
 * prints when it exits, and the conversation file it creates on the first prompt,
 * `~/.gemini/antigravity-cli/conversations/<id>.db`, which records the workspace folder.
 */

export const AGY_CONVERSATIONS_DIR = path.join(os.homedir(), ".gemini", "antigravity-cli", "conversations");
export const AGY_BRAIN_DIR = path.join(os.homedir(), ".gemini", "antigravity-cli", "brain");

/** Standard compact JSONL transcript written by Antigravity CLI per conversation. */
export function agyTranscriptPath(conversationId: string, brainDir = AGY_BRAIN_DIR): string {
  return path.join(brainDir, conversationId, ".system_generated", "logs", "transcript.jsonl");
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const FOOTER = new RegExp(`agy(?:\\.exe)? --conversation=(${UUID})`, "gi");
const CONVERSATION_FILE = new RegExp(`^(${UUID})\\.db$`, "i");
/** Conversation files run to a few megabytes; one larger than this is not read in full. */
const MAX_READ_BYTES = 16 * 1024 * 1024;
/** Clock and file-system timestamp slack between the launch and agy's first write. */
const SINCE_SLACK_MS = 2_000;

/** The id in agy's exit footer, `agy --conversation=<id>` — the last one, if the log holds several. */
export function parseAgyExitConversationId(output: string): string | null {
  let last: string | null = null;
  for (const match of stripTerminalControls(output).matchAll(FOOTER)) last = match[1].toLowerCase();
  return last;
}

/**
 * The `file://` URIs agy may have written for a folder. It was seen writing `file:///C:/…` with the
 * folder's own characters; the percent-encoded and lower-case drive forms are accepted too.
 */
export function agyWorkspaceUris(cwd: string, platform: NodeJS.Platform = process.platform): string[] {
  const uris = new Set<string>();
  if (platform === "win32") {
    const resolved = path.win32.resolve(cwd).replace(/\\+$/, "");
    const slashed = resolved.replaceAll("\\", "/");
    for (const drive of [slashed.charAt(0).toUpperCase(), slashed.charAt(0).toLowerCase()]) {
      const rest = drive + slashed.slice(1);
      uris.add(`file:///${rest}`);
      uris.add(`file:///${rest.split("/").map((part, index) => (index === 0 ? part : encodeURIComponent(part))).join("/")}`);
    }
  } else {
    const resolved = path.posix.resolve(cwd).replace(/\/+$/, "") || "/";
    uris.add(`file://${resolved}`);
    uris.add(pathToFileURL(resolved).href);
  }
  return [...uris];
}

/** A protobuf varint, as written before a length-delimited field. */
function varint(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
  return Buffer.from(bytes);
}

/**
 * Whether `uri` is stored in `content` as a whole string field. The conversation metadata is
 * protobuf, so each string is preceded by its byte length: requiring that length rules out a longer
 * folder that merely starts with this one, whatever byte follows it.
 */
function containsFolderUri(content: Buffer, uri: string): boolean {
  const text = Buffer.from(uri, "utf8");
  return content.includes(Buffer.concat([varint(text.length), text]));
}

/**
 * The conversation the app's agy plugin last saw this session have (`agy-integration.ts`), if it
 * wrote that since the session launched. Exact, unlike the folder search below: the hook knows its
 * own session.
 */
export async function readAgyConversationLink(dir: string, sessionId: string, since: number): Promise<string | null> {
  if (!/^[a-zA-Z0-9-]+$/.test(sessionId)) return null;
  const file = path.join(dir, `${sessionId}.json`);
  try {
    const stat = await fs.stat(file);
    if (stat.mtimeMs < since - SINCE_SLACK_MS) return null;
    const value = JSON.parse(await fs.readFile(file, "utf8")) as { conversationId?: unknown };
    return typeof value.conversationId === "string" && new RegExp(`^${UUID}$`, "i").test(value.conversationId)
      ? value.conversationId.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

/** Exact transcript path recorded by the agy hook for this session, if any. */
export async function readAgyTranscriptLink(dir: string, sessionId: string): Promise<string | null> {
  if (!/^[a-zA-Z0-9-]+$/.test(sessionId)) return null;
  const file = path.join(dir, `${sessionId}.json`);
  try {
    const value = JSON.parse(await fs.readFile(file, "utf8")) as { transcriptPath?: unknown };
    return typeof value.transcriptPath === "string" && path.isAbsolute(value.transcriptPath)
      ? value.transcriptPath
      : null;
  } catch {
    return null;
  }
}

export interface FindAgyConversationInput {
  dir?: string;
  cwd: string;
  /** When the session's agy was launched. Only conversations written since then are its own. */
  since: number;
  /** Ids other sessions already hold. */
  claimed: ReadonlySet<string>;
  platform?: NodeJS.Platform;
}

/**
 * The conversation a running agy session is having: the one file written in its folder since it
 * launched that no other session holds. Two candidates mean two sessions in one folder started at
 * once, and the app does not guess between them — the exit footer settles it later.
 */
export async function findAgyConversation(input: FindAgyConversationInput): Promise<string | null> {
  const dir = input.dir ?? AGY_CONVERSATIONS_DIR;
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return null;
  }
  const uris = agyWorkspaceUris(input.cwd, input.platform);
  const found: string[] = [];
  for (const name of names) {
    const id = CONVERSATION_FILE.exec(name)?.[1]?.toLowerCase();
    if (!id || input.claimed.has(id)) continue;
    const file = path.join(dir, name);
    try {
      const stat = await fs.stat(file);
      if (stat.mtimeMs < input.since - SINCE_SLACK_MS || stat.size > MAX_READ_BYTES) continue;
      const content = await fs.readFile(file);
      if (uris.some((uri) => containsFolderUri(content, uri))) found.push(id);
    } catch {
      // Deleted or locked between the listing and the read: not this session's, or not yet.
    }
  }
  return found.length === 1 ? found[0] : null;
}
