import fs from "node:fs/promises";
import path from "node:path";
import lockfile from "proper-lockfile";
import { repoSyncKey } from "./engine/paths";
import { lockTarget } from "./engine/runner";

/**
 * 레포 하나를 건드리는 일(Git 그래프의 가져오기·기본 브랜치 pull)을 레포 최신화(repo-sync 엔진)와 같은 레포별
 * 파일 잠금 안에서 돌린다. 잠금 파일 자리와 옵션은 엔진(`runner.ts`의 acquireRepoLock)과 같아야 한다(계약
 * docs/contracts/repo-sync.md §4) — 한쪽을 바꾸면 같이 고친다. 못 얻으면 일을 돌리지 않고 false를 돌려준다.
 */
export const REPO_LOCK_WAIT_MS = 5_000;

export function createRepoLock(
  stateDir: string,
  platform: NodeJS.Platform = process.platform,
  waitMs = REPO_LOCK_WAIT_MS,
): (repoPath: string, run: () => Promise<void>) => Promise<boolean> {
  return async (repoPath, run) => {
    const target = lockTarget(stateDir, repoSyncKey(repoPath, platform));
    let release: () => Promise<void>;
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      release = await lockfile.lock(target, {
        realpath: false,
        lockfilePath: `${target}.lock`,
        stale: 10_000,
        update: 5_000,
        retries: { retries: Math.max(1, Math.ceil(waitMs / 200)), factor: 1, minTimeout: 200, maxTimeout: 200 },
        onCompromised: () => undefined,
      });
    } catch {
      return false;
    }
    try {
      await run();
      return true;
    } finally {
      await release().catch(() => undefined);
    }
  };
}
