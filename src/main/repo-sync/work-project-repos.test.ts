// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { ProjectRegistryV1, SharedProject } from "../../shared/project-types";
import type { WorkProject } from "../../shared/work-project-types";
import { resolveWorkProjectRepoPaths } from "./work-project-repos";

function workProject(members: WorkProject["members"]): WorkProject {
  return {
    id: "wp-1",
    name: "VSP",
    category: "",
    status: null,
    memo: "",
    localFolders: [],
    members,
    order: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
}

function registry(projects: Record<string, string>): ProjectRegistryV1 {
  return {
    schemaVersion: 1,
    updatedAt: "2026-10-01T00:00:00.000Z",
    projects: Object.fromEntries(
      Object.entries(projects).map(([id, rootPath]) => [id, { id, rootPath } as unknown as SharedProject]),
    ),
  } as ProjectRegistryV1;
}

describe("resolveWorkProjectRepoPaths", () => {
  it("레포 멤버만 넣고, 같은 레포는 한 번만 넣는다", () => {
    const paths = resolveWorkProjectRepoPaths(
      workProject([
        { projectId: "p1", role: "repo" },
        { projectId: "p2", role: "docs" },
        { projectId: "p3", role: "repo" },
      ]),
      registry({ p1: "d:\\DEV\\VSP_FastAPI\\", p2: "G:\\My Drive\\VSP", p3: "D:\\dev\\vsp_fastapi" }),
      "win32",
    );
    expect(paths).toEqual(["d:\\DEV\\VSP_FastAPI\\"]);
  });

  it("레지스트리에서 사라진 멤버는 조용히 건너뛴다", () => {
    expect(resolveWorkProjectRepoPaths(workProject([{ projectId: "gone", role: "repo" }]), registry({}), "win32")).toEqual([]);
  });
});
