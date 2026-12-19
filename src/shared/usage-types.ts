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

export interface UsageSample extends UsageWindow {
  provider: UsageProvider;
  observedAt: string;
}
export interface UsageHistorySnapshot { samples: UsageSample[]; warning?: string }

/**
 * Per window kind, the one closest to its limit — what the title bar's rings and the history chart
 * show for a provider with several quota groups. Windows without a group pass through unchanged.
 */
export function tightestWindows(windows: readonly UsageWindow[]): UsageWindow[] {
  if (!windows.some((window) => window.group)) return [...windows];
  const tightest = new Map<UsageWindowKind, UsageWindow>();
  for (const window of windows) {
    const current = tightest.get(window.kind);
    if (!current || window.usedPercent > current.usedPercent) tightest.set(window.kind, window);
  }
  return [...tightest.values()];
}
