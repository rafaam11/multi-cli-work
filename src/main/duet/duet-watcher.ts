import type { DuetCommit, DuetRepoState, DuetSnapshot } from "../../shared/duet-types";
import { repoSyncKey } from "../repo-sync/engine/paths";
import { inspectRepo, type InspectOptions, type InspectResult } from "./duet-git";
import { SEEN_LIMIT, type DuetWatchState } from "./duet-state";

/**
 * Duet 커밋 수신 감시기. 앱이 켜져 있는 동안 정해진 간격(기본 5분)마다 대상 레포를 `git fetch`하고, 원격에 새로
 * 올라온 Duet·클라우드 Claude 커밋과 로컬 미커밋 변경과의 겹침을 찾는다.
 *
 * - merge하지 않는다. 레포 최신화(repo-sync, 계약 docs/contracts/repo-sync.md)는 건드리지 않고, fetch는 그 엔진과 같은
 *   레포별 파일 잠금 안에서 돌려 서로 겹치지 않게 한다.
 * - 처음 보는 레포는 알리지 않고 기준만 잡는다 — 켜자마자 지난 하루치 커밋이 한꺼번에 울리지 않게.
 * - 같은 커밋·같은 겹침은 두 번 알리지 않는다(duet-watch.json).
 */

export interface DuetTarget {
  path: string;
  label: string;
}

export interface DuetWatchSettings {
  enabled: boolean;
  intervalMinutes: number;
}

export type DuetEvent =
  | { kind: "commits"; repoPath: string; label: string; commits: DuetCommit[] }
  | { kind: "overlap"; repoPath: string; label: string; files: string[] };

export interface DuetWatcherOptions {
  /** 감시 후보. 클라우드 동기화 폴더는 이미 빠져 있어야 한다. */
  targets(): Promise<DuetTarget[]>;
  settings(): DuetWatchSettings;
  store: { read(): Promise<DuetWatchState>; write(state: DuetWatchState): Promise<void> };
  /** fetch를 레포 잠금 안에서 돌린다. 잠금을 못 얻으면 false. */
  withLock?: InspectOptions["withLock"];
  inspect?: (repoPath: string, options: InspectOptions) => Promise<InspectResult>;
  onChange?(snapshot: DuetSnapshot): void;
  onEvents?(events: DuetEvent[]): void;
  now?: () => Date;
  platform?: NodeJS.Platform;
  concurrency?: number;
  /** 앱 시작 뒤 첫 바퀴까지 기다리는 시간. 시작을 무겁게 하지 않으려고 둔다. */
  initialDelayMs?: number;
  log?: (message: string, error?: unknown) => void;
}

export const DEFAULT_DUET_CONCURRENCY = 3;
export const DEFAULT_DUET_INITIAL_DELAY_MS = 30_000;

/** 겹침을 같은 것으로 볼 열쇠. 파일 목록이 같으면 같은 겹침이다. */
export function overlapKeyOf(files: readonly string[]): string | null {
  return files.length === 0 ? null : [...files].sort().join("\n");
}

async function runPool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await work(item as T);
    }
  });
  await Promise.all(workers);
}

export class DuetWatcher {
  private current: DuetSnapshot;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<DuetSnapshot> | null = null;
  private started = false;
  private disposed = false;
  private readonly now: () => Date;

  constructor(private readonly options: DuetWatcherOptions) {
    this.now = options.now ?? (() => new Date());
    const settings = options.settings();
    this.current = {
      enabled: settings.enabled,
      intervalMinutes: settings.intervalMinutes,
      lastRunAt: null,
      running: false,
      repos: [],
    };
  }

  snapshot(): DuetSnapshot {
    return this.current;
  }

  /** 첫 바퀴를 예약한다. 꺼져 있으면 설정이 켜질 때(reschedule)까지 기다린다. */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.schedule(this.options.initialDelayMs ?? DEFAULT_DUET_INITIAL_DELAY_MS);
  }

  /** 설정이 바뀌었다. 꺼지면 멈추고 목록을 비운다. 켜지거나 간격이 바뀌면 다시 예약한다. */
  reschedule(): void {
    if (!this.started || this.disposed) return;
    const settings = this.options.settings();
    const changed = settings.enabled !== this.current.enabled || settings.intervalMinutes !== this.current.intervalMinutes;
    if (!settings.enabled) {
      this.clearTimer();
      if (changed || this.current.repos.length > 0) {
        this.publish({ ...this.current, enabled: false, intervalMinutes: settings.intervalMinutes, repos: [] });
      }
      return;
    }
    if (!changed) return;
    this.publish({ ...this.current, enabled: true, intervalMinutes: settings.intervalMinutes });
    this.schedule(this.running ? settings.intervalMinutes * 60_000 : 0);
  }

  /** 지금 한 바퀴. 돌고 있으면 그 바퀴를 같이 기다린다. 꺼져 있으면 아무것도 하지 않는다. */
  runNow(): Promise<DuetSnapshot> {
    if (this.running) return this.running;
    if (this.disposed || !this.options.settings().enabled) return Promise.resolve(this.current);
    this.clearTimer();
    const run = (async () => {
      try {
        await this.runOnce();
      } catch (error) {
        this.options.log?.("duet watch run failed", error);
      } finally {
        this.running = null;
        this.publish({ ...this.current, running: false });
        const settings = this.options.settings();
        if (settings.enabled && !this.disposed) this.schedule(settings.intervalMinutes * 60_000);
      }
      return this.current;
    })();
    this.running = run;
    return run;
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private schedule(delayMs: number): void {
    this.clearTimer();
    if (this.disposed || !this.options.settings().enabled) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runNow();
    }, delayMs);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private publish(next: DuetSnapshot): void {
    this.current = next;
    this.options.onChange?.(next);
  }

  private async runOnce(): Promise<DuetSnapshot> {
    const platform = this.options.platform ?? process.platform;
    const inspect = this.options.inspect ?? inspectRepo;
    this.publish({ ...this.current, running: true });

    const [targets, state] = await Promise.all([this.options.targets(), this.options.store.read()]);
    const results: Array<{ key: string; label: string; result: NonNullable<InspectResult> }> = [];
    const seenKeys = new Set<string>();
    await runPool(targets, this.options.concurrency ?? DEFAULT_DUET_CONCURRENCY, async (target) => {
      let result: InspectResult;
      try {
        result = await inspect(target.path, {
          fetch: true,
          withLock: this.options.withLock,
          now: this.now,
          platform,
        });
      } catch (error) {
        this.options.log?.(`duet inspect failed: ${target.path}`, error);
        return;
      }
      if (!result) return;
      // 폴더 둘이 같은 레포의 다른 하위 폴더여도 한 번만 센다.
      const key = repoSyncKey(result.path, platform);
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      results.push({ key, label: target.label, result });
    });

    const events: DuetEvent[] = [];
    const repos: DuetRepoState[] = [];
    for (const { key, label, result } of results) {
      const memory = state.repos[key];
      const overlapKey = overlapKeyOf(result.overlap);
      if (memory) {
        const seen = new Set(memory.seen);
        const fresh = result.commits.filter((commit) => !seen.has(commit.sha));
        if (fresh.length > 0) events.push({ kind: "commits", repoPath: result.path, label, commits: fresh });
        if (overlapKey && overlapKey !== memory.overlapKey) {
          events.push({ kind: "overlap", repoPath: result.path, label, files: result.overlap });
        }
      } else if (overlapKey) {
        // 처음 보는 레포라도 지금 겹친 파일은 위험하므로 알린다. 커밋은 기준으로만 잡는다.
        events.push({ kind: "overlap", repoPath: result.path, label, files: result.overlap });
      }
      const seen = [...(memory?.seen ?? []), ...result.commits.map((commit) => commit.sha)];
      state.repos[key] = { seen: [...new Set(seen)].slice(-SEEN_LIMIT), overlapKey };
      if (result.commits.length > 0 || result.overlap.length > 0) repos.push({ ...result, label });
    }
    await this.options.store.write(state).catch((error) => this.options.log?.("duet state write failed", error));

    repos.sort(
      (left, right) =>
        Number(right.overlap.length > 0) - Number(left.overlap.length > 0) ||
        (right.commits[0]?.committedAt ?? "").localeCompare(left.commits[0]?.committedAt ?? "") ||
        left.label.localeCompare(right.label),
    );
    const settings = this.options.settings();
    const snapshot: DuetSnapshot = {
      enabled: settings.enabled,
      intervalMinutes: settings.intervalMinutes,
      lastRunAt: this.now().toISOString(),
      running: true,
      repos: settings.enabled ? repos : [],
    };
    this.publish(snapshot);
    if (events.length > 0 && settings.enabled) this.options.onEvents?.(events);
    return snapshot;
  }
}
