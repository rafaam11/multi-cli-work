import fs from "node:fs/promises";
import path from "node:path";

/**
 * 하네스가 PC 사이에 나누는 파일(PC 목록, qmd 설정)이 사는 Drive 폴더: `<Drive>\_config\multi-cli-work`.
 *
 * 찾는 순서:
 *  1. 환경 변수 `MULTI_CLI_WORK_HANDOFF_DIR` — 시험과 개발 실행이 실제 Drive를 건드리지 않게 한다. 이름의
 *     HANDOFF는 이 폴더를 처음 쓴 기능(지금은 없는 PC 간 인계)의 흔적이고, 바깥 스크립트가 쓰고 있어 그대로 둔다.
 *  2. 패키지된 앱이고 사용자 데이터가 격리되지 않았을 때만, 이 PC의 문서 루트 아래.
 */
export interface ResolveDriveBaseInput {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
  driveRoot: string | null;
  isDirectory(path: string): Promise<boolean>;
}

function envValue(env: NodeJS.ProcessEnv, key: string): string {
  return (env[key] ?? "").trim();
}

/** 재정의가 없고, 패키지된 앱이며, 격리 실행이 아니라서 실제 Drive를 볼 차례인지. */
function reachesDriveStep(env: NodeJS.ProcessEnv, isPackaged: boolean): boolean {
  return envValue(env, "MULTI_CLI_WORK_HANDOFF_DIR").length === 0 && !env.MULTI_CLI_WORK_USER_DATA && isPackaged;
}

export async function resolveDriveBase(input: ResolveDriveBaseInput): Promise<string | null> {
  const override = envValue(input.env, "MULTI_CLI_WORK_HANDOFF_DIR");
  if (override.length > 0) return override;
  if (!reachesDriveStep(input.env, input.isPackaged)) return null;
  if (input.driveRoot === null || !(await input.isDirectory(input.driveRoot))) return null;
  return path.join(input.driveRoot, "_config", "multi-cli-work");
}

async function defaultIsDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/** Drive가 앱보다 늦게 붙는 PC가 있어, 못 찾은 동안에는 이 간격으로 다시 찾는다. */
export const DRIVE_BASE_RETRY_MS = 60_000;

export interface DriveBaseOptions {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
  /** 지금 이 PC의 문서 루트. 없으면 null. */
  driveRoot(): string | null;
  /** 문서 루트를 다시 찾아 달라는 요청. 루트를 못 찾은 채로 다시 시도할 때 부른다. */
  redetect?(): void;
  isDirectory?(path: string): Promise<boolean>;
  now?(): number;
  log?(message: string, error?: unknown): void;
}

/**
 * 지금 쓰는 Drive 폴더를 들고 있다가 동기로 내준다. 루트 설정이 바뀌면 `refresh()`를 부르고, 아직 못 찾았으면
 * `current()`가 불릴 때 가끔 스스로 다시 찾는다.
 */
export class DriveBase {
  private base: string | null = null;
  private lastTry = Number.NEGATIVE_INFINITY;
  private pending: Promise<void> | null = null;

  constructor(private readonly options: DriveBaseOptions) {}

  current(): string | null {
    if (this.base === null && this.canRetry()) void this.refresh({ redetect: true });
    return this.base;
  }

  /** 다시 찾는다. 겹쳐 불리면 돌고 있는 것을 기다린다. */
  refresh(how: { redetect?: boolean } = {}): Promise<void> {
    if (this.pending) return this.pending;
    this.lastTry = this.now();
    this.pending = this.resolve(how.redetect === true).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private canRetry(): boolean {
    if (this.pending || this.now() - this.lastTry < DRIVE_BASE_RETRY_MS) return false;
    return reachesDriveStep(this.options.env, this.options.isPackaged);
  }

  private async resolve(redetect: boolean): Promise<void> {
    try {
      if (redetect && this.options.driveRoot() === null) this.options.redetect?.();
      this.base = await resolveDriveBase({
        env: this.options.env,
        isPackaged: this.options.isPackaged,
        driveRoot: this.options.driveRoot(),
        isDirectory: this.options.isDirectory ?? defaultIsDirectory,
      });
    } catch (error) {
      this.options.log?.("resolving the Drive base failed", error);
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}
