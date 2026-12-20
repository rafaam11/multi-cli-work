import { EMPTY_USAGE_SNAPSHOT, USAGE_PROVIDERS, type ProviderUsage, type UsageProvider, type UsageSnapshot, type UsageWindow } from "../../shared/usage-types";

const POLL_MS = 5 * 60_000;
const MIN_REFRESH_MS = 60_000;
const FIRST_BACKOFF_MS = 15_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const WARN_AT_PERCENT = 90;

function parseProviderUsage(value: unknown): ProviderUsage | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { windows?: unknown; plan?: unknown; updatedAt?: unknown };
  if (!Array.isArray(raw.windows) || typeof raw.updatedAt !== "string") return null;
  const windows = raw.windows.flatMap((window): UsageWindow[] => {
    if (!window || typeof window !== "object") return [];
    const { kind, usedPercent, resetsAt, group } = window as Record<string, unknown>;
    if ((kind !== "5h" && kind !== "weekly" && kind !== "other") || typeof usedPercent !== "number") return [];
    return [{ kind, usedPercent, resetsAt: typeof resetsAt === "string" ? resetsAt : null, ...(typeof group === "string" ? { group } : {}) }];
  });
  return { windows, plan: typeof raw.plan === "string" ? raw.plan : null, updatedAt: raw.updatedAt };
}

/** The saved snapshot (`usage-snapshot.json`), or null for anything unreadable. */
export function parseUsageSnapshot(text: string): UsageSnapshot | null {
  try {
    const raw = JSON.parse(text) as Partial<Record<UsageProvider, unknown>>;
    if (!raw || typeof raw !== "object") return null;
    // A snapshot saved before a provider was tracked lacks its key; that reads as never read.
    return { claude: parseProviderUsage(raw.claude), codex: parseProviderUsage(raw.codex), agy: parseProviderUsage(raw.agy) };
  } catch {
    return null;
  }
}

/** One attempt to read Claude usage: figures, nothing to read (no login, API key), or try later. */
export type ClaudeReading =
  | { kind: "ok"; usage: ProviderUsage }
  | { kind: "unavailable" }
  | { kind: "retry"; afterMs?: number };

export interface UsageServiceOptions {
  claude(): Promise<ClaudeReading>;
  codex(): Promise<ProviderUsage | null>;
  /** Antigravity, by running its own usage command; null when it is not installed or failed. */
  agy?(): Promise<ProviderUsage | null>;
  /** Claude is only asked while it is in use — the endpoint is someone else's to be polite to. */
  hasLiveClaudeSession(): boolean;
  /** Antigravity is asked only while a session of it runs — its usage command asks its server. */
  hasLiveAgySession?(): boolean;
  enabled(): boolean;
  notifyEnabled(): boolean;
  notify(provider: UsageProvider, window: UsageWindow): void;
  /** 90% 경고를 보냈던 창이 초기화된 뒤 다시 여유로워졌을 때 한 번 알린다. */
  notifyReset?(provider: UsageProvider, window: UsageWindow): void;
  /** 테스트에서 현재 시각을 고정하려고 둔다. */
  now?: () => number;
  /** The last snapshot, so the gauge has something to show right after a start. */
  store: { read(): Promise<UsageSnapshot | null>; write(snapshot: UsageSnapshot): Promise<void> };
}

/**
 * Keeps the subscription usage of Claude, Codex and Antigravity current: a reading on start, then every five
 * minutes, and on demand (the gauge's popover) no more than once a minute. Claude failures back off
 * from 15 seconds to five minutes, or as long as the server's Retry-After asks.
 */
export class UsageService {
  private current: UsageSnapshot = { ...EMPTY_USAGE_SNAPSHOT };
  private readonly listeners = new Set<(snapshot: UsageSnapshot) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRefreshAt = 0;
  private claudeBlockedUntil = 0;
  private claudeBackoffMs = FIRST_BACKOFF_MS;
  private claudeRead = false;
  private readonly warned = new Set<string>();
  private readonly warnedActive = new Map<
    string,
    { provider: UsageProvider; kind: UsageWindow["kind"]; group?: string; resetsAt: string | null }
  >();
  private refreshing: Promise<UsageSnapshot> | null = null;

  constructor(private readonly options: UsageServiceOptions) {}

  async start(): Promise<void> {
    const saved = await this.options.store.read().catch(() => null);
    if (saved) this.current = saved;
    // Saved figures already crossed are not news.
    for (const provider of USAGE_PROVIDERS) {
      for (const window of this.current[provider]?.windows ?? []) {
        if (window.usedPercent >= WARN_AT_PERCENT) {
          this.warned.add(this.warnKey(provider, window));
          this.warnedActive.set(this.slotKey(provider, window), {
            provider,
            kind: window.kind,
            group: window.group,
            resetsAt: window.resetsAt,
          });
        }
      }
    }
    if (saved) this.publish();
    await this.refresh(true);
    this.timer = setInterval(() => void this.refresh(true), POLL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  snapshot(): UsageSnapshot {
    return this.current;
  }

  onChange(listener: (snapshot: UsageSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `scheduled` is the timer's own tick; a request from the UI is held to once a minute. */
  refresh(scheduled = false): Promise<UsageSnapshot> {
    if (this.refreshing) return this.refreshing;
    if (!this.options.enabled()) return Promise.resolve(this.current);
    const now = this.options.now?.() ?? Date.now();
    if (!scheduled && now - this.lastRefreshAt < MIN_REFRESH_MS) return Promise.resolve(this.current);
    this.lastRefreshAt = now;
    this.refreshing = this.read(now).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async read(now: number): Promise<UsageSnapshot> {
    const next: UsageSnapshot = { ...this.current };
    const askClaude = (!this.claudeRead || this.options.hasLiveClaudeSession()) && now >= this.claudeBlockedUntil;
    if (askClaude) {
      const reading = await this.options.claude().catch((): ClaudeReading => ({ kind: "retry" }));
      if (reading.kind === "ok") {
        this.claudeRead = true;
        this.claudeBackoffMs = FIRST_BACKOFF_MS;
        next.claude = reading.usage;
      } else if (reading.kind === "unavailable") {
        this.claudeRead = true;
      } else {
        const wait = Math.min(MAX_BACKOFF_MS, reading.afterMs ?? this.claudeBackoffMs);
        this.claudeBlockedUntil = now + wait;
        this.claudeBackoffMs = Math.min(MAX_BACKOFF_MS, this.claudeBackoffMs * 2);
      }
    }
    const codex = await this.options.codex().catch(() => null);
    if (codex) next.codex = codex;
    // Unlike Claude, not even once at start: agy is run as a process that asks its server, which an
    // installed-but-unused CLI should not be made to do on every launch. The saved figures show meanwhile.
    if (this.options.agy && this.options.hasLiveAgySession?.()) {
      const agy = await this.options.agy().catch(() => null);
      if (agy) next.agy = agy;
    }

    const changed = JSON.stringify(next) !== JSON.stringify(this.current);
    this.current = next;
    this.notifyOnReset(now);
    this.warnOnCrossing();
    if (changed) {
      this.publish();
      await this.options.store.write(next).catch(() => undefined);
    }
    return next;
  }

  private slotKey(provider: string, window: Pick<UsageWindow, "kind" | "group">): string {
    return `${provider}:${window.group ? `${window.group}:` : ""}${window.kind}`;
  }

  private warnKey(provider: string, window: UsageWindow): string {
    return `${this.slotKey(provider, window)}:${window.resetsAt ?? ""}`;
  }

  private notifyOnReset(now: number): void {
    for (const [slot, prev] of [...this.warnedActive.entries()]) {
      const latest = this.current[prev.provider]?.windows.find(
        (window) => window.kind === prev.kind && (window.group ?? undefined) === prev.group,
      );
      if (!latest) continue;
      const resetAtMs = prev.resetsAt !== null ? Date.parse(prev.resetsAt) : Number.NaN;
      const resetPassed = Number.isFinite(resetAtMs) && resetAtMs <= now && latest.usedPercent < WARN_AT_PERCENT;
      const droppedSignificantly = latest.usedPercent < 50 && (latest.resetsAt !== prev.resetsAt || prev.resetsAt === null);
      if (!resetPassed && !droppedSignificantly) continue;
      this.warnedActive.delete(slot);
      if (this.options.notifyEnabled()) this.options.notifyReset?.(prev.provider, latest);
    }
  }

  private warnOnCrossing(): void {
    for (const provider of USAGE_PROVIDERS) {
      for (const window of this.current[provider]?.windows ?? []) {
        if (window.usedPercent < WARN_AT_PERCENT) continue;
        this.warnedActive.set(this.slotKey(provider, window), {
          provider,
          kind: window.kind,
          group: window.group,
          resetsAt: window.resetsAt,
        });
        const key = this.warnKey(provider, window);
        if (this.warned.has(key)) continue;
        this.warned.add(key);
        if (this.options.notifyEnabled()) this.options.notify(provider, window);
      }
    }
  }

  private publish(): void {
    for (const listener of this.listeners) listener(this.current);
  }
}
