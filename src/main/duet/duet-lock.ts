import fs from "node:fs/promises";
import path from "node:path";
import lockfile from "proper-lockfile";
import { repoSyncKey } from "../repo-sync/engine/paths";
import { lockTarget } from "../repo-sync/engine/runner";

/**
 * Duet 감시기의 fetch를 레포 최신화(repo-sync 엔진·hm-cli)와 같은 레포별 파일 잠금 안에서 돌린다. 잠금 파일 자리와
 * 옵션은 엔진(`runner.ts`의 acquireRepoLock)과 같다 — 엔진 파일은 harness-manager와 같이 고치는 계약이라 여기서
 * 따로 연다. 감시는 급하지 않으므로 오래 기다리지 않고, 못 얻으면 이번 바퀴의 fetch만 건너뛴다.
 */
export const DUET_LOCK_WAIT_MS = 5_000;

export function createDuetLock(
  stateDir: string,
  platform: NodeJS.Platform = process.platform,
  waitMs = DUET_LOCK_WAIT_MS,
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
