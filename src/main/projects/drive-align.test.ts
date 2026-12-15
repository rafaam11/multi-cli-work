// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DriveAlignChoices, DriveAlignRequest } from "../../shared/drive-types";
import type { SharedProject } from "../../shared/project-types";
import type { ProjectCategorySetting } from "../../shared/settings-types";
import type { WorkProject } from "../../shared/work-project-types";
import { planDriveAlign, resolveDriveAlign } from "./drive-align";

const CATEGORIES: ProjectCategorySetting[] = [
  { name: "연구개발", color: 1, code: "R" },
  { name: "개인", color: 2, code: "S" },
  { name: "우리", color: 3, code: "U" },
  { name: "기타", color: 4, code: "Z" },
];

let base: string;
let drive: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), "mcw-align-"));
  drive = path.join(base, "내 드라이브");
  for (const folder of [
    "_archive",
    "A_서재",
    "P_커리어/이력서",
    "P_기타",
    "U_집/U_결혼식",
    "D_수행프로젝트/D_도구",
    "D_기타",
  ]) {
    await mkdir(path.join(drive, ...folder.split("/")), { recursive: true });
  }
  const rows = ["| `A_` | AI 공용 — 서재 | x |", "| `P_` | 개인 비공개 — 나만 | x |", "| `U_` | 가족 공유 | x |", "| `D_` | 회사 — 과제 | x |"];
  await writeFile(path.join(drive, "README.md"), rows.join("\n"), "utf8");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function workProject(id: string, name: string, category: string, members: string[] = []): WorkProject {
  return {
    id,
    name,
    category,
    status: null,
    memo: "",
    localFolders: [],
    members: members.map((projectId) => ({ projectId, role: "docs" })),
    order: null,
    createdAt: "2026-12-15T00:00:00.000Z",
    updatedAt: "2026-12-15T00:00:00.000Z",
  };
}

function folder(id: string, rootPath: string, displayName: string | null = null): SharedProject {
  return {
    id,
    rootPath,
    displayName,
    sources: ["manual"],
    providerRefs: { claude: [], codex: [] },
    status: null,
    memo: "",
    tracks: [],
    hidden: false,
    order: null,
    createdAt: "2026-12-15T00:00:00.000Z",
    updatedAt: "2026-12-15T00:00:00.000Z",
  };
}

async function plan(workProjects: WorkProject[], projects: SharedProject[] = [], choices: DriveAlignChoices = {}) {
  return planDriveAlign({
    root: drive,
    categories: CATEGORIES,
    workProjects,
    projects: Object.fromEntries(projects.map((project) => [project.id, project])),
    choices,
  });
}

describe("planDriveAlign", () => {
  it("접두어만 바뀐 폴더를 새 이름으로 제안하고, 구분 이름은 README와 기존 구분에서 가져온다", async () => {
    const result = await plan([workProject("tool", "R_도구", "연구개발"), workProject("home", "U_집", "우리")]);

    expect(result.available).toBe(true);
    expect(result.categories).toEqual([
      { code: "A", name: "AI 공용" },
      { code: "P", name: "개인" },
      { code: "U", name: "우리" },
      { code: "D", name: "회사" },
    ]);
    expect(result.projects.map((project) => [project.workProjectId, project.folder, project.aligned])).toEqual([
      ["tool", { name: "D_도구", code: "D", parent: "D_수행프로젝트" }, false],
      ["home", { name: "U_집", code: "U" }, true],
    ]);
    expect(result.folders.map((entry) => entry.name)).toEqual([
      "A_서재",
      "D_기타",
      "D_도구",
      "D_수행프로젝트",
      "P_기타",
      "P_커리어",
      "U_결혼식",
      "U_집",
    ]);
  });

  it("드라이브에서 못 찾은 업무 프로젝트는 폴더를 비워 두고, 직접 고르면 그 폴더로 다시 계산한다", async () => {
    const etc = workProject("etc", "Z_기타_회사", "기타", ["docs"]);
    const projects = [folder("docs", path.join(drive, "Z_기타_회사", "양식"), "Z_기타_회사")];
    await mkdir(path.join(drive, "D_기타", "양식"));

    expect((await plan([etc], projects)).projects[0]).toMatchObject({
      folder: null,
      aligned: false,
      relinks: [],
      missing: [path.join(drive, "Z_기타_회사", "양식")],
    });
    expect((await plan([etc], projects, { etc: "D_기타" })).projects[0]).toMatchObject({
      folder: { name: "D_기타", code: "D" },
      relinks: [{ projectId: "docs", from: path.join(drive, "Z_기타_회사", "양식"), to: path.join(drive, "D_기타", "양식") }],
      displayNames: [{ projectId: "docs", from: "Z_기타_회사", to: "D_기타" }],
      missing: [],
    });
  });

  it("제안을 지우면 폴더 없이 둔다", async () => {
    const result = await plan([workProject("tool", "R_도구", "연구개발")], [], { tool: null });
    expect(result.projects[0]?.folder).toBeNull();
  });

  it("여러 업무 프로젝트가 같은 폴더를 가리키면 이름이 같은 쪽만 잇고 나머지는 고르게 한다", async () => {
    const both = await plan([workProject("a", "R_도구", "연구개발"), workProject("b", "S_도구", "개인")]);
    expect(both.projects.map((project) => project.folder)).toEqual([null, null]);

    const named = await plan([workProject("a", "R_도구", "연구개발"), workProject("b", "D_도구", "회사")]);
    expect(named.projects.map((project) => project.folder?.name ?? null)).toEqual([null, "D_도구"]);
  });

  it("사라진 드라이브 경로는 옮겨 간 자리로 잇고, 살아 있는 경로와 드라이브 밖 경로는 두며, 하위 폴더도 따라간다", async () => {
    const result = await plan(
      [
        workProject("career", "S_커리어", "개인", ["cv", "repo"]),
        workProject("wedding", "U_결혼식", "우리", ["wedding-docs"]),
        workProject("tool", "R_도구", "연구개발", ["tool-docs"]),
      ],
      [
        folder("cv", path.join(drive, "S_커리어", "이력서"), "이력서"),
        folder("repo", path.join(base, "S_커리어"), "S_커리어"),
        folder("wedding-docs", path.join(drive, "U_결혼식"), "U_결혼식"),
        folder("tool-docs", path.join(drive, "D_수행프로젝트", "D_도구"), "R_도구"),
      ],
    );
    const [career, wedding, tool] = result.projects;

    expect(career).toMatchObject({
      relinks: [{ projectId: "cv", from: path.join(drive, "S_커리어", "이력서"), to: path.join(drive, "P_커리어", "이력서") }],
      displayNames: [],
    });
    expect(wedding).toMatchObject({
      name: "U_결혼식",
      folder: { name: "U_결혼식", parent: "U_집" },
      aligned: false,
      relinks: [{ projectId: "wedding-docs", to: path.join(drive, "U_집", "U_결혼식") }],
    });
    expect(tool).toMatchObject({
      relinks: [],
      displayNames: [{ projectId: "tool-docs", from: "R_도구", to: "D_도구" }],
    });
  });

  it("사용자가 따로 지은 표시 이름은 바꾸지 않는다", async () => {
    const result = await plan(
      [workProject("tool", "R_도구", "연구개발", ["docs"])],
      [folder("docs", path.join(drive, "D_수행프로젝트", "D_도구"), "도구 문서")],
    );
    expect(result.projects[0]?.displayNames).toEqual([]);
  });

  it("새 자리가 이미 다른 폴더로 등록돼 있으면 다시 잇지 않고 못 찾은 경로로 알린다", async () => {
    const gone = path.join(drive, "S_커리어");
    const result = await plan(
      [workProject("career", "S_커리어", "개인", ["old"])],
      [folder("old", gone), folder("new", path.join(drive, "P_커리어"))],
    );
    expect(result.projects[0]).toMatchObject({ relinks: [], missing: [gone] });
  });

  it("채널 안의 다른 프로젝트 폴더를 이 업무 프로젝트 폴더로 잘못 잇지 않는다", async () => {
    const gone = path.join(drive, "S_모르는자료");
    const result = await plan([workProject("career", "S_커리어", "개인", ["other"])], [folder("other", gone)]);
    expect(result.projects[0]).toMatchObject({ relinks: [], missing: [gone] });
  });

  it("드라이브 루트가 없으면 아무것도 제안하지 않는다", async () => {
    await expect(
      planDriveAlign({ root: null, categories: CATEGORIES, workProjects: [], projects: {}, choices: {} }),
    ).resolves.toEqual({ root: null, available: false, projects: [], folders: [], categories: [] });
  });
});

describe("resolveDriveAlign", () => {
  const settings = { categories: CATEGORIES, defaultCategory: "기타" };
  const request = (overrides: Partial<DriveAlignRequest>): DriveAlignRequest => ({
    projects: [],
    categories: [
      { code: "A", name: "AI 공용" },
      { code: "P", name: "개인" },
      { code: "U", name: "가족" },
      { code: "D", name: "회사" },
    ],
    removeUnusedCategories: true,
    ...overrides,
  });

  it("고른 업무 프로젝트의 이름·구분·경로·표시 이름과, 이름이 바뀐 구분을 쓰는 나머지의 구분을 낸다", async () => {
    const result = resolveDriveAlign(
      await plan(
        [
          workProject("tool", "R_도구", "연구개발"),
          workProject("career", "S_커리어", "개인", ["cv"]),
          workProject("home", "U_집", "우리"),
        ],
        [folder("cv", path.join(drive, "S_커리어"), "S_커리어")],
      ),
      request({
        projects: [
          { workProjectId: "tool", folder: "D_도구" },
          { workProjectId: "career", folder: "P_커리어" },
        ],
      }),
      settings,
    );

    expect(result.workProjects).toEqual([
      { id: "tool", update: { name: "D_도구", category: "회사" } },
      { id: "career", update: { name: "P_커리어" } },
      { id: "home", update: { category: "가족" } },
    ]);
    expect(result.relinks).toEqual([
      { projectId: "cv", from: path.join(drive, "S_커리어"), to: path.join(drive, "P_커리어") },
    ]);
    expect(result.displayNames).toEqual([{ projectId: "cv", from: "S_커리어", to: "P_커리어" }]);
    expect(result.settings.categories.map((category) => category.name)).toEqual(["AI 공용", "개인", "가족", "회사", "기타"]);
    expect(result.settings.defaultCategory).toBe("기타");
  });

  it("고르지 않은 업무 프로젝트의 이름과 경로는 바꾸지 않는다", async () => {
    const result = resolveDriveAlign(
      await plan([workProject("tool", "R_도구", "연구개발")]),
      request({ projects: [] }),
      settings,
    );
    expect(result).toMatchObject({ workProjects: [], relinks: [], displayNames: [] });
  });

  it("드라이브를 열 수 없으면 구분 설정도 바꾸지 않는다", async () => {
    const offline = await planDriveAlign({
      root: path.join(base, "없는 드라이브"),
      categories: CATEGORIES,
      workProjects: [],
      projects: {},
      choices: {},
    });
    expect(() => resolveDriveAlign(offline, request({}), settings)).toThrow(/문서 루트 폴더를 열 수 없습니다/);
  });

  it("겹치는 이름, 구분 이름이 없는 코드, 없는 폴더와 업무 프로젝트는 거부한다", async () => {
    const rows = [workProject("a", "R_도구", "연구개발"), workProject("b", "S_도구", "개인")];
    const both = await plan(rows, [], { a: "D_도구", b: "D_도구" });
    const pick = (...ids: string[]) => ids.map((workProjectId) => ({ workProjectId, folder: "D_도구" }));

    expect(() => resolveDriveAlign(both, request({ projects: pick("a", "b") }), settings)).toThrow(/이름이 겹칩니다: D_도구/);
    expect(() =>
      resolveDriveAlign(both, request({ projects: pick("a"), categories: [{ code: "D", name: "" }] }), settings),
    ).toThrow(/D_ 폴더의 구분 이름/);
    expect(() => resolveDriveAlign(both, request({ projects: pick("없음") }), settings)).toThrow(/업무 프로젝트/);
    const missing = await plan(rows, [], { a: "D_없음" });
    expect(() =>
      resolveDriveAlign(missing, request({ projects: [{ workProjectId: "a", folder: "D_없음" }] }), settings),
    ).toThrow(/폴더를 찾을 수 없습니다: D_없음/);
  });
});
