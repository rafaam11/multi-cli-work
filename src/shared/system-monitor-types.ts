/** Whole-machine load, as the title bar shows it. */
export interface SystemTotals {
  /** 0–100 across every logical core. */
  cpuPercent: number;
  /** 0–100 of physical memory in use. */
  memoryPercent: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
}

/** `supported` is false where the app cannot list processes (anything but Windows): the gauge hides. */
export interface SystemMonitorState {
  supported: boolean;
  totals: SystemTotals | null;
}

/** Why a process without a living owner is marked. `left` is known; `guess` is only likely. */
export type ProcessOrphan = { kind: "left"; sessionLabel: string } | { kind: "guess" };

export interface ProcessRow {
  pid: number;
  name: string;
  /** Milliseconds since the epoch. With the pid it names one process, even after the pid is reused. */
  createdAt: number;
  /** 0–100 across every logical core, like Task Manager. */
  cpuPercent: number;
  memoryBytes: number;
  /** Null when the machine reports no per-process GPU load. */
  gpuPercent: number | null;
  /** What the process does inside its app, where the app says: "탭·페이지", "GPU", "본체"… */
  role?: string;
  orphan?: ProcessOrphan;
  killable: boolean;
}

export type ProcessGroupKind = "session" | "app" | "self";

/** One line of the list: an app, an MCW session and everything it started, or MCW itself. */
export interface ProcessGroup {
  id: string;
  kind: ProcessGroupKind;
  label: string;
  /** The agent of a session group ("claude", "codex"…). */
  detail?: string;
  cpuPercent: number;
  memoryBytes: number;
  gpuPercent: number | null;
  /** How many of its processes are marked as orphans. */
  orphanCount: number;
  killable: boolean;
  /** Highest CPU first. */
  processes: ProcessRow[];
}

export interface ProcessListSnapshot {
  sampledAt: string;
  /** Whole-machine GPU load, null when unknown. */
  gpuPercent: number | null;
  /** Highest CPU first. */
  groups: ProcessGroup[];
}

export type ProcessKillRequest =
  | { kind: "process"; pid: number; createdAt: number }
  /** Everything in the group; a session group ends the session the normal way. */
  | { kind: "group"; groupId: string };

export type ProcessKillFailure = "gone" | "denied" | "protected" | "failed";

export interface ProcessKillResult {
  ok: boolean;
  failed: Array<{ pid: number; reason: ProcessKillFailure }>;
}

export const EMPTY_SYSTEM_MONITOR_STATE: SystemMonitorState = { supported: false, totals: null };
