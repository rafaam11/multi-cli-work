import { watch as fsWatch, type FSWatcher } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { TerminalSessionView } from "../../shared/api-types";
import {
  LOCAL_HANDOFF_FORMAT,
  LOCAL_HANDOFF_VERSION,
  emptyLocalHandoffSnapshot,
  type GitContext,
  type LocalHandoffSnapshot,
  type LocalSessionRecord,
} from "../../shared/handoff-types";
import type { TerminalEvent } from "../../shared/terminal-types";
import { writeFileAtomic } from "../storage/atomic-write";
import { readGitContext } from "./git-context";
import { buildSessionRecord, hasTurns } from "./session-snapshot";
import { TURN_FILE_PATTERN, cleanupTurns, readTurns } from "./turn-store";

const SESSION_DEBOUNCE_MS = 2000;
const FILE_DEBOUNCE_MS = 25;
export const WATCH_RETRY_MS = 30_000;
const CLOSED_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_RECORDS = 200;

type Log = (message: string, error?: unknown) => void;

export interface HandoffServiceOptions {
  turnDir: string;
  /** userData/handoff/local.json */
  storePath: string;
  listSessions(): TerminalSessionView[];
  onCoordinatorEvent(listener: (event: TerminalEvent) => void): () => void;
  /** The session whose record changed; absent for the first load. */
  onChange?(sessionId?: string): void;
  now?(): number;
  readGit?(cwd: string): Promise<GitContext | null>;
  watch?(dir: string, listener: (filename: string) => void, onError: (error: unknown) => void): { close(): void };
  writeFile?(target: string, text: string): Promise<void>;
  log?(message: string, error?: unknown): void;
}

/** Watches a directory and reports file names; the caller coalesces per file. */
export function createTurnWatcher(
  dir: string,
  listener: (filename: string) => void,
  log: Log,
  onError?: (error: unknown) => void,
): FSWatcher {
  const watcher = fsWatch(dir, (_eventType, filename) => {
    // Windows can report a null filename; the next event or the session refresh covers it.
    if (filename) listener(filename.toString());
  });
  watcher.on("error", (error) => {
    log("handoff: turn directory watcher failed", error);
    onError?.(error);
  });
  return watcher;
}

function instant(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function isRecord(value: unknown): value is LocalSessionRecord {
  return typeof value === "object" && value !== null && typeof (value as { sessionId?: unknown }).sessionId === "string";
}

export class HandoffService {
  private readonly records = new Map<string, LocalSessionRecord>();
  private writtenAt: string | null = null;
  private readonly sessionTimers = new Map<string, NodeJS.Timeout>();
  private readonly fileTimers = new Map<string, NodeJS.Timeout>();
  private readonly inflight = new Map<string, Promise<boolean>>();
  private readonly rerun = new Set<string>();
  private writeChain: Promise<void> = Promise.resolve();
  private startPromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private stopping = false;
  private stopped = false;
  private shuttingDown = false;
  private watchRetryTimer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private watcher: { close(): void } | null = null;

  private readonly now: () => number;
  private readonly readGit: (cwd: string) => Promise<GitContext | null>;
  private readonly writeFile: (target: string, text: string) => Promise<void>;
  private readonly log: Log;

  constructor(private readonly options: HandoffServiceOptions) {
    this.now = options.now ?? Date.now;
    this.readGit = options.readGit ?? readGitContext;
    this.writeFile = options.writeFile ?? ((target, text) => writeFileAtomic(target, text));
    this.log = options.log ?? ((message, error) => console.error(message, error));
  }

  start(): Promise<void> {
    this.startPromise ??= this.doStart().catch((error) => this.log("handoff: start failed", error));
    return this.startPromise;
  }

  /** From here on a refresh reuses the record's last git context instead of reading git. */
  beginShutdown(): void {
    this.shuttingDown = true;
  }

  stop(): Promise<void> {
    this.stopPromise ??= this.doStop();
    return this.stopPromise;
  }

  private async doStop(): Promise<void> {
    this.beginShutdown();
    this.stopping = true;
    // Phase 1: collect the sessions with pending work, drop every timer and close the inputs.
    const pending = new Set(this.sessionTimers.keys());
    for (const filename of this.fileTimers.keys()) {
      const match = TURN_FILE_PATTERN.exec(filename);
      if (match) pending.add(match[1]);
    }
    for (const timer of this.sessionTimers.values()) clearTimeout(timer);
    for (const timer of this.fileTimers.values()) clearTimeout(timer);
    this.sessionTimers.clear();
    this.fileTimers.clear();
    if (this.watchRetryTimer) clearTimeout(this.watchRetryTimer);
    this.watchRetryTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.watcher?.close();
    this.watcher = null;
    // Phase 2: let start and running refreshes finish.
    await this.startPromise?.catch(() => undefined);
    await Promise.allSettled([...this.inflight.values()]);
    // Phase 3: run the pending refreshes once; saving is still allowed.
    await Promise.allSettled([...pending].map((id) => this.refresh(id, true)));
    // Phase 4: nothing is saved after this point.
    this.stopped = true;
    await this.writeChain;
  }

  local(): LocalHandoffSnapshot {
    return {
      ...emptyLocalHandoffSnapshot(),
      writtenAt: this.writtenAt,
      sessions: this.sortedRecords(),
    };
  }

  /** One session's record, or null when it has none yet. */
  record(sessionId: string): LocalSessionRecord | null {
    return this.records.get(sessionId) ?? null;
  }

  private sortedRecords(): LocalSessionRecord[] {
    return [...this.records.values()].sort((a, b) => instant(b.updatedAt) - instant(a.updatedAt));
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  private async doStart(): Promise<void> {
    try {
      await fs.mkdir(this.options.turnDir, { recursive: true });
      await fs.mkdir(path.dirname(this.options.storePath), { recursive: true });
    } catch (error) {
      this.log("handoff: cannot create directories", error);
    }
    await this.loadStore();
    if (this.stopping) return;

    const liveIds = this.options.listSessions().map((session) => session.id);
    await cleanupTurns(this.options.turnDir, new Set(liveIds), this.now());
    if (this.stopping) return;

    try {
      this.watcher = this.createWatcher();
    } catch (error) {
      this.log("handoff: cannot watch the turn directory", error);
    }
    this.unsubscribe = this.options.onCoordinatorEvent((event) => {
      if (event.type === "exit" || (event.type === "status" && event.status === "exited")) {
        this.refreshNow(event.sessionId);
      } else if (event.type === "status" || event.type === "removed") {
        this.schedule(event.sessionId);
      }
    });

    await Promise.all(liveIds.map((id) => this.refresh(id, false)));
    if (this.stopped) return;

    const live = new Set(this.options.listSessions().map((session) => session.id));
    const closedAt = this.nowIso();
    for (const record of this.records.values()) {
      if (!live.has(record.sessionId) && record.closedAt === null) record.closedAt = closedAt;
    }
    await this.persist();
    if (!this.stopped) this.notifyChange();
  }

  private createWatcher(): { close(): void } {
    const create = this.options.watch ?? ((dir, listener, onError) => createTurnWatcher(dir, listener, this.log, onError));
    return create(
      this.options.turnDir,
      (filename) => this.onTurnFile(filename),
      () => this.onWatchError(),
    );
  }

  /** One retry timer at a time; an error while a retry is pending is ignored. */
  private onWatchError(): void {
    if (this.stopping || this.watchRetryTimer) return;
    try {
      this.watcher?.close();
    } catch (error) {
      this.log("handoff: cannot close the failed watcher", error);
    }
    this.watcher = null;
    this.armWatchRetry();
  }

  private armWatchRetry(): void {
    this.watchRetryTimer = setTimeout(() => {
      this.watchRetryTimer = null;
      if (this.stopping) return;
      try {
        this.watcher = this.createWatcher();
      } catch (error) {
        this.log("handoff: cannot recreate the turn directory watcher", error);
        this.armWatchRetry();
        return;
      }
      for (const session of this.options.listSessions()) void this.refresh(session.id, true);
    }, WATCH_RETRY_MS);
  }

  /** A throwing listener must not reject the refresh run or skip its rerun. */
  private notifyChange(sessionId?: string): void {
    try {
      this.options.onChange?.(sessionId);
    } catch (error) {
      this.log("handoff: change listener failed", error);
    }
  }

  private async loadStore(): Promise<void> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.options.storePath, "utf8"));
      const snapshot = parsed as Partial<LocalHandoffSnapshot> | null;
      if (
        snapshot?.format !== LOCAL_HANDOFF_FORMAT ||
        snapshot.version !== LOCAL_HANDOFF_VERSION ||
        !Array.isArray(snapshot.sessions)
      ) {
        return;
      }
      for (const record of snapshot.sessions) {
        if (isRecord(record)) this.records.set(record.sessionId, record);
      }
    } catch {
      // Missing or broken store starts empty.
    }
  }

  private onTurnFile(filename: string): void {
    const match = TURN_FILE_PATTERN.exec(filename);
    if (!match) return;
    const existing = this.fileTimers.get(filename);
    if (existing) clearTimeout(existing);
    this.fileTimers.set(
      filename,
      setTimeout(() => {
        this.fileTimers.delete(filename);
        this.schedule(match[1]);
      }, FILE_DEBOUNCE_MS),
    );
  }

  /** Drops the session's pending debounce and refreshes at once. */
  private refreshNow(sessionId: string): void {
    if (this.stopping) return;
    const existing = this.sessionTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    this.sessionTimers.delete(sessionId);
    void this.refresh(sessionId, true);
  }

  private schedule(sessionId: string): void {
    if (this.stopping) return;
    const existing = this.sessionTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    this.sessionTimers.set(
      sessionId,
      setTimeout(() => {
        this.sessionTimers.delete(sessionId);
        void this.refresh(sessionId, true);
      }, SESSION_DEBOUNCE_MS),
    );
  }

  /** Per-session serial; a call during a run makes exactly one more run after it. */
  private refresh(sessionId: string, persist: boolean): Promise<boolean> {
    const running = this.inflight.get(sessionId);
    if (running) {
      this.rerun.add(sessionId);
      return running;
    }
    const run = (async () => {
      let changed = false;
      do {
        this.rerun.delete(sessionId);
        let passChanged = false;
        try {
          passChanged = await this.refreshOnce(sessionId);
        } catch (error) {
          this.log(`handoff: refresh failed for ${sessionId}`, error);
        }
        changed = changed || passChanged;
        // The write belongs to the pass, so a call made while it is pending still reruns below.
        if (persist && passChanged && !this.stopped) {
          await this.persist();
          if (!this.stopped) this.notifyChange(sessionId);
        }
      } while (this.rerun.has(sessionId) && !this.stopped);
      return changed;
    })().finally(() => {
      this.inflight.delete(sessionId);
      this.rerun.delete(sessionId);
    });
    this.inflight.set(sessionId, run);
    return run;
  }

  /** Returns whether the in-memory state changed. */
  private async refreshOnce(sessionId: string): Promise<boolean> {
    const existing = this.records.get(sessionId);
    const session = this.options.listSessions().find((candidate) => candidate.id === sessionId);
    if (!session) {
      if (!existing || existing.closedAt !== null) return false;
      this.records.set(sessionId, { ...existing, closedAt: this.nowIso() });
      return true;
    }
    const turns = await readTurns(this.options.turnDir, sessionId);
    if (!hasTurns(turns) && !existing) return false;
    if (this.stopped) return false;
    const git = this.shuttingDown ? (existing?.git ?? null) : await this.readGit(session.cwd).catch(() => null);
    if (this.stopped) return false;
    this.records.set(sessionId, buildSessionRecord(session, turns, git, this.nowIso()));
    return true;
  }

  private prune(): void {
    const now = this.now();
    for (const [id, record] of this.records) {
      if (record.closedAt !== null && now - Date.parse(record.closedAt) > CLOSED_MAX_AGE_MS) {
        this.records.delete(id);
      }
    }
    if (this.records.size <= MAX_RECORDS) return;
    for (const record of this.sortedRecords().slice(MAX_RECORDS)) this.records.delete(record.sessionId);
  }

  private persist(): Promise<void> {
    this.prune();
    this.writeChain = this.writeChain.then(async () => {
      const writtenAt = this.nowIso();
      const snapshot: LocalHandoffSnapshot = { ...emptyLocalHandoffSnapshot(), writtenAt, sessions: this.sortedRecords() };
      try {
        await this.writeFile(this.options.storePath, JSON.stringify(snapshot, null, 2));
        this.writtenAt = writtenAt;
      } catch (error) {
        this.log("handoff: cannot write the local snapshot", error);
      }
    });
    return this.writeChain;
  }
}
