import fs from "node:fs/promises";
import path from "node:path";
import type { PcHandoffFile, PcSnapshot } from "../../shared/cross-pc-types";
import { writeFileAtomic } from "./atomic-write";
import type { DriveStore } from "./drive-store";
import { stableHash } from "./stable-hash";

export const PUBLISH_DEBOUNCE_MS = 5_000;
export const PUBLISH_MIN_GAP_MS = 15_000;
export const HEARTBEAT_MS = 600_000;

const PUBLISHED_FORMAT = "multi-cli-work-published";
const PUBLISHED_VERSION = 1;

export interface PublishTarget {
  base: string;
  hostId: string;
}

export interface DrivePublisherOptions {
  target(): PublishTarget | null;
  build(
    online: boolean,
    writtenAt: string,
  ): Promise<{ snapshot: PcSnapshot; handoffs: PcHandoffFile[] }>;
  store(target: PublishTarget): Pick<DriveStore, "write" | "remove" | "listOwnHandoffIds" | "cleanupTmp">;
  /** userData/handoff/published.json */
  publishedPath: string;
  now?(): number;
  log?(message: string, error?: unknown): void;
  onStateChange?(): void;
}

export interface DrivePublisherState {
  lastPublishedAt: string | null;
  lastError: string | null;
  publishedThisRun: boolean;
}

interface PublishedCache {
  pcHash: string;
  handoffs: Record<string, string>;
}

/** The last pc.json this publisher wrote, and the target it went to. */
interface WrittenPc {
  key: string;
  snapshot: PcSnapshot;
}

function emptyCache(): PublishedCache {
  return { pcHash: "", handoffs: {} };
}

function targetKey(target: PublishTarget): string {
  return `${target.base}\u0000${target.hostId}`;
}

function withoutWrittenAt<T extends { writtenAt: string }>(value: T): Omit<T, "writtenAt"> {
  const { writtenAt: _writtenAt, ...rest } = value;
  return rest;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class DrivePublisher {
  private readonly now: () => number;
  private enabled = false;
  private stopped = false;
  private running: Promise<void> | null = null;
  private rerun = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRunStartedAt: number | null = null;
  private lastPcWriteAt: number | null = null;
  private pcWrittenThisProcess = false;
  private lastPc: WrittenPc | null = null;
  private disabling: Promise<void> | null = null;
  private stopWork: Promise<void> | null = null;
  private reconciledKey: string | null = null;
  private lastPublishedAt: string | null = null;
  private lastError: string | null = null;

  constructor(private readonly options: DrivePublisherOptions) {
    this.now = options.now ?? Date.now;
  }

  start(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) this.notify();
  }

  notify(): void {
    if (this.stopped || !this.enabled) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    if (this.debounceTimer) return;
    const gapWait =
      this.lastRunStartedAt === null ? 0 : this.lastRunStartedAt + PUBLISH_MIN_GAP_MS - this.now();
    const delay = Math.max(PUBLISH_DEBOUNCE_MS, gapWait);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.startRun(true);
    }, delay);
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (this.stopped) return;
    if (enabled) {
      this.enabled = true;
      this.reconciledKey = null;
      this.notify();
      return;
    }
    this.enabled = false;
    this.clearTimers();
    this.rerun = false;
    // Concurrent calls share one disable, so online:false is written at most once.
    if (!this.disabling) {
      const disabling = this.disable().finally(() => {
        if (this.disabling === disabling) this.disabling = null;
      });
      this.disabling = disabling;
    }
    await this.disabling;
  }

  async stop(options: { timeoutMs: number }): Promise<void> {
    if (!this.stopped) {
      this.stopped = true;
      this.clearTimers();
      this.rerun = false;
      if (this.enabled && this.options.target()) {
        this.stopWork = (async () => {
          await this.running;
          await this.runSerialized(() => this.runOnce(false));
        })();
      } else {
        // A disable either finishes the online:false write it already started or, still waiting
        // for a run, sees `stopped` and writes nothing.
        this.stopWork = this.disabling;
      }
    }
    // A repeated stop() waits for the same final write instead of starting a second, concurrent one.
    const work = this.stopWork;
    if (!work) return;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const timedOut = new Promise<void>((resolve) => {
      timeout = setTimeout(resolve, options.timeoutMs);
    });
    try {
      await Promise.race([work, timedOut]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  /**
   * Resolves once no run and no disable (including its online:false write) is in flight.
   * clearOwn waits on it so a late write cannot recreate the folder it removes; tests use it
   * instead of sleeping. A timer-scheduled follow-up run is not awaited.
   */
  async idle(): Promise<void> {
    while (this.running || this.disabling) await (this.disabling ?? this.running);
  }

  state(): DrivePublisherState {
    return {
      lastPublishedAt: this.lastPublishedAt,
      lastError: this.lastError,
      publishedThisRun: this.pcWrittenThisProcess,
    };
  }

  private clearTimers(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    this.debounceTimer = null;
    this.heartbeatTimer = null;
  }

  private startRun(online: boolean): void {
    if (this.stopped || !this.enabled) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    void this.runSerialized(() => this.runOnce(online));
  }

  /**
   * Spec §3-6: turning publishing off rewrites only the last pc.json this process wrote, with
   * online:false. It never builds, so no new session content leaves the PC.
   */
  private async disable(): Promise<void> {
    while (this.running) await this.running;
    if (this.enabled || this.stopped) return;
    const before = this.state();
    const last = this.lastPc;
    const target = this.options.target();
    // Whatever happens below, the next enabled run writes pc.json (online:true) again.
    this.lastPc = null;
    this.pcWrittenThisProcess = false;
    if (last && target && targetKey(target) === last.key) {
      await this.runSerialized(() => this.writeOffline(target, last.snapshot));
    }
    this.emitIfChanged(before, this.state());
  }

  private async writeOffline(target: PublishTarget, snapshot: PcSnapshot): Promise<void> {
    const startedAt = this.now();
    const writtenAt = new Date(startedAt).toISOString();
    try {
      await this.options.store(target).write("pc.json", JSON.stringify({ ...snapshot, online: false, writtenAt }));
      this.lastPcWriteAt = startedAt;
      this.lastPublishedAt = writtenAt;
      this.lastError = null;
    } catch (error) {
      this.lastError = errorMessage(error);
      this.options.log?.("publish failed", error);
    }
  }

  private runSerialized(body: () => Promise<void>): Promise<void> {
    this.lastRunStartedAt = this.now();
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
    const run = body()
      .catch((error) => this.options.log?.("publish run crashed", error))
      .then(() => {
        if (this.running === run) this.running = null;
        if (this.stopped || !this.enabled) return;
        this.armHeartbeat();
        if (this.rerun) {
          this.rerun = false;
          this.notify();
        }
      });
    this.running = run;
    return run;
  }

  private armHeartbeat(): void {
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      this.startRun(true);
    }, this.heartbeatDelay());
  }

  /**
   * R40: the heartbeat counts from the last pc.json write, so a run with nothing new does not
   * push it back. A run that was already due and still wrote no pc.json (a failure, or no target)
   * waits the full interval instead, so a failing Drive is not retried in a tight loop.
   */
  private heartbeatDelay(): number {
    if (this.lastPcWriteAt === null) return HEARTBEAT_MS;
    const dueAt = this.lastPcWriteAt + HEARTBEAT_MS;
    if (this.lastRunStartedAt !== null && this.lastRunStartedAt >= dueAt) return HEARTBEAT_MS;
    return Math.max(0, dueAt - this.now());
  }

  private emitIfChanged(before: DrivePublisherState, after: DrivePublisherState): void {
    if (
      before.lastPublishedAt !== after.lastPublishedAt ||
      before.lastError !== after.lastError ||
      before.publishedThisRun !== after.publishedThisRun
    ) {
      this.options.onStateChange?.();
    }
  }

  private async readCache(target: PublishTarget): Promise<PublishedCache> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.options.publishedPath, "utf8")) as Record<
        string,
        unknown
      >;
      if (
        parsed.format !== PUBLISHED_FORMAT ||
        parsed.version !== PUBLISHED_VERSION ||
        parsed.base !== target.base ||
        parsed.hostId !== target.hostId ||
        typeof parsed.pcHash !== "string" ||
        typeof parsed.handoffs !== "object" ||
        parsed.handoffs === null
      ) {
        return emptyCache();
      }
      const handoffs: Record<string, string> = {};
      for (const [id, hash] of Object.entries(parsed.handoffs as Record<string, unknown>)) {
        if (typeof hash === "string") handoffs[id] = hash;
      }
      return { pcHash: parsed.pcHash, handoffs };
    } catch {
      return emptyCache();
    }
  }

  private async saveCache(target: PublishTarget, cache: PublishedCache): Promise<void> {
    await fs.mkdir(path.dirname(this.options.publishedPath), { recursive: true });
    await writeFileAtomic(
      this.options.publishedPath,
      JSON.stringify({
        format: PUBLISHED_FORMAT,
        version: PUBLISHED_VERSION,
        base: target.base,
        hostId: target.hostId,
        pcHash: cache.pcHash,
        handoffs: cache.handoffs,
      }),
      // A local file, but a transient lock (antivirus, indexer) must not fail a run that reached Drive (R42).
      { retry: true },
    );
  }

  private async runOnce(online: boolean): Promise<void> {
    const target = this.options.target();
    if (!target) return;
    const before = this.state();
    try {
      const startedAt = this.now();
      const writtenAt = new Date(startedAt).toISOString();
      const store = this.options.store(target);
      let cache = await this.readCache(target);
      let orphanIds: string[] = [];

      const key = targetKey(target);
      if (this.reconciledKey !== key) {
        await store.cleanupTmp();
        const presentIds = await store.listOwnHandoffIds();
        const present = new Set(presentIds);
        orphanIds = presentIds;
        cache = {
          pcHash: cache.pcHash,
          handoffs: Object.fromEntries(
            Object.entries(cache.handoffs).filter(([id]) => present.has(id)),
          ),
        };
      }

      const { snapshot, handoffs } = await this.options.build(online, writtenAt);
      const nextHandoffs: Record<string, string> = {};
      for (const file of handoffs) {
        const id = file.session.sessionId;
        const hash = stableHash(withoutWrittenAt(file));
        if (cache.handoffs[id] !== hash) {
          await store.write(`handoffs/${id}.json`, JSON.stringify(file));
        }
        nextHandoffs[id] = hash;
      }
      const removable = new Set([...Object.keys(cache.handoffs), ...orphanIds]);
      for (const id of removable) {
        if (!(id in nextHandoffs)) await store.remove(`handoffs/${id}.json`);
      }

      const pcHash = stableHash(withoutWrittenAt(snapshot));
      const heartbeatDue =
        this.lastPcWriteAt === null || startedAt - this.lastPcWriteAt >= HEARTBEAT_MS;
      if (pcHash !== cache.pcHash || !this.pcWrittenThisProcess || heartbeatDue) {
        await store.write("pc.json", JSON.stringify(snapshot));
        this.pcWrittenThisProcess = true;
        this.lastPcWriteAt = startedAt;
        this.lastPc = { key, snapshot };
      }

      await this.saveCache(target, { pcHash, handoffs: nextHandoffs });
      this.reconciledKey = key;
      this.lastPublishedAt = writtenAt;
      this.lastError = null;
    } catch (error) {
      this.lastError = errorMessage(error);
      this.options.log?.("publish failed", error);
    }
    this.emitIfChanged(before, this.state());
  }
}
