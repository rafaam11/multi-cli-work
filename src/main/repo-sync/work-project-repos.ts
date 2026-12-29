import type { ProjectRegistryV1 } from "../../shared/project-types";
import type { WorkProject } from "../../shared/work-project-types";
import { repoSyncKey } from "./engine/paths";

/**
 * 업무 프로젝트 하나를 최신화할 레포 경로 목록으로 푼다. 엔진은 업무 프로젝트를 모르고
 * 이 목록만 받는다(계약 docs/contracts/repo-sync.md §1-1). `role: "repo"` 멤버 폴더가 대상이다.
 *
 * 레포인지·있는지는 여기서 거르지 않는다 — 엔진이 `missing`/`not-a-repo`로 보고하는 편이 사용자에게
 * 이유를 보여 준다.
 */
export function resolveWorkProjectRepoPaths(
  workProject: WorkProject,
  registry: ProjectRegistryV1,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const candidates: string[] = [];
  for (const member of workProject.members) {
    if (member.role !== "repo") continue;
    const project = registry.projects[member.projectId];
    if (project) candidates.push(project.rootPath);
  }

  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = repoSyncKey(candidate, platform);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
