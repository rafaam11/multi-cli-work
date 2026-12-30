import path from "node:path";
import type { TopicBus } from "./topic-bus";

/**
 * Which session edited which file lately. The agent-edit reader already finds the files an agent
 * touched (it reads the tool calls in the transcript); this keeps them per session, so two sessions
 * working on the same file can be told about each other before one overwrites the other.
 *
 * It only reports. Nothing here blocks an edit or interrupts a session.
 */
export interface EditOverlapTrackerOptions {
  bus?: Pick<TopicBus, "publish">;
  now?(): number;
  /** An edit older than this no longer counts as "working on it". */
  windowMs?: number;
  /** Windows paths differ only by case for the same file. */
  caseInsensitive?: boolean;
}

export interface RecentEdit {
  /** Relative to the session's folder when inside it, with forward slashes. */
  path: string;
  at: number;
}

export interface EditOverlap {
  path: string;
  /** The other session's id. */
  sessionId: string;
  /** When that session last edited the file. */
  at: number;
}

interface Entry extends RecentEdit {
  key: string;
}

export const EDIT_WINDOW_MS = 30 * 60_000;
const MAX_PUBLISHED = 10;
const MAX_PER_SESSION = 500;

export const editsTopic = (sessionId: string): string => `session/${sessionId}/edits`;

export class EditOverlapTracker {
  private readonly bySession = new Map<string, Map<string, Entry>>();
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly caseInsensitive: boolean;

  constructor(private readonly options: EditOverlapTrackerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.windowMs = options.windowMs ?? EDIT_WINDOW_MS;
    this.caseInsensitive = options.caseInsensitive ?? process.platform === "win32";
  }

  /** The session just edited these files; `root` is the folder it runs in. */
  note(sessionId: string, absolutePaths: string[], root: string | null): void {
    if (absolutePaths.length === 0) return;
    const entries = this.bySession.get(sessionId) ?? new Map<string, Entry>();
    this.bySession.set(sessionId, entries);
    const at = this.now();
    for (const raw of absolutePaths) {
      const normalized = path.normalize(raw);
      const key = this.caseInsensitive ? normalized.toLowerCase() : normalized;
      // Re-inserted so the map stays ordered by last edit.
      entries.delete(key);
      entries.set(key, { key, path: display(normalized, root), at });
    }
    while (entries.size > MAX_PER_SESSION) entries.delete(entries.keys().next().value as string);
    try {
      this.options.bus?.publish(editsTopic(sessionId), { paths: this.recent(sessionId).slice(0, MAX_PUBLISHED).map((edit) => edit.path) });
    } catch (error) {
      console.error("Failed to publish a session's edits", error);
    }
  }

  /** The files a session edited inside the window, latest first. */
  recent(sessionId: string): RecentEdit[] {
    return this.live(sessionId)
      .map(({ path: file, at }) => ({ path: file, at }))
      .reverse();
  }

  /** The files this session edited that one of `peerIds` edited too, latest first. */
  overlaps(sessionId: string, peerIds: string[]): EditOverlap[] {
    const mine = this.live(sessionId);
    if (mine.length === 0) return [];
    const found: EditOverlap[] = [];
    for (const peerId of peerIds) {
      if (peerId === sessionId) continue;
      const theirs = new Map(this.live(peerId).map((entry) => [entry.key, entry]));
      for (const entry of mine) {
        const other = theirs.get(entry.key);
        if (other) found.push({ path: entry.path, sessionId: peerId, at: other.at });
      }
    }
    return found.sort((left, right) => right.at - left.at);
  }

  forget(sessionId: string): void {
    this.bySession.delete(sessionId);
  }

  private live(sessionId: string): Entry[] {
    const entries = this.bySession.get(sessionId);
    if (!entries) return [];
    const limit = this.now() - this.windowMs;
    for (const [key, entry] of entries) if (entry.at < limit) entries.delete(key);
    return [...entries.values()];
  }
}

function display(absolutePath: string, root: string | null): string {
  if (root) {
    const relative = path.relative(path.normalize(root), absolutePath);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) return relative.replaceAll("\\", "/");
  }
  return absolutePath.replaceAll("\\", "/");
}
