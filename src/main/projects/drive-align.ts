import { readFile } from "node:fs/promises";
import path from "node:path";
import { parsePrefixedName } from "../../shared/category-code";
import { alignCategories, driveAlignConflicts, parseDriveConvention, suggestCategoryNames } from "../../shared/drive-align";
import type {
  DriveAlignChoices,
  DriveAlignFolder,
  DriveAlignMemberChange,
  DriveAlignPlan,
  DriveAlignProject,
  DriveAlignRequest,
} from "../../shared/drive-types";
import { isUnderRoot } from "../../shared/logical-path";
import type { SharedProject } from "../../shared/project-types";
import type { ProjectCategorySetting } from "../../shared/settings-types";
import type { WorkProject } from "../../shared/work-project-types";
import {
  driveNameKey,
  isDirectory,
  listUniqueDriveProjectFolders,
  matchDriveFolder,
  type DriveProjectFolder,
} from "./drive-service";
import { normalizeProjectPath } from "./project-registry";

export interface DriveAlignInput {
  root: string | null;
  categories: readonly ProjectCategorySetting[];
  workProjects: readonly WorkProject[];
  /** 멤버 id로 찾을 폴더 프로젝트 — projects.json 전체. */
  projects: Readonly<Record<string, SharedProject>>;
  choices: DriveAlignChoices;
  platform?: NodeJS.Platform;
}

function sameRest(left: string, right: string): boolean {
  const rest = parsePrefixedName(left)?.rest;
  return rest !== undefined && rest === parsePrefixedName(right)?.rest;
}

/** 직접 고른 폴더가 먼저다. 제안이 겹치면 이름까지 같은 업무 프로젝트만 폴더를 갖고 나머지는 비운다. */
function chooseFolders(input: DriveAlignInput, folders: readonly DriveProjectFolder[]): Map<string, DriveProjectFolder> {
  const chosen = new Map<string, DriveProjectFolder>();
  const suggested = new Map<DriveProjectFolder, WorkProject[]>();
  for (const workProject of input.workProjects) {
    const choice = input.choices[workProject.id];
    if (choice === null) continue;
    const key = choice === undefined ? undefined : driveNameKey(choice);
    const folder =
      key === undefined
        ? matchDriveFolder(folders, workProject.name)
        : folders.find((candidate) => driveNameKey(candidate.name) === key);
    if (folder === undefined) continue;
    if (key !== undefined) chosen.set(workProject.id, folder);
    else suggested.set(folder, [...(suggested.get(folder) ?? []), workProject]);
  }
  for (const [folder, claimants] of suggested) {
    const owner =
      claimants.length === 1
        ? claimants[0]
        : claimants.find((workProject) => driveNameKey(workProject.name) === driveNameKey(folder.name));
    if (owner !== undefined) chosen.set(owner.id, folder);
  }
  return chosen;
}

/**
 * 사라진 드라이브 경로가 옮겨 갔을 수 있는 자리들. 경로의 첫 마디가 프로젝트 폴더이거나, 첫 마디가 채널이고
 * 둘째 마디가 프로젝트 폴더다. 그 마디만 새 폴더로 바꾸고 아래 하위 경로는 그대로 잇는다.
 */
function movedPaths(
  root: string,
  rootPath: string,
  workProjectName: string,
  target: DriveProjectFolder,
  folders: readonly DriveProjectFolder[],
): string[] {
  const segments = path.relative(root, rootPath).split(path.sep);
  return segments.slice(0, 2).flatMap((segment, depth) => {
    if (depth === 1 && parsePrefixedName(segment)?.code !== parsePrefixedName(segments[0]!)?.code) return [];
    const own = driveNameKey(segment) === driveNameKey(workProjectName);
    const folder = own ? target : matchDriveFolder(folders, segment);
    return folder === undefined ? [] : [path.join(folder.path, ...segments.slice(depth + 1))];
  });
}

/** 폴더를 등록할 때 폴더 이름이 그대로 적힌 표시 이름만 새 이름으로 바꾼다 — 따로 지은 이름은 둔다. */
function alignedDisplayName(
  project: SharedProject,
  finalPath: string,
  workProjectName: string,
  folder: DriveProjectFolder,
): string | null {
  if (project.displayName === null) return null;
  const current = driveNameKey(project.displayName);
  const folderName = driveNameKey(path.basename(finalPath));
  let next: string | null = null;
  if (current === driveNameKey(workProjectName)) next = driveNameKey(folder.name);
  else if (current === driveNameKey(path.basename(project.rootPath)) || sameRest(current, folderName)) next = folderName;
  return next === current ? null : next;
}

/** 업무 프로젝트마다 어느 드라이브 폴더에 맞추고 무엇이 바뀌는지 계산한다. 아무것도 쓰지 않는다. */
export async function planDriveAlign(input: DriveAlignInput): Promise<DriveAlignPlan> {
  const { root } = input;
  if (root === null || !(await isDirectory(root))) {
    return { root, available: false, projects: [], folders: [], categories: [] };
  }
  const platform = input.platform ?? process.platform;
  const folders = await listUniqueDriveProjectFolders(root);
  const readme = await readFile(path.join(root, "README.md"), "utf8").catch(() => "");
  const categories = suggestCategoryNames(
    input.categories,
    folders.map((folder) => folder.code),
    parseDriveConvention(readme),
  );
  const chosen = chooseFolders(input, folders);
  const registered = new Set(
    Object.values(input.projects).map((project) => normalizeProjectPath(project.rootPath, platform)),
  );

  const projects: DriveAlignProject[] = [];
  for (const workProject of input.workProjects) {
    const folder = chosen.get(workProject.id) ?? null;
    const relinks: DriveAlignMemberChange[] = [];
    const displayNames: DriveAlignMemberChange[] = [];
    const missing: string[] = [];
    for (const { projectId } of workProject.members) {
      const project = input.projects[projectId];
      if (project === undefined || !isUnderRoot(project.rootPath, root)) continue;
      let finalPath = project.rootPath;
      if (!(await isDirectory(project.rootPath))) {
        const candidates = folder === null ? [] : movedPaths(root, project.rootPath, workProject.name, folder, folders);
        let moved: string | null = null;
        for (const candidate of candidates) {
          if (registered.has(normalizeProjectPath(candidate, platform)) || !(await isDirectory(candidate))) continue;
          moved = candidate;
          break;
        }
        if (moved === null) {
          missing.push(project.rootPath);
          continue;
        }
        registered.add(normalizeProjectPath(moved, platform));
        relinks.push({ projectId, from: project.rootPath, to: moved });
        finalPath = moved;
      }
      const displayName = folder === null ? null : alignedDisplayName(project, finalPath, workProject.name, folder);
      if (displayName !== null) displayNames.push({ projectId, from: project.displayName!, to: displayName });
    }
    const category = categories.find((entry) => entry.code === folder?.code)?.name;
    projects.push({
      workProjectId: workProject.id,
      name: workProject.name,
      category: workProject.category,
      folder: folder === null ? null : toAlignFolder(folder),
      aligned:
        folder !== null &&
        driveNameKey(folder.name) === driveNameKey(workProject.name) &&
        category === workProject.category &&
        relinks.length === 0 &&
        displayNames.length === 0,
      relinks,
      displayNames,
      missing,
    });
  }
  return {
    root,
    available: true,
    projects,
    folders: folders.map(toAlignFolder).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    categories,
  };
}

function toAlignFolder(folder: DriveProjectFolder): DriveAlignFolder {
  return { name: folder.name, code: folder.code, ...(folder.parent !== null ? { parent: folder.parent } : {}) };
}

export interface DriveAlignChanges {
  settings: { categories: ProjectCategorySetting[]; defaultCategory: string };
  workProjects: { id: string; update: { name?: string; category?: string } }[];
  relinks: DriveAlignMemberChange[];
  displayNames: DriveAlignMemberChange[];
}

/** 화면이 고른 것을 계획에 대고 다시 확인해 실제로 쓸 값을 낸다. 하나라도 어긋나면 아무것도 쓰지 않게 던진다. */
export function resolveDriveAlign(
  plan: DriveAlignPlan,
  request: DriveAlignRequest,
  settings: { categories: readonly ProjectCategorySetting[]; defaultCategory: string },
): DriveAlignChanges {
  if (!plan.available) throw new Error(`문서 루트 폴더를 열 수 없습니다: ${plan.root ?? ""}`);
  const selected = new Map<string, DriveAlignProject>();
  const codes: Record<string, string> = {};
  for (const { workProjectId, folder } of request.projects) {
    const project = plan.projects.find((candidate) => candidate.workProjectId === workProjectId);
    if (project === undefined) throw new Error(`업무 프로젝트를 찾을 수 없습니다: ${workProjectId}`);
    if (project.folder === null) throw new Error(`드라이브에서 폴더를 찾을 수 없습니다: ${folder}`);
    const { code } = project.folder;
    if (!request.categories.some((entry) => entry.code === code && entry.name.trim().length > 0)) {
      throw new Error(`${code}_ 폴더의 구분 이름을 정해 주세요`);
    }
    selected.set(workProjectId, project);
    codes[workProjectId] = code;
  }
  const conflicts = driveAlignConflicts(plan.projects, new Set(selected.keys()));
  if (conflicts.length > 0) throw new Error(`업무 프로젝트 이름이 겹칩니다: ${conflicts.join(", ")}`);

  const { categories, defaultCategory, categoryOf } = alignCategories({
    ...settings,
    names: request.categories,
    workProjects: plan.projects.map((project) => ({ id: project.workProjectId, category: project.category })),
    codes,
    removeUnused: request.removeUnusedCategories,
  });
  const workProjects = plan.projects.flatMap((project) => {
    const name = driveNameKey(selected.get(project.workProjectId)?.folder?.name ?? project.name);
    const category = categoryOf[project.workProjectId]!;
    const update = {
      ...(selected.has(project.workProjectId) && name !== project.name ? { name } : {}),
      ...(category !== project.category ? { category } : {}),
    };
    return Object.keys(update).length === 0 ? [] : [{ id: project.workProjectId, update }];
  });
  return {
    settings: { categories, defaultCategory },
    workProjects,
    relinks: [...selected.values()].flatMap((project) => project.relinks),
    displayNames: [...selected.values()].flatMap((project) => project.displayNames),
  };
}
