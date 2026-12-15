import { readGitGraphFingerprint } from "./git-graph-read";

const MIN_INTERVAL_MS = 3_000;
/** 큰 저장소에서 `git status`가 오래 걸리면 그만큼 뜸하게 본다. 한 번 보는 시간의 열 배는 쉰다. */
const REST_FACTOR = 10;

export interface GitGraphWatcherOptions {
  root(): string;
  visible(): boolean;
  onChange(): void;
  read?(root: string): Promise<string>;
}

/**
 * 창이 떠 있는 동안 저장소가 밖에서 바뀌는지 본다. `.git` 폴더를 감시하는 방법은 쓰지 않는다 — 워크트리와
 * packed-refs까지 따라가야 하고, 작업 폴더의 수정은 어차피 잡지 못한다.
 */
export class GitGraphWatcher {
  private seen: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private checking = false;
  private disposed = false;

  constructor(private readonly options: GitGraphWatcherOptions) {
    this.schedule(MIN_INTERVAL_MS);
  }

  /** 화면이 방금 읽은 상태. 이것과 달라지면 알린다. */
  saw(fingerprint: string): void {
    this.seen = fingerprint;
  }

  forget(): void {
    this.seen = null;
  }

  checkNow(): void {
    this.schedule(0);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(delay: number): void {
    if (this.disposed || this.checking) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.check(), delay);
  }

  private async check(): Promise<void> {
    const started = Date.now();
    this.checking = true;
    // 화면이 아직 한 번도 못 읽었으면 견줄 것이 없다. 읽기가 끝나면 그때부터 본다.
    if (this.seen !== null && this.options.visible()) {
      const root = this.options.root();
      const before = this.seen;
      const now = await (this.options.read ?? readGitGraphFingerprint)(root).catch(() => null);
      // 읽는 사이 화면이 새로 읽었거나 다른 워크트리로 옮겼으면 이 값은 이미 낡았다.
      if (!this.disposed && now !== null && now !== before && this.seen === before && this.options.root() === root) {
        this.seen = now;
        this.options.onChange();
      }
    }
    this.checking = false;
    this.schedule(Math.max(MIN_INTERVAL_MS, (Date.now() - started) * REST_FACTOR));
  }
}
