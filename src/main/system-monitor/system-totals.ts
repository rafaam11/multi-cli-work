import type { SystemMonitorState, SystemTotals } from "../../shared/system-monitor-types";

/** `os.cpus()[n].times`. */
export interface CpuTimes {
  user: number;
  nice: number;
  sys: number;
  idle: number;
  irq: number;
}

const total = (times: CpuTimes): number => times.user + times.nice + times.sys + times.idle + times.irq;

/** The share of the time between two readings that the cores were not idle, 0–100 to a tenth. */
export function cpuPercentBetween(before: readonly CpuTimes[], after: readonly CpuTimes[]): number {
  if (before.length !== after.length) return 0;
  let elapsed = 0;
  let idle = 0;
  after.forEach((times, index) => {
    elapsed += total(times) - total(before[index]!);
    idle += times.idle - before[index]!.idle;
  });
  if (elapsed <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((1 - idle / elapsed) * 1000) / 10));
}

export function memoryTotals(totalBytes: number, freeBytes: number): Omit<SystemTotals, "cpuPercent"> {
  const used = Math.max(0, totalBytes - freeBytes);
  return {
    memoryPercent: totalBytes > 0 ? Math.round((used / totalBytes) * 1000) / 10 : 0,
    memoryUsedBytes: used,
    memoryTotalBytes: totalBytes,
  };
}

export interface SystemTotalsOptions {
  supported: boolean;
  readCpus(): CpuTimes[];
  readMemory(): { total: number; free: number };
  /** The main window is on screen; readings are not published while it is not. */
  visible(): boolean;
  /** Returns what stops it. */
  setInterval(callback: () => void, ms: number): () => void;
  intervalMs?: number;
}

/**
 * The title bar's CPU and memory figures. Node reads both itself, so keeping them fresh costs no
 * extra process: one timer, and nothing is sent while the window is hidden.
 */
export class SystemTotalsService {
  private readonly listeners = new Set<(state: SystemMonitorState) => void>();
  private readonly jobs = new Set<() => void>();
  private stopTimer: (() => void) | null = null;
  private lastCpus: CpuTimes[] | null = null;
  private totals: SystemTotals | null = null;

  constructor(private readonly options: SystemTotalsOptions) {}

  state(): SystemMonitorState {
    return { supported: this.options.supported, totals: this.totals };
  }

  onChange(listener: (state: SystemMonitorState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Work that rides the same timer whether or not the window is visible. */
  onTick(job: () => void): () => void {
    this.jobs.add(job);
    return () => this.jobs.delete(job);
  }

  start(): void {
    if (!this.options.supported || this.stopTimer) return;
    this.lastCpus = this.options.readCpus();
    this.stopTimer = this.options.setInterval(() => this.tick(), this.options.intervalMs ?? 2_000);
  }

  stop(): void {
    this.stopTimer?.();
    this.stopTimer = null;
    this.lastCpus = null;
  }

  private tick(): void {
    for (const job of this.jobs) {
      try {
        job();
      } catch (error) {
        console.error("System monitor tick job failed", error);
      }
    }
    const cpus = this.options.readCpus();
    const before = this.lastCpus;
    this.lastCpus = cpus;
    if (!before || !this.options.visible()) return;
    const memory = this.options.readMemory();
    this.totals = { cpuPercent: cpuPercentBetween(before, cpus), ...memoryTotals(memory.total, memory.free) };
    const state = this.state();
    for (const listener of this.listeners) listener(state);
  }
}
