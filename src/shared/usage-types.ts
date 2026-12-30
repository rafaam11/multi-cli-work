/** Which rate-limit window a usage figure belongs to. */
export type UsageWindowKind = "5h" | "weekly" | "other";

export interface UsageWindow {
  kind: UsageWindowKind;
  /** 0–100. */
  usedPercent: number;
  /** ISO time the window resets, when the provider said. */
  resetsAt: string | null;
  /**
   * The model group the window's quota covers, for a provider with more than one (Antigravity:
   * "Gemini", "Claude·GPT"). Absent for a provider with a single quota.
   */
  group?: string;
}

export interface ProviderUsage {
  windows: UsageWindow[];
  /** "max", "pro", "prolite"… as the provider names the plan; null when it did not say. */
  plan: string | null;
  /** ISO time these figures were read. */
  updatedAt: string;
}

/** The subscriptions the app tracks, in the order the title bar shows them. */
export const USAGE_PROVIDERS = ["claude", "codex", "agy"] as const;
export type UsageProvider = (typeof USAGE_PROVIDERS)[number];

export const USAGE_PROVIDER_NAMES: Record<UsageProvider, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
};

/** The last known usage of each subscription. Null for a provider never read on this machine. */
export type UsageSnapshot = Record<UsageProvider, ProviderUsage | null>;

export const EMPTY_USAGE_SNAPSHOT: UsageSnapshot = { claude: null, codex: null, agy: null };

/** Why the last reading of a provider brought no new figures. */
export type UsageReadIssue =
  | { kind: "failed" }
  /** Claude's login has run out; Claude Code renews it when it next runs. */
  | { kind: "expired" }
  /** The provider's server asked to be left alone until then (ISO time). */
  | { kind: "waiting"; retryAt: string };
export type UsageIssues = Partial<Record<UsageProvider, UsageReadIssue>>;

export interface UsageRefreshResult {
  snapshot: UsageSnapshot;
  issues: UsageIssues;
}

export interface UsageSample extends UsageWindow {
  provider: UsageProvider;
  observedAt: string;
}
export interface UsageHistorySnapshot { samples: UsageSample[]; warning?: string }

const WINDOW_ORDER: Record<UsageWindowKind, number> = { "5h": 0, weekly: 1, other: 2 };

/**
 * Five hours, then the week, within each quota group. Providers list their windows in orders of
 * their own (Antigravity: the week first), so every place that shows them goes through this.
 */
export function orderedWindows(windows: readonly UsageWindow[]): UsageWindow[] {
  const groups = [...new Set(windows.map((window) => window.group))];
  return [...windows].sort(
    (a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || WINDOW_ORDER[a.kind] - WINDOW_ORDER[b.kind],
  );
}

/**
 * Per window kind, the one closest to its limit — what the title bar's figures and the history chart
 * show for a provider with several quota groups. Windows without a group are only put in order.
 */
export function tightestWindows(windows: readonly UsageWindow[]): UsageWindow[] {
  if (!windows.some((window) => window.group)) return orderedWindows(windows);
  const tightest = new Map<UsageWindowKind, UsageWindow>();
  for (const window of windows) {
    const current = tightest.get(window.kind);
    if (!current || window.usedPercent > current.usedPercent) tightest.set(window.kind, window);
  }
  return [...tightest.values()].sort((a, b) => WINDOW_ORDER[a.kind] - WINDOW_ORDER[b.kind]);
}

/** Percent used from which the title bar brings a hidden window back — where the gauge turns amber. */
export const BAR_WARNING_PERCENT = 60;

/**
 * What the title bar itself shows for a provider: the five-hour window, and the week only once it is
 * worth a warning. A provider without a five-hour window shows the one nearest its limit instead of
 * nothing. The popover still lists every window.
 */
export function barWindows(windows: readonly UsageWindow[]): UsageWindow[] {
  const tightest = tightestWindows(windows);
  if (!tightest.some((window) => window.kind === "5h")) {
    const nearest = tightest.reduce<UsageWindow | null>(
      (best, window) => (!best || window.usedPercent > best.usedPercent ? window : best),
      null,
    );
    return nearest ? [nearest] : [];
  }
  return tightest.filter((window) => window.kind === "5h" || (window.kind === "weekly" && window.usedPercent >= BAR_WARNING_PERCENT));
}
