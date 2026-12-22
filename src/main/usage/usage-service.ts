import {
  EMPTY_USAGE_SNAPSHOT,
  USAGE_PROVIDERS,
  type ProviderUsage,
  type UsageIssues,
  type UsageProvider,
  type UsageRefreshResult,
  type UsageSnapshot,
  type UsageWindow,
} from "../../shared/usage-types";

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

/**
 * One attempt to read Claude usage: figures, nothing to read (no login, API key), or try later.
 * `limited` is the server's own request to wait; `expired` a login only Claude Code can renew.
 */
export type ClaudeReading =
  | { kind: "ok"; usage: ProviderUsage }
  | { kind: "unavailable" }
  | { kind: "retry"; afterMs?: number; reason?: "limited" | "expired" };

/**
 * `scheduled` is the timer's own tick, `opened` the popover opening (held to once a minute), and
 * `forced` its button: every provider, now, whether or not a session of it runs.
 */
export type UsageRefreshTrigger = "scheduled" | "opened" | "forced";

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
 * minutes, when the gauge's popover opens (no more than once a minute), and whenever its button is
 * pressed. Claude failures back off from 15 seconds to five minutes; the button may skip that, but
 * not a wait the server itself asked for.
 */
export class UsageService {
  private current: UsageSnapshot = { ...EMPTY_USAGE_SNAPSHOT };
  private readonly listeners = new Set<(snapshot: UsageSnapshot) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRefreshAt = 0;
  private claudeBlockedUntil = 0;
  /** The part of the wait Claude's server asked for, which nothing here overrides. */
  private claudeLimitedUntil = 0;
  private claudeBackoffMs = FIRST_BACKOFF_MS;
  private claudeRead = false;
  private readonly warned = new Set<string>();
  private readonly warnedActive = new Map<
    string,
    { provider: UsageProvider; kind: UsageWindow["kind"]; group?: string; resetsAt: string | null }
  >();
  private refreshing: { forced: boolean; result: Promise<UsageRefreshResult> } | null = null;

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
    await this.refresh("scheduled");
    this.timer = setInterval(() => void this.refresh("scheduled"), POLL_MS);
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

  refresh(trigger: UsageRefreshTrigger = "opened"): Promise<UsageRefreshResult> {
    const forced = trigger === "forced";
    if (this.refreshing) {
      const { result } = this.refreshing;
      // A reading already under way may be leaving providers out; a forced one follows it.
      return forced && !this.refreshing.forced ? result.then(() => this.refresh("forced")) : result;
    }
    const now = this.options.now?.() ?? Date.now();
    if (!this.options.enabled() || (trigger === "opened" && now - this.lastRefreshAt < MIN_REFRESH_MS)) {
      return Promise.resolve({ snapshot: this.current, issues: {} });
    }
    this.lastRefreshAt = now;
    const result = this.read(now, forced).finally(() => {
      this.refreshing = null;
    });
    this.refreshing = { forced, result };
    return result;
  }

  private async read(now: number, forced: boolean): Promise<UsageRefreshResult> {
    const before = JSON.stringify(this.current);
    // Shown as each arrives: agy's command alone can take ten seconds.
    const arrived = (provider: UsageProvider, figures: ProviderUsage) => {
      if (JSON.stringify(figures) === JSON.stringify(this.current[provider])) return;
      this.current = { ...this.current, [provider]: figures };
      this.publish();
    };
    const issues: UsageIssues = {};
    // No figures from a provider that never had any here means it is not in use, not that it failed.
    const missed = (provider: UsageProvider) => {
      if (this.current[provider]) issues[provider] = { kind: "failed" };
    };

    const readClaude = async () => {
      if (!forced && this.claudeRead && !this.options.hasLiveClaudeSession()) return;
      if (now < this.claudeLimitedUntil) {
        issues.claude = { kind: "waiting", retryAt: new Date(this.claudeLimitedUntil).toISOString() };
        return;
      }
      if (!forced && now < this.claudeBlockedUntil) return;
      const reading = await this.options.claude().catch((): ClaudeReading => ({ kind: "retry" }));
      if (reading.kind === "ok") {
        this.claudeRead = true;
        this.claudeBackoffMs = FIRST_BACKOFF_MS;
        this.claudeBlockedUntil = 0;
        arrived("claude", reading.usage);
      } else if (reading.kind === "unavailable") {
        this.claudeRead = true;
        missed("claude");
      } else {
        const limited = reading.reason === "limited" && reading.afterMs !== undefined;
        const asked = reading.afterMs ?? this.claudeBackoffMs;
        this.claudeBlockedUntil = now + (limited ? asked : Math.min(MAX_BACKOFF_MS, asked));
        this.claudeBackoffMs = Math.min(MAX_BACKOFF_MS, this.claudeBackoffMs * 2);
        if (limited) {
          this.claudeLimitedUntil = this.claudeBlockedUntil;
          issues.claude = { kind: "waiting", retryAt: new Date(this.claudeLimitedUntil).toISOString() };
        } else {
          issues.claude = { kind: reading.reason === "expired" ? "expired" : "failed" };
        }
      }
    };
    const readCodex = async () => {
      const codex = await this.options.codex().catch(() => null);
      if (codex) arrived("codex", codex);
      else missed("codex");
    };
    // Unlike Claude, not even once at start: agy is run as a process that asks its server, which an
    // installed-but-unused CLI should not be made to do on every launch. The saved figures show meanwhile.
    const readAgy = async () => {
      if (!this.options.agy || !(forced || this.options.hasLiveAgySession?.())) return;
      const agy = await this.options.agy().catch(() => null);
      if (agy) arrived("agy", agy);
      else missed("agy");
    };
    // Side by side, so one slow provider does not hold up the rest of what the button waits for.
    await Promise.all([readClaude(), readCodex(), readAgy()]);

    this.notifyOnReset(now);
    this.warnOnCrossing();
    if (JSON.stringify(this.current) !== before) await this.options.store.write(this.current).catch(() => undefined);
    return { snapshot: this.current, issues };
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
