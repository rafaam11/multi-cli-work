// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { ProjectRegistryV1, SharedProject } from "../../shared/project-types";
import type { WorkProject } from "../../shared/work-project-types";
import { listDuetTargets } from "./duet-targets";

function registry(projects: Array<Partial<SharedProject> & { id: string; rootPath: string }>): ProjectRegistryV1 {
  return {
    schemaVersion: 1,
    updatedAt: "2026-12-12T00:00:00.000Z",
    projects: Object.fromEntries(
      projects.map((project) => [project.id, { displayName: null, hidden: false, ...project } as SharedProject]),
    ),
  };
}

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
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
  };
}

describe("listDuetTargets", () => {
  it("joins work project repos and visible folders, deduped, with display names", async () => {
    const reg = registry([
      { id: "a", rootPath: "/dev/app", displayName: "앱" },
      { id: "b", rootPath: "/dev/site/" },
      { id: "c", rootPath: "/dev/hidden", hidden: true },
      { id: "d", rootPath: "/dev/gone" },
    ]);
    const targets = await listDuetTargets({
      workProjects: async () => [workProject([{ projectId: "a", role: "repo" } as WorkProject["members"][number]])],
      registry: async () => reg,
      snapshot: async () => null,
      cloudRoots: async () => [],
      excludePaths: async () => [],
      exists: (candidate) => !candidate.includes("gone"),
      platform: "linux",
    });
    expect(targets).toEqual([
      { path: "/dev/app", label: "앱" },
      { path: "/dev/site/", label: "site" },
    ]);
  });

  it("skips cloud-synced and user-excluded folders", async () => {
    const reg = registry([
      { id: "a", rootPath: "C:\\Users\\me\\OneDrive\\repo" },
      { id: "b", rootPath: "G:\\내 드라이브\\repo" },
      { id: "c", rootPath: "D:\\dev\\skip" },
      { id: "d", rootPath: "D:\\dev\\keep" },
    ]);
    const targets = await listDuetTargets({
      workProjects: async () => [],
      registry: async () => reg,
      snapshot: async () => null,
      cloudRoots: async () => ["C:\\Users\\me\\OneDrive"],
      excludePaths: async () => ["D:\\dev\\skip"],
      exists: () => true,
      platform: "win32",
    });
    expect(targets.map((target) => target.label)).toEqual(["keep"]);
  });

  it("treats failing cloud or exclude lookups as none", async () => {
    const targets = await listDuetTargets({
      workProjects: async () => [],
      registry: async () => registry([{ id: "a", rootPath: "/dev/app" }]),
      snapshot: async () => {
        throw new Error("no index");
      },
      cloudRoots: async () => {
        throw new Error("no powershell");
      },
      excludePaths: async () => {
        throw new Error("broken");
      },
      exists: () => true,
      platform: "linux",
    });
    expect(targets).toEqual([{ path: "/dev/app", label: "app" }]);
  });
});
