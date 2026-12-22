import os from "node:os";
import path from "node:path";
import type { WorkProjectRepoSync } from "../../shared/repo-sync-types";
import { lastRepoSyncReport, startRepoSync, type RepoSyncOptions, type RepoSyncRun } from "./engine/runner";
import { repoSyncKey } from "./engine/paths";

/**
 * `~/.harness-manager` — repo-sync 상태 폴더의 부모. `HM_HOME`을 주면 그 아래를 쓴다(시험 격리, 계약 §6).
 * 폴더 이름은 harness-manager 시절의 기록을 이어 쓰려고 그대로 둔다. 옛 HM 앱이 남은 PC에서도 쿨다운과 중복 제거가 이어진다.
 */
export function harnessManagerRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.HM_HOME ? path.resolve(env.HM_HOME) : os.homedir(), ".harness-manager");
}

export interface RepoSyncServiceOptions {
  /** 업무 프로젝트 → 레포 경로와 표시 이름. 프로젝트가 없으면 null. */
  resolve(workProjectId: string): Promise<{ label: string; paths: string[] } | null>;
  root?: string;
  start?: (options: RepoSyncOptions) => RepoSyncRun;
  platform?: NodeJS.Platform;
}

export interface SyncRequest {
  /** 수동 버튼. 쿨다운을 무시한다. */
  force: boolean;
  /** 세션 시작: 이 시간이 지나면 그때까지의 보고서를 돌려주고, 남은 레포는 뒤에서 마저 돈다. */
  waitMs?: number;
}

export interface RepoSyncService {
  sync(workProjectId: string, request: SyncRequest): Promise<WorkProjectRepoSync | null>;
  /**
   * 경로 단위 최신화(PC 간 이어받기의 열 위치). `sync`와 같은 키로 겹친 호출을 묶고 force 규칙도 같다.
   * 경로가 없으면 null.
   */
  syncPaths(label: string, paths: string[], request: SyncRequest): Promise<WorkProjectRepoSync | null>;
  /** 네트워크 없이 state.json의 마지막 기록. */
  last(workProjectId: string): Promise<WorkProjectRepoSync | null>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.());
}

export function createRepoSyncService(options: RepoSyncServiceOptions): RepoSyncService {
  const root = options.root ?? harnessManagerRoot();
  const stateDir = path.join(root, "repo-sync");
  const start = options.start ?? startRepoSync;
  const platform = options.platform ?? process.platform;
  /**
   * 같은 업무 프로젝트의 겹친 호출을 하나로 묶는다 — 세션을 여러 개 한꺼번에 띄워도 엔진은 한 번만
   * 돈다. 레포 단위 중복 제거는 그 아래에서 엔진(프로세스 안 inFlight + 레포별 파일 잠금)이 다시 한다.
   */
  const inFlight = new Map<string, { force: boolean; promise: Promise<WorkProjectRepoSync | null> }>();

  const run = async (label: string, paths: string[], request: SyncRequest): Promise<WorkProjectRepoSync | null> => {
    const running = start({ paths, label, force: request.force, stateDir, platform });
    if (request.waitMs === undefined) return { report: await running.done };
    await Promise.race([running.done, sleep(request.waitMs)]);
    return { report: running.snapshot() };
  };

  const syncPaths = (label: string, paths: string[], request: SyncRequest): Promise<WorkProjectRepoSync | null> => {
    if (paths.length === 0) return Promise.resolve(null);
    const key = paths.map((candidate) => repoSyncKey(candidate, platform)).join("|");
    const running = inFlight.get(key);
    // 진행 중인 실행이 쿨다운을 지킨 것이라면 버튼(force)은 그 뒤에 다시 돈다. 반대는 그대로 같이 기다린다.
    if (running && (running.force || !request.force)) return running.promise;
    const promise = (running ? running.promise.catch(() => null) : Promise.resolve(null))
      .then(() => run(label, paths, request))
      .catch(() => null)
      .finally(() => {
        if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
      });
    inFlight.set(key, { force: request.force, promise });
    return promise;
  };

  return {
    async sync(workProjectId, request) {
      const target = await options.resolve(workProjectId);
      if (!target || target.paths.length === 0) return null;
      return syncPaths(target.label, target.paths, request);
    },
    syncPaths,
    async last(workProjectId) {
      const target = await options.resolve(workProjectId);
      if (!target || target.paths.length === 0) return null;
      const report = await lastRepoSyncReport(target.paths, stateDir, platform);
      return { report: { ...report, label: target.label } };
    },
  };
}
