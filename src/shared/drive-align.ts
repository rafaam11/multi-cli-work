import { ACCENT_COLOR_COUNT, ACCENT_INDEXES } from "./accent-palette";
import { categoryForCode } from "./category-code";
import type { DriveAlignProject, DriveCategoryName } from "./drive-types";
import { MAX_CATEGORY_NAME_LENGTH, type ProjectCategorySetting } from "./settings-types";

/** 드라이브 루트 `README.md`의 접두어 표 한 줄 — `| \`P_\` | 개인 비공개 — 나만 보는 자료 | … |`. */
const CONVENTION_ROW = /^\|\s*`?([A-Z])_`?\s*\|\s*([^|]+?)\s*\|/;

/**
 * 드라이브 루트 README의 접두어 표에서 코드별 이름을 적힌 순서로 읽는다. 구분 이름과 순서는 사람마다
 * 다르므로 앱이 정해 두지 않는다 — 규약을 고치면 다음 맞추기가 그대로 따라간다.
 */
export function parseDriveConvention(readme: string): DriveCategoryName[] {
  const found = new Map<string, string>();
  for (const line of readme.split(/\r?\n/)) {
    const match = CONVENTION_ROW.exec(line.trim());
    if (match === null || found.has(match[1]!)) continue;
    const name = match[2]!.split(/\s+[—–-]\s+/)[0]!.trim().slice(0, MAX_CATEGORY_NAME_LENGTH);
    if (name.length > 0) found.set(match[1]!, name);
  }
  return [...found].map(([code, name]) => ({ code, name }));
}

/**
 * 드라이브에 있는 코드마다 구분 이름을 제안한다. README 순서가 먼저고 나머지는 알파벳순이다.
 * 그 코드의 구분이 아직 없으면 README 이름이 기존 구분 이름으로 시작할 때 그 구분을 옮겨 쓰고
 * (`개인`(S) → `개인 비공개`(P)), 코드가 같은 구분이 남아 있으면 사용자가 정한 이름을 지킨다.
 */
export function suggestCategoryNames(
  categories: readonly ProjectCategorySetting[],
  driveCodes: readonly string[],
  convention: readonly DriveCategoryName[],
): DriveCategoryName[] {
  const present = new Set(driveCodes);
  const documented = convention.filter((entry) => present.has(entry.code));
  const labels = new Map(documented.map((entry) => [entry.code, entry.name]));
  const codes = [...labels.keys(), ...[...present].filter((code) => !labels.has(code)).sort()];

  const moved = new Map<string, string>();
  for (const [code, label] of labels) {
    if (categoryForCode(categories, code) !== undefined) continue;
    const same = categories.find((category) => label === category.name || label.startsWith(`${category.name} `));
    if (same !== undefined && ![...moved.values()].includes(same.name)) moved.set(code, same.name);
  }
  const taken = new Set(moved.values());
  return codes.map((code) => {
    const current = categoryForCode(categories, code);
    const kept = current !== undefined && !taken.has(current.name) ? current.name : undefined;
    return { code, name: moved.get(code) ?? kept ?? labels.get(code) ?? "" };
  });
}

export interface AlignCategoriesInput {
  categories: readonly ProjectCategorySetting[];
  defaultCategory: string;
  names: readonly DriveCategoryName[];
  workProjects: readonly { id: string; category: string }[];
  /** 이번에 맞추는 업무 프로젝트 id → 드라이브 폴더의 코드. */
  codes: Readonly<Record<string, string>>;
  removeUnused: boolean;
}

export interface AlignedCategories {
  categories: ProjectCategorySetting[];
  defaultCategory: string;
  /** 맞춘 뒤 각 업무 프로젝트의 구분. */
  categoryOf: Record<string, string>;
  /** 지금은 쓰지만 맞추고 나면 아무 업무 프로젝트도 쓰지 않는 구분(기본 구분은 빼고). */
  unused: string[];
}

export function alignCategories(input: AlignCategoriesInput): AlignedCategories {
  const names = input.names
    .map(({ code, name }) => ({ code, name: name.trim() }))
    .filter(({ name }) => name.length > 0);
  const nameOfCode = new Map(names.map(({ code, name }) => [code, name]));
  const claimed = new Set(nameOfCode.values());
  const renamed = new Map<string, string>();
  const sources = names.map(({ code, name }) => {
    const byName = input.categories.find((category) => category.name === name);
    const source = byName ?? input.categories.find((category) => category.code === code && !claimed.has(category.name));
    if (source !== undefined) renamed.set(source.name, name);
    return source;
  });

  const categoryOf = Object.fromEntries(
    input.workProjects.map(({ id, category }) => {
      const code = input.codes[id];
      const target = code === undefined ? undefined : nameOfCode.get(code);
      return [id, target ?? renamed.get(category) ?? category];
    }),
  );
  const usedBefore = new Set(input.workProjects.map((workProject) => workProject.category));
  const usedAfter = new Set(Object.values(categoryOf));
  const leftovers = input.categories.filter((category) => !renamed.has(category.name));
  const unused = leftovers
    .map((category) => category.name)
    .filter((name) => usedBefore.has(name) && !usedAfter.has(name) && name !== input.defaultCategory);
  const kept = leftovers
    .filter((category) => !input.removeUnused || !unused.includes(category.name))
    .map((category) => {
      if (category.code === undefined || !nameOfCode.has(category.code)) return category;
      const { code: _code, ...withoutCode } = category;
      return withoutCode;
    });

  const colors = new Set([...sources, ...kept].flatMap((category) => (category === undefined ? [] : [category.color])));
  const nextColor = (index: number): number => {
    const color = ACCENT_INDEXES.find((candidate) => !colors.has(candidate)) ?? (index % ACCENT_COLOR_COUNT) + 1;
    colors.add(color);
    return color;
  };
  const aligned = names.map(({ code, name }, index): ProjectCategorySetting => {
    const source = sources[index];
    return source === undefined ? { name, color: nextColor(index), code } : { ...source, name, code };
  });
  return {
    categories: [...aligned, ...kept],
    defaultCategory: renamed.get(input.defaultCategory) ?? input.defaultCategory,
    categoryOf,
    unused,
  };
}

/** 고른 업무 프로젝트를 맞춘 뒤 이름이 겹치게 되는 드라이브 폴더 이름들. */
export function driveAlignConflicts(projects: readonly DriveAlignProject[], selected: ReadonlySet<string>): string[] {
  const owners = new Map<string, { count: number; changed: boolean }>();
  for (const project of projects) {
    const changed = selected.has(project.workProjectId) && project.folder !== null;
    const name = (changed ? project.folder!.name : project.name).normalize("NFC").trim();
    const entry = owners.get(name) ?? { count: 0, changed: false };
    owners.set(name, { count: entry.count + 1, changed: entry.changed || changed });
  }
  return [...owners].filter(([, owner]) => owner.changed && owner.count > 1).map(([name]) => name);
}
