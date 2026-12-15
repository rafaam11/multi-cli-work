import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { categoryForCode, parsePrefixedName } from "../../shared/category-code";
import { driveKindLabel, type DriveKind } from "../../shared/drive-kind";
import type { DriveFolderEntry, DriveLegacyDocs, DriveOverview, DriveProjectStatus } from "../../shared/drive-types";
import { folderNameError, folderTemplatePathError, normalizeFolderTemplatePath } from "../../shared/folder-template";
import { isUnderRoot } from "../../shared/logical-path";
import type { SharedProject } from "../../shared/project-types";
import type { ProjectCategorySetting } from "../../shared/settings-types";
import type { WorkProject } from "../../shared/work-project-types";
import { normalizeProjectPath } from "./project-registry";

/** 드라이브 폴더 이름 비교 — 맥에서 올라온 이름은 NFD일 수 있다. */
export function driveNameKey(name: string): string {
  return name.normalize("NFC").trim();
}

export async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

async function listDirectories(parent: string): Promise<string[]> {
  try {
    const entries = await readdir(parent, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "ko"));
  } catch {
    return [];
  }
}

/** 드라이브에서 찾은 `<코드>_<이름>` 프로젝트 폴더 하나. 최상위이거나, 같은 코드 채널 폴더 바로 안이다. */
export interface DriveProjectFolder {
  name: string;
  code: string;
  rest: string;
  /** 최상위 채널 폴더 이름. 최상위 폴더면 null. */
  parent: string | null;
  path: string;
}

/**
 * 최상위 `<코드>_<이름>` 폴더와, 그 안에서 코드가 같은 `<코드>_<이름>` 하위 폴더를 고른다.
 * 드라이브 루트가 "채널" 폴더(`D_수행프로젝트`) 아래에 프로젝트 폴더(`D_DOTORI`)를 두는 구조여도
 * 프로젝트를 찾게 하려는 것이다. 코드가 다른 하위 폴더는 채널 안의 자료 폴더로 보고 고르지 않는다.
 * 최상위 폴더가 먼저 오므로 같은 이름이 두 곳에 있으면 최상위가 이긴다.
 */
async function listDriveProjectFolders(root: string): Promise<DriveProjectFolder[]> {
  const top: DriveProjectFolder[] = [];
  for (const name of await listDirectories(root)) {
    const parsed = parsePrefixedName(name);
    if (parsed !== null) top.push({ name, code: parsed.code, rest: parsed.rest, parent: null, path: path.join(root, name) });
  }
  const nested: DriveProjectFolder[] = [];
  for (const channel of top) {
    for (const name of await listDirectories(channel.path)) {
      const parsed = parsePrefixedName(name);
      if (parsed === null || parsed.code !== channel.code) continue;
      nested.push({ name, code: parsed.code, rest: parsed.rest, parent: channel.name, path: path.join(channel.path, name) });
    }
  }
  return [...top, ...nested];
}

/** 이름이 겹치는 폴더는 먼저 나온 것(최상위)만 남긴다 — 이름으로 잇고 고르는 화면이 헷갈리지 않게. */
export async function listUniqueDriveProjectFolders(root: string): Promise<DriveProjectFolder[]> {
  const seen = new Set<string>();
  return (await listDriveProjectFolders(root)).filter((folder) => {
    const key = driveNameKey(folder.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 업무 프로젝트 이름에 맞는 드라이브 폴더 — 같은 이름이 먼저(최상위, 그다음 채널 안)이고, 없으면
 * 접두어만 다른 폴더가 딱 하나일 때 그 폴더다(`R_DOTORI` → `D_수행프로젝트\D_DOTORI`). 드라이브 루트
 * 접두어를 바꿔도 업무 프로젝트 이름을 고치기 전까지 연결이 끊기지 않게 하려는 것이다.
 */
export function matchDriveFolder(folders: readonly DriveProjectFolder[], name: string): DriveProjectFolder | undefined {
  const key = driveNameKey(name);
  const exact = folders.find((folder) => driveNameKey(folder.name) === key);
  if (exact !== undefined) return exact;
  const rest = parsePrefixedName(key)?.rest;
  if (rest === undefined) return undefined;
  const sameRest = folders.filter((folder) => driveNameKey(folder.rest) === driveNameKey(rest));
  return sameRest.length === 1 ? sameRest[0] : undefined;
}

/**
 * 프로젝트 폴더 목록 — 최상위와 채널 안의 `<코드>_<이름>` 폴더. `_archive`·`share` 같은 비프로젝트
 * 폴더는 접두어 규칙에 맞지 않아 저절로 빠진다. 코드가 설정에 없는 폴더도 목록에는 남긴다(구분 없음으로
 * 가져올 수 있게). 업무 프로젝트는 같은 이름, 없으면 접두어만 다른 유일한 폴더로 잇는다.
 */
export async function scanDriveFolders(
  root: string | null,
  categories: readonly ProjectCategorySetting[],
  workProjects: readonly WorkProject[],
): Promise<DriveOverview> {
  if (root === null || !(await isDirectory(root))) return { root, available: false, folders: [] };
  const unique = await listUniqueDriveProjectFolders(root);
  const linkedTo = new Map<DriveProjectFolder, string>();
  for (const workProject of workProjects) {
    const match = matchDriveFolder(unique, workProject.name);
    if (match !== undefined && !linkedTo.has(match)) linkedTo.set(match, workProject.id);
  }
  const folders: DriveFolderEntry[] = unique.map((folder) => ({
    name: folder.name,
    code: folder.code,
    category: categoryForCode(categories, folder.code)?.name ?? null,
    workProjectId: linkedTo.get(folder) ?? null,
    ...(folder.parent !== null ? { parent: folder.parent } : {}),
  }));
  folders.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { root, available: true, folders };
}

/** 드라이브 폴더 목록에서 고른 항목의 실제 경로 — 채널 안 폴더면 채널을 거친다. */
export function driveFolderPath(root: string, folder: Pick<DriveFolderEntry, "name" | "parent">): string {
  return folder.parent === undefined ? path.join(root, folder.name) : path.join(root, folder.parent, folder.name);
}

/**
 * 업무 프로젝트의 드라이브 폴더 경로. 찾지 못하면 새로 만들 자리인 `<root>\<이름>`이다.
 */
export async function resolveDriveProjectFolder(root: string, name: string): Promise<string> {
  const match = matchDriveFolder(await listDriveProjectFolders(root), name);
  return match?.path ?? path.join(root, driveNameKey(name));
}

export interface DriveStatusInput {
  root: string | null;
  workProject: WorkProject;
  /** 멤버 id로 찾을 폴더 프로젝트 — projects.json 전체. */
  projects: Readonly<Record<string, SharedProject>>;
  platform?: NodeJS.Platform;
}

export async function driveProjectStatus(input: DriveStatusInput): Promise<DriveProjectStatus> {
  const { root, workProject, projects } = input;
  const platform = input.platform ?? process.platform;
  let folderPath: string | null = null;
  if (root !== null) {
    folderPath = (await isDirectory(root))
      ? await resolveDriveProjectFolder(root, workProject.name)
      : path.join(root, driveNameKey(workProject.name));
  }
  const exists = folderPath !== null && (await isDirectory(folderPath));
  const docs = workProject.members
    .filter((member) => member.role === "docs")
    .map((member) => projects[member.projectId])
    .filter((project): project is SharedProject => project !== undefined);
  const target = folderPath === null ? null : normalizeProjectPath(folderPath, platform);
  const linked = target === null ? undefined : docs.find((project) => normalizeProjectPath(project.rootPath, platform) === target);

  const registered = new Set(Object.values(projects).map((project) => normalizeProjectPath(project.rootPath, platform)));
  const legacyDocs: DriveLegacyDocs[] = [];
  for (const project of docs) {
    // 드라이브 안에서 아직 열리는 폴더는 옮길 일이 없다. 드라이브 안이라도 사라진 폴더(루트 개편으로
    // 이름이 바뀌거나 채널 안으로 옮겨진 폴더)는 새 자리로 옮겨 달도록 제안한다.
    if (root !== null && isUnderRoot(project.rootPath, root) && (await isDirectory(project.rootPath))) continue;
    const candidates =
      root === null ? [] : [await resolveDriveProjectFolder(root, path.basename(project.rootPath)), ...(folderPath ? [folderPath] : [])];
    let suggestedPath: string | null = null;
    for (const candidate of candidates) {
      if (registered.has(normalizeProjectPath(candidate, platform))) continue;
      if (await isDirectory(candidate)) {
        suggestedPath = candidate;
        break;
      }
    }
    legacyDocs.push({ projectId: project.id, rootPath: project.rootPath, suggestedPath, exists: await isDirectory(project.rootPath) });
  }

  const subfolders = exists && folderPath !== null
    ? (await listDirectories(folderPath)).map((name) => ({ name, path: path.join(folderPath, name) }))
    : [];
  return { root, folderPath, exists, subfolders, linkedProjectId: linked?.id ?? null, legacyDocs };
}

/** Windows 파일 이름에 쓸 수 없는 문자와 끝 공백·점을 막는다 — 드라이브는 세 PC 모두 Windows다. */
export function assertDriveFolderName(name: string): string {
  const trimmed = driveNameKey(name);
  if (trimmed.length === 0 || trimmed.length > 120) throw new Error("드라이브 폴더 이름이 비었거나 너무 깁니다");
  if (folderNameError(trimmed) !== null) throw new Error(`드라이브 폴더 이름으로 쓸 수 없습니다: ${trimmed}`);
  return trimmed;
}

function claudeStub(name: string, category: string, kind: DriveKind): string {
  return [
    `# ${name}`,
    "",
    `- 구분: ${category}`,
    `- 문서 원본은 이 폴더(${driveKindLabel(kind)})에, 코드는 각 PC의 dev 루트에 둔다. 이 폴더 안에서 \`git init\`·커밋을 하지 않는다.`,
    "- 폴더 규약은 드라이브 루트의 `README.md`를 따른다.",
    "",
  ].join("\n");
}

/**
 * `<root>\<name>`을 만든다. 이미 있으면 그대로 두고 빠진 템플릿 폴더만 채운다 — 사용자 파일은
 * 절대 덮어쓰지 않는다(CLAUDE.md도 없을 때만 쓴다). `templateFolders`가 null이면 템플릿 없이 만든다.
 * 템플릿 경로는 설정 파서가 이미 걸렀지만, 폴더를 만드는 마지막 관문이라 한 번 더 확인한다.
 */
export async function createDriveProjectFolder(
  root: string,
  name: string,
  category: string,
  templateFolders: readonly string[] | null,
  kind: DriveKind = "folder",
): Promise<string> {
  if (!(await isDirectory(root))) throw new Error(`드라이브 루트를 열 수 없습니다: ${root}`);
  const folderPath = path.join(root, assertDriveFolderName(name));
  const subfolders = (templateFolders ?? []).map((entry) => {
    const normalized = normalizeFolderTemplatePath(entry);
    const error = folderTemplatePathError(normalized);
    if (error !== null) throw new Error(`템플릿 폴더 경로로 쓸 수 없습니다(${entry}): ${error}`);
    return path.join(folderPath, ...normalized.split("/"));
  });
  await mkdir(folderPath, { recursive: true });
  if (templateFolders !== null) {
    for (const subfolder of subfolders) await mkdir(subfolder, { recursive: true });
    await writeFile(path.join(folderPath, "CLAUDE.md"), claudeStub(path.basename(folderPath), category, kind), {
      encoding: "utf8",
      flag: "wx",
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  return folderPath;
}
