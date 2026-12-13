import fs from "node:fs";
import path from "node:path";
import type { ProjectRegistryV1 } from "../../shared/project-types";
import type { WorkProject } from "../../shared/work-project-types";
import type { WorkspaceSnapshot } from "../../shared/workspace-types";
import { isCloudSynced } from "../repo-sync/engine/cloud";
import { repoSyncKey } from "../repo-sync/engine/paths";
import { resolveWorkProjectRepoPaths } from "../repo-sync/work-project-repos";
import type { DuetTarget } from "./duet-watcher";

/**
 * Duet 감시 대상: 업무 프로젝트 레포(레포 최신화와 같은 해석)와 사이드바에 등록한 폴더. 레포인지·원격이
 * 있는지는 감시기가 본다(아니면 조용히 빠진다). 클라우드 동기화 폴더는 레포 최신화와 같은 규칙으로 뺀다 —
 * 그 안의 `.git`에 fetch를 돌리면 반쯤 쓰인 객체가 다른 PC로 퍼질 수 있다.
 */
export interface DuetTargetSource {
  workProjects(): Promise<WorkProject[]>;
  registry(): Promise<ProjectRegistryV1>;
  snapshot(): Promise<WorkspaceSnapshot | null>;
  cloudRoots(): Promise<string[]>;
  /** repo-sync settings.json의 excludePaths — 사용자가 최신화에서 뺀 경로는 감시에서도 뺀다. */
  excludePaths(): Promise<string[]>;
  exists?: (candidate: string) => boolean;
  platform?: NodeJS.Platform;
}

export async function listDuetTargets(source: DuetTargetSource): Promise<DuetTarget[]> {
  const platform = source.platform ?? process.platform;
  const exists = source.exists ?? fs.existsSync;
  const [workProjects, registry, snapshot, cloudRoots, excludePaths] = await Promise.all([
    source.workProjects(),
    source.registry(),
    source.snapshot().catch(() => null),
    source.cloudRoots().catch(() => []),
    source.excludePaths().catch(() => []),
  ]);
  const basename = platform === "win32" ? path.win32.basename : path.posix.basename;
  const names = new Map<string, string>();
  for (const project of Object.values(registry.projects)) {
    names.set(repoSyncKey(project.rootPath, platform), project.displayName?.trim() || basename(project.rootPath));
  }

  const candidates: string[] = [];
  for (const workProject of workProjects) {
    candidates.push(...resolveWorkProjectRepoPaths(workProject, registry, snapshot, platform, exists));
  }
  for (const project of Object.values(registry.projects)) {
    if (!project.hidden) candidates.push(project.rootPath);
  }

  const seen = new Set<string>();
  const targets: DuetTarget[] = [];
  for (const candidate of candidates) {
    const key = repoSyncKey(candidate, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    if (isCloudSynced(candidate, cloudRoots, excludePaths, platform)) continue;
    if (!exists(candidate)) continue;
    targets.push({ path: candidate, label: names.get(key) ?? basename(candidate) });
  }
  return targets;
}
