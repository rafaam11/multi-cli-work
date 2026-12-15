import { describe, expect, it } from "vitest";
import { alignCategories, driveAlignConflicts, parseDriveConvention, suggestCategoryNames } from "./drive-align";
import type { DriveAlignProject } from "./drive-types";
import type { ProjectCategorySetting } from "./settings-types";

const OLD_CATEGORIES: ProjectCategorySetting[] = [
  { name: "정부과제", color: 1, code: "G", templateId: "project" },
  { name: "연구개발", color: 2, code: "R" },
  { name: "개인", color: 3, code: "S" },
  { name: "우리", color: 4, code: "U" },
  { name: "기타", color: 5, code: "Z" },
];

const README = [
  "| 무엇 | 어디 |",
  "| 회사 | `D_수행프로젝트\\D_<과제>` |",
  "| 접두어 | 뜻 | 예 |",
  "|---|---|---|",
  "| `A_` | AI 공용 — 에이전트 서재 | A_서재 |",
  "| `P_` | 개인 비공개 — 나만 보는 자료 | P_커리어 |",
  "| `S_` | 병원 공유 | S_자료실 |",
  "| `U_` | 가족 공유 — 함께 쓰는 자료 | U_집 |",
  "| `D_` | 회사 — 과제 | D_기타 |",
  "| `U_*` | `F:\\U_*` |",
  "| `A_` | 두 번째 표 | 무시 |",
].join("\r\n");

const CONVENTION = [
  { code: "A", name: "AI 공용" },
  { code: "P", name: "개인 비공개" },
  { code: "S", name: "병원 공유" },
  { code: "U", name: "가족 공유" },
  { code: "D", name: "회사" },
];

describe("parseDriveConvention", () => {
  it("README의 접두어 표에서 코드와 이름을 적힌 순서로 읽는다", () => {
    expect(parseDriveConvention(README)).toEqual(CONVENTION);
  });

  it("접두어 표가 없으면 비어 있다", () => {
    expect(parseDriveConvention("# 규약\n본문")).toEqual([]);
  });
});

describe("suggestCategoryNames", () => {
  it("같은 뜻의 기존 구분은 새 코드로 옮기고, 남은 기존 구분은 이름을 지키며, 나머지는 README 이름을 쓴다", () => {
    expect(suggestCategoryNames(OLD_CATEGORIES, ["D", "S", "U", "A", "P"], CONVENTION)).toEqual([
      { code: "A", name: "AI 공용" },
      { code: "P", name: "개인" },
      { code: "S", name: "병원 공유" },
      { code: "U", name: "우리" },
      { code: "D", name: "회사" },
    ]);
  });

  it("README에 없는 코드는 알파벳순으로 뒤에 두고, 이름을 지어내지 않는다", () => {
    expect(suggestCategoryNames(OLD_CATEGORIES, ["X", "G", "U"], [{ code: "U", name: "가족" }])).toEqual([
      { code: "U", name: "우리" },
      { code: "G", name: "정부과제" },
      { code: "X", name: "" },
    ]);
  });

  it("한 번 맞춘 뒤에는 사용자가 정한 이름을 그대로 둔다", () => {
    const aligned: ProjectCategorySetting[] = [
      { name: "나", color: 1, code: "P" },
      { name: "개인", color: 2 },
    ];
    expect(suggestCategoryNames(aligned, ["P"], CONVENTION)).toEqual([{ code: "P", name: "나" }]);
  });
});

describe("alignCategories", () => {
  const names = [
    { code: "P", name: "개인" },
    { code: "S", name: "병원" },
    { code: "U", name: "가족" },
    { code: "D", name: "회사" },
  ];
  const workProjects = [
    { id: "grant", category: "정부과제" },
    { id: "career", category: "개인" },
    { id: "home", category: "우리" },
    { id: "lab", category: "연구개발" },
  ];

  it("새 코드 순서로 구분을 다시 세우고, 이름이 바뀐 구분의 업무 프로젝트도 따라 옮긴다", () => {
    const result = alignCategories({
      categories: OLD_CATEGORIES,
      defaultCategory: "기타",
      names,
      workProjects,
      codes: { grant: "D", career: "P" },
      removeUnused: true,
    });
    expect(result.categories).toEqual([
      { name: "개인", color: 3, code: "P" },
      { name: "병원", color: 1, code: "S" },
      { name: "가족", color: 4, code: "U" },
      { name: "회사", color: 6, code: "D" },
      { name: "연구개발", color: 2, code: "R" },
      { name: "기타", color: 5, code: "Z" },
    ]);
    expect(result.categoryOf).toEqual({ grant: "회사", career: "개인", home: "가족", lab: "연구개발" });
    expect(result.unused).toEqual(["정부과제"]);
    expect(result.defaultCategory).toBe("기타");
  });

  it("정리하지 않으면 쓰지 않게 된 구분도 남기고, 그 색은 새 구분에 쓰지 않는다", () => {
    const result = alignCategories({
      categories: OLD_CATEGORIES,
      defaultCategory: "기타",
      names,
      workProjects,
      codes: { grant: "D" },
      removeUnused: false,
    });
    expect(result.unused).toEqual(["정부과제"]);
    expect(result.categories.map((category) => [category.name, category.color])).toEqual([
      ["개인", 3],
      ["병원", 6],
      ["가족", 4],
      ["회사", 7],
      ["정부과제", 1],
      ["연구개발", 2],
      ["기타", 5],
    ]);
  });

  it("원래부터 쓰지 않던 구분은 정리 대상으로 보지 않는다", () => {
    const result = alignCategories({
      categories: OLD_CATEGORIES,
      defaultCategory: "기타",
      names,
      workProjects: [{ id: "grant", category: "정부과제" }],
      codes: { grant: "D" },
      removeUnused: true,
    });
    expect(result.unused).toEqual(["정부과제"]);
    expect(result.categories.map((category) => category.name)).toContain("연구개발");
  });

  it("코드를 다른 이름에 넘겨준 기존 구분은 코드 없이 남는다", () => {
    const result = alignCategories({
      categories: [
        { name: "개인", color: 1, code: "S" },
        { name: "병원", color: 2 },
      ],
      defaultCategory: "개인",
      names: [{ code: "S", name: "병원" }],
      workProjects: [],
      codes: {},
      removeUnused: false,
    });
    expect(result.categories).toEqual([
      { name: "병원", color: 2, code: "S" },
      { name: "개인", color: 1 },
    ]);
  });

  it("기본 구분의 이름이 바뀌면 기본 구분도 따라간다", () => {
    const result = alignCategories({
      categories: OLD_CATEGORIES,
      defaultCategory: "우리",
      names: [{ code: "U", name: "가족" }],
      workProjects: [],
      codes: {},
      removeUnused: true,
    });
    expect(result.defaultCategory).toBe("가족");
  });

  it("이름을 정하지 않은 코드는 기존 구분을 건드리지 않는다", () => {
    const result = alignCategories({
      categories: OLD_CATEGORIES,
      defaultCategory: "기타",
      names: [{ code: "X", name: " " }],
      workProjects,
      codes: {},
      removeUnused: true,
    });
    expect(result.categories).toEqual(OLD_CATEGORIES);
  });
});

describe("driveAlignConflicts", () => {
  const row = (workProjectId: string, name: string, folder: string | null): DriveAlignProject => ({
    workProjectId,
    name,
    category: "개인",
    folder: folder === null ? null : { name: folder, code: folder[0]! },
    aligned: false,
    relinks: [],
    displayNames: [],
    missing: [],
  });

  it("맞춘 뒤 이름이 겹치는 폴더만 알려 준다", () => {
    const rows = [row("a", "R_도구", "D_도구"), row("b", "S_도구", "D_도구"), row("c", "S_서재", "A_서재")];
    expect(driveAlignConflicts(rows, new Set(["a", "b", "c"]))).toEqual(["D_도구"]);
    expect(driveAlignConflicts(rows, new Set(["a", "c"]))).toEqual([]);
  });

  it("고르지 않은 업무 프로젝트가 이미 쓰는 이름도 겹침으로 본다", () => {
    const rows = [row("a", "R_도구", "D_도구"), row("b", "D_도구", "D_도구")];
    expect(driveAlignConflicts(rows, new Set(["a"]))).toEqual(["D_도구"]);
  });
});
