import type { CrossPcEntry, PcClaim } from "../../shared/cross-pc-types";
import type { DriveStore, PcStamp } from "./drive-store";

export const READ_INTERVAL_MS = 60_000;

export interface CrossPcReaderOptions {
  /** Null while there is no Drive base. */
  store(): Pick<DriveStore, "listOtherPcs" | "listClaims"> | null;
  onChange(): void;
  intervalMs?: number;
  log?(message: string, error?: unknown): void;
}

interface CachedPc {
  stamp: PcStamp;
  entry: CrossPcEntry;
}

interface CachedClaims {
  stamp: PcStamp;
  claims: PcClaim[];
}

export interface HostClaims {
  hostId: string;
  claims: PcClaim[];
}

function writtenAtMs(entry: CrossPcEntry): number {
  const parsed = Date.parse(entry.writtenAt);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/** Polls the other PCs' Drive folders and keeps their last good snapshot in memory. */
export class CrossPcReader {
  private readonly intervalMs: number;
  private readonly log: (message: string, error?: unknown) => void;
  private cache = new Map<string, CachedPc>();
  /** Every PC's claims.json, the own one included. */
  private claimCache = new Map<string, CachedClaims>();
  private generation = 0;
  private stopped = false;
  private polling = false;
  /** reset() cleared a non-empty list; the next completed refresh must announce it. */
  private resetPending = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private current: Promise<void> | null = null;
  private queued: Promise<void> | null = null;

  constructor(private readonly options: CrossPcReaderOptions) {
    this.intervalMs = options.intervalMs ?? READ_INTERVAL_MS;
    this.log = options.log ?? (() => undefined);
  }

  start(): void {
    if (this.stopped) return;
    this.polling = true;
    void this.refresh();
  }

  /** Serialized: a call during a refresh runs exactly one more refresh afterwards. */
  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.current) {
      this.current = this.runOnce().finally(() => {
        this.current = null;
      });
      return this.current;
    }
    if (!this.queued) {
      this.queued = this.current.then(() => {
        this.queued = null;
        return this.refresh();
      });
    }
    return this.queued;
  }

  reset(): void {
    this.generation += 1;
    if (this.cache.size > 0 || this.claimCache.size > 0) this.resetPending = true;
    this.cache = new Map();
    this.claimCache = new Map();
    void this.refresh();
  }

  claims(): HostClaims[] {
    return [...this.claimCache].map(([hostId, cached]) => ({ hostId, claims: structuredClone(cached.claims) }));
  }

  list(): CrossPcEntry[] {
    return [...this.cache.values()]
      .map((cached) => structuredClone(cached.entry))
      .sort((a, b) => {
        const left = writtenAtMs(a);
        const right = writtenAtMs(b);
        if (left === right) return 0; // also keeps two unparseable values equal
        return right > left ? 1 : -1;
      });
  }

  stop(): void {
    this.stopped = true;
    this.polling = false;
    this.generation += 1;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (this.stopped || !this.polling) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, this.intervalMs);
  }

  private notify(): void {
    try {
      this.options.onChange();
    } catch (error) {
      this.log("cross-pc reader: onChange failed", error);
    }
  }

  private async runOnce(): Promise<void> {
    try {
      const generation = this.generation;
      let changed = await this.readOnce(generation);
      if (generation === this.generation && this.resetPending) {
        this.resetPending = false;
        changed = true;
      }
      if (changed) this.notify();
    } catch (error) {
      this.log("cross-pc reader: refresh failed", error);
    } finally {
      this.schedule();
    }
  }

  /** Returns true when the visible list or claims changed. */
  private async readOnce(generation: number): Promise<boolean> {
    const store = this.options.store();
    if (!store) {
      const had = this.cache.size > 0 || this.claimCache.size > 0;
      this.cache = new Map();
      this.claimCache = new Map();
      return had;
    }
    const pcsChanged = await this.readPcs(store, generation);
    const claimsChanged = await this.readClaims(store, generation);
    return pcsChanged || claimsChanged;
  }

  private async readClaims(store: Pick<DriveStore, "listClaims">, generation: number): Promise<boolean> {
    const known = new Map<string, PcStamp>();
    for (const [hostId, cached] of this.claimCache) known.set(hostId, cached.stamp);

    let results;
    try {
      results = await store.listClaims(known);
    } catch (error) {
      if (generation === this.generation) this.log("cross-pc reader: reading claims failed", error);
      return false;
    }
    if (this.stopped || generation !== this.generation) return false;

    let changed = false;
    const next = new Map<string, CachedClaims>();
    for (const result of results) {
      const previous = this.claimCache.get(result.hostId);
      if (result.status === "read") {
        next.set(result.hostId, { stamp: result.stamp, claims: result.claims });
        changed = true;
      } else if (result.status === "unchanged" || result.status === "broken") {
        if (previous) next.set(result.hostId, previous);
      }
      // "skip" drops the entry.
    }
    for (const hostId of this.claimCache.keys()) {
      if (!next.has(hostId)) changed = true;
    }
    this.claimCache = next;
    return changed;
  }

  private async readPcs(store: Pick<DriveStore, "listOtherPcs">, generation: number): Promise<boolean> {
    const known = new Map<string, PcStamp>();
    for (const [hostId, cached] of this.cache) known.set(hostId, cached.stamp);

    let results;
    try {
      results = await store.listOtherPcs(known);
    } catch (error) {
      if (generation === this.generation) this.log("cross-pc reader: reading other PCs failed", error);
      return false;
    }
    if (this.stopped || generation !== this.generation) return false;

    let changed = false;
    const next = new Map<string, CachedPc>();
    for (const result of results) {
      const previous = this.cache.get(result.hostId);
      if (result.status === "read") {
        const { snapshot } = result;
        next.set(result.hostId, {
          stamp: result.stamp,
          entry: {
            hostId: snapshot.hostId,
            pcName: snapshot.pcName,
            appVersion: snapshot.appVersion,
            online: snapshot.online,
            writtenAt: snapshot.writtenAt,
            sessions: snapshot.sessions,
          },
        });
        changed = true;
      } else if (result.status === "unchanged" || result.status === "broken") {
        if (previous) next.set(result.hostId, previous);
      }
      // "skip" drops the entry.
    }
    for (const hostId of this.cache.keys()) {
      if (!next.has(hostId)) changed = true;
    }
    this.cache = next;
    return changed;
  }
}
