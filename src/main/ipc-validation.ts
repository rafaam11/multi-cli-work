import { isPcClass } from "../shared/harness/qmd-types";
import path from "node:path";
import type {
  CreateTerminalInput,
  CreateToolTerminalInput,
  GitCommitRequest,
  HtmlPreviewBounds,
  ProjectMetadataPatch,
  ResumeTerminalInput,
  SetFollowUpInput,
  SlotViewsInput,
  WindowZoomAction,
} from "../shared/api-types";
import {
  CATEGORY_CODE_PATTERN,
  MAX_CATEGORY_NAME_LENGTH,
  MAX_FAN_OUT_TEMPLATES,
  PC_ROOT_KEYS,
  MAX_FAN_OUT_TEMPLATE_NAME_LENGTH,
  MAX_FAN_OUT_TEMPLATE_TEXT_LENGTH,
  DUET_WATCH_MINUTES_RANGE,
  REMOTE_PORT_RANGE,
  MAX_EXCLUDED_WORK_PROJECT_ID_LENGTH,
  MAX_EXCLUDED_WORK_PROJECTS,
  MAX_PC_NAME_LENGTH,
  TERMINAL_FONT_SIZE_RANGE,
  TERMINAL_LINE_HEIGHT_RANGE,
  TERMINAL_SCROLLBACK_RANGE,
  isFileOpenTarget,
  normalizeReplyLink,
  type AppSettingsPatch,
  type FileOpenTarget,
  type NotifiableStatus,
  type ProjectCategorySetting,
} from "../shared/settings-types";
import { MESSAGE_LIMIT, TITLE_LIMIT, cleanMessage, cleanTitle, isMailGroup, type SendMailInput } from "../shared/assistant-compose";
import { ASSISTANT_IDS, type AssistantId, type AssistantReplyLinks } from "../shared/assistant-types";
import { isSessionFollowUp } from "../shared/follow-up";
import { ACCENT_COLOR_COUNT } from "../shared/accent-palette";
import {
  FOLDER_TEMPLATE_ID_PATTERN,
  MAX_FOLDER_TEMPLATE_ENTRIES,
  MAX_FOLDER_TEMPLATE_NAME_LENGTH,
  MAX_FOLDER_TEMPLATES,
  folderTemplatePathError,
  type ProjectFolderTemplate,
} from "../shared/folder-template";
import type { DriveAlignChoices, DriveAlignRequest } from "../shared/drive-types";
import type { FileExplorerTarget, WorkspaceFileWriteOptions } from "../shared/file-explorer-types";
import type {
  PullRequestListQuery,
  PullRequestReviewAnnotationInput,
  PullRequestReviewFinishRequest,
} from "../shared/github-types";
import type { RemoteHostAddInput, RemoteMirror } from "../shared/remote-types";
import type { ProjectRegistryV1, SharedProject } from "../shared/project-types";
import type { WorkProjectRole } from "../shared/work-project-types";
import type { ToolCommand } from "../shared/terminal-types";
import { AGENT_ID_PATTERN } from "../shared/agent-types";
import { CROSS_PC_ID_PATTERN } from "../shared/cross-pc-types";
import { BOARD_MESSAGE_MAX, type BoardPostInput } from "../shared/board-types";
import type { WorkProjectMetadataUpdate } from "./projects/work-project-service";

/**
 * 렌더러가 보낸 IPC 인자를 검사해 main이 믿고 쓸 수 있는 값으로 바꾼다. 모양이 틀리면 던진다 —
 * 렌더러가 무엇을 보내든 서비스까지 날것으로 가지 않는다.
 */

const TOOL_COMMANDS: readonly ToolCommand[] = ["all-update", "claude-update", "codex-update", "agy-update"];
export const WINDOW_ZOOM_ACTIONS: readonly WindowZoomAction[] = ["in", "out", "reset"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function exactObject(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) throw new Error(`${label} contains unknown fields: ${unknown.join(", ")}`);
  return value;
}

export function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} must be a non-empty string`);
  return value;
}

/** 세션 표시 설정 입력. 표시는 "continue"·"done"이고 null이면 지운다. */
export function followUpInput(value: unknown): SetFollowUpInput {
  const input = exactObject(value, ["sessionId", "followUp"], "Follow-up input");
  const sessionId = nonEmptyString(input.sessionId, "Session id");
  const { followUp } = input;
  if (followUp !== null && !isSessionFollowUp(followUp)) throw new Error("Follow-up must be continue, done or null");
  return { sessionId, followUp };
}

/** 정리한 글의 길이가 1자 이상 `limit` 이하인지 본다. */
function mailPart(value: unknown, clean: (raw: string) => string, limit: number, label: string): string {
  const text = clean(nonEmptyString(value, label));
  if (text.length === 0 || text.length > limit) throw new Error(`${label} must be 1 to ${limit} characters`);
  return text;
}

/** 비서들에게 보낼 우편. 보낸이와 폴더, 파일 이름은 받지 않는다. main이 정한다. */
export function sendMailInput(value: unknown): SendMailInput {
  const input = exactObject(value, ["to", "title", "message", "urgent", "group", "room", "shared"], "Mail input");
  const { to, group, room, shared } = input;
  if (!Array.isArray(to) || to.length === 0 || new Set(to).size !== to.length || !to.every((id) => ASSISTANT_IDS.includes(id))) {
    throw new Error("Mail recipients must be distinct assistants");
  }
  if (group !== undefined && (typeof group !== "string" || !isMailGroup(group))) throw new Error("Mail group is invalid");
  if (room !== undefined && (typeof room !== "string" || !isMailGroup(room))) throw new Error("Mail room is invalid");
  if (shared !== undefined && typeof shared !== "boolean") throw new Error("Mail sharing must be a boolean");
  // 공유 회의록은 이어 말하는 방에서만 뜻이 있다. 새 방의 첫 우편은 앞 대화가 없다.
  if (shared === true && room === undefined) throw new Error("Mail sharing needs a room");
  return {
    to: to as AssistantId[],
    title: mailPart(input.title, cleanTitle, TITLE_LIMIT, "Mail title"),
    message: mailPart(input.message, cleanMessage, MESSAGE_LIMIT, "Mail message"),
    urgent: booleanValue(input.urgent, "Mail urgency"),
    ...(group === undefined ? {} : { group }),
    ...(room === undefined ? {} : { room }),
    ...(shared === true ? { shared: true } : {}),
  };
}

/** 흐름 보기가 Linear 요약을 묻는 폴더 id 목록 상한. 화면에 그리는 폴더만 오니 넉넉하다. */
export const PROJECT_ID_LIST_MAX = 64;

/** 비어 있지 않은 폴더 id 배열. 상한을 넘거나 문자열이 아닌 항목이 있으면 거부한다. */
export function projectIdList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  if (value.length > PROJECT_ID_LIST_MAX) throw new Error(`${label} must have at most ${PROJECT_ID_LIST_MAX} entries`);
  return value.map((entry, index) => nonEmptyString(entry, `${label}[${index}]`));
}

/** A cross-PC host or session id as it names a Drive path segment — never anything outside the pattern. */
export function crossPcId(value: unknown, label: string): string {
  if (typeof value !== "string" || !CROSS_PC_ID_PATTERN.test(value)) throw new Error(`${label} is invalid`);
  return value;
}

const RESUME_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The one-time token of a resume plan — a UUID, so a path or anything else is refused here. */
export function resumeToken(value: unknown, label: string): string {
  if (typeof value !== "string" || !RESUME_TOKEN_PATTERN.test(value)) throw new Error(`${label} is invalid`);
  return value;
}

/** An agent id as the agent registry names it. */
export function agentId(value: unknown, label: string): string {
  if (typeof value !== "string" || !AGENT_ID_PATTERN.test(value)) throw new Error(`${label} is invalid`);
  return value;
}

export function integer(value: unknown, label: string): number {
  if (!Number.isInteger(value)) throw new Error(`${label} must be an integer`);
  return value as number;
}

/**
 * The saved grids as they cross the bridge. Shape only — whether a slot's session still exists is
 * the coordinator's business, and the layout id belongs to a catalog only the renderer has.
 */
export function slotViewsInput(value: unknown, label = "Slot views"): SlotViewsInput {
  if (typeof value !== "object" || value === null) throw new Error(`${label} must be an object`);
  const { folderViews, workspace, hiddenPanes } = value as Record<string, unknown>;
  if (typeof folderViews !== "object" || folderViews === null || Array.isArray(folderViews)) {
    throw new Error(`${label} folderViews must be an object`);
  }
  const view = (candidate: unknown, viewLabel: string) => {
    if (typeof candidate !== "object" || candidate === null) throw new Error(`${viewLabel} must be an object`);
    const { layoutId, slots } = candidate as Record<string, unknown>;
    if (!Array.isArray(slots)) throw new Error(`${viewLabel} slots must be an array`);
    return {
      layoutId: nonEmptyString(layoutId, `${viewLabel} layoutId`),
      slots: slots.map((slot, index) =>
        slot === null ? null : nonEmptyString(slot, `${viewLabel} slots[${index}]`),
      ),
    };
  };
  return {
    folderViews: Object.fromEntries(
      Object.entries(folderViews).map(([projectId, entry]) => [
        nonEmptyString(projectId, `${label} folderViews key`),
        view(entry, `${label} folderViews.${projectId}`),
      ]),
    ),
    workspace: view(workspace, `${label} workspace`),
    hiddenPanes: view(hiddenPanes, `${label} hiddenPanes`),
  };
}

/**
 * The renderer names an agent; it never spells out an executable. Only the shape of the id is
 * checked here — whether an agent by that name exists is the registry's answer to give, and it comes
 * back as "Unknown agent" from the coordinator.
 */
/** 비교가 돌려준 지문(sha256). */
export function harnessToken(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw new Error("Harness token is invalid");
  return value;
}

export function harnessStepIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500 || !value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 300)) {
    throw new Error("Harness step ids are invalid");
  }
  return [...new Set(value as string[])];
}

export function validateCreateInput(value: unknown): CreateTerminalInput {
  const input = exactObject(
    value,
    ["projectId", "kind", "worktreeId", "cols", "rows", "background", "name", "launchProfileId"],
    "Terminal create input",
  );
  if (input.name !== undefined && (typeof input.name !== "string" || input.name.trim().length === 0 || input.name.length > 60)) {
    throw new Error("Terminal name is invalid");
  }
  if (typeof input.kind !== "string" || !AGENT_ID_PATTERN.test(input.kind)) {
    throw new Error("Terminal kind is invalid");
  }
  if (input.worktreeId !== undefined && (typeof input.worktreeId !== "string" || input.worktreeId.length === 0)) {
    throw new Error("Worktree id is invalid");
  }
  if (input.background !== undefined && typeof input.background !== "boolean") {
    throw new Error("Terminal background flag must be a boolean");
  }
  if (input.launchProfileId !== undefined && input.launchProfileId !== null && (typeof input.launchProfileId !== "string" || !input.launchProfileId.trim() || input.launchProfileId.length > 120)) throw new Error("Launch profile id is invalid");
  return {
    projectId: nonEmptyString(input.projectId, "Project id"),
    kind: input.kind,
    ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {}),
    cols: integer(input.cols, "Terminal columns"),
    rows: integer(input.rows, "Terminal rows"),
    ...(input.background !== undefined ? { background: input.background } : {}),
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.launchProfileId !== undefined ? { launchProfileId: input.launchProfileId as string | null } : {}),
  };
}

export function validateBoardPostInput(value: unknown): BoardPostInput {
  const input = exactObject(value, ["projectId", "text", "mentions"], "Board post");
  if (typeof input.text !== "string" || input.text.length > BOARD_MESSAGE_MAX) throw new Error("Board post text is invalid");
  if (!Array.isArray(input.mentions) || input.mentions.length > 32) throw new Error("Board mentions are invalid");
  return {
    projectId: nonEmptyString(input.projectId, "Project id"),
    text: input.text,
    mentions: input.mentions.map((mention) => nonEmptyString(mention, "Mentioned session id")),
  };
}

/**
 * Maintenance sessions run a command the renderer never spells out: it may only name one of the
 * commands below, and the main process maps the name to the actual shell command.
 */
export function validateCreateToolInput(value: unknown): CreateToolTerminalInput {
  const input = exactObject(value, ["tool", "cols", "rows"], "Tool session input");
  if (!TOOL_COMMANDS.includes(input.tool as ToolCommand)) throw new Error("Tool command is invalid");
  return {
    tool: input.tool as ToolCommand,
    cols: integer(input.cols, "Terminal columns"),
    rows: integer(input.rows, "Terminal rows"),
  };
}

export function validateResumeInput(value: unknown): ResumeTerminalInput {
  const input = exactObject(value, ["sessionId", "cols", "rows"], "Terminal resume input");
  return {
    sessionId: nonEmptyString(input.sessionId, "Session id"),
    cols: integer(input.cols, "Terminal columns"),
    rows: integer(input.rows, "Terminal rows"),
  };
}

export function validateProjectPatch(value: unknown): ProjectMetadataPatch {
  const patch = exactObject(
    value,
    ["displayName", "status", "memo", "tracks", "hidden", "order"],
    "Project metadata patch",
  );
  return patch as ProjectMetadataPatch;
}

export function validateWorkProjectPatch(value: unknown): WorkProjectMetadataUpdate {
  const patch = exactObject(
    value,
    ["name", "category", "status", "memo", "localFolders", "order"],
    "Work project patch",
  );
  return patch as WorkProjectMetadataUpdate;
}

/** 업무 프로젝트 id → 직접 고른 드라이브 폴더 이름(null은 고른 것을 지움). */
export function validateDriveAlignChoices(value: unknown): DriveAlignChoices {
  if (!isRecord(value)) throw new Error("Drive align choices must be an object");
  return Object.fromEntries(
    Object.entries(value).map(([id, folder]) => [id, folder === null ? null : nonEmptyString(folder, "Drive align folder")]),
  );
}

export function validateDriveAlignRequest(value: unknown): DriveAlignRequest {
  const request = exactObject(value, ["projects", "categories", "removeUnusedCategories"], "Drive align request");
  if (!Array.isArray(request.projects)) throw new Error("Drive align projects must be an array");
  if (!Array.isArray(request.categories)) throw new Error("Drive align categories must be an array");
  const ids = new Set<string>();
  const projects = request.projects.map((entry) => {
    const project = exactObject(entry, ["workProjectId", "folder"], "Drive align project");
    const workProjectId = nonEmptyString(project.workProjectId, "Work project id");
    if (ids.has(workProjectId)) throw new Error(`Drive align project ${workProjectId} is listed twice`);
    ids.add(workProjectId);
    return { workProjectId, folder: nonEmptyString(project.folder, "Drive align folder") };
  });
  const codes = new Set<string>();
  const names = new Set<string>();
  const categories = request.categories.map((entry) => {
    const category = exactObject(entry, ["code", "name"], "Drive align category");
    const { code } = category;
    if (typeof code !== "string" || !CATEGORY_CODE_PATTERN.test(code) || codes.has(code)) {
      throw new Error("Drive align category code must be a unique letter A-Z");
    }
    codes.add(code);
    if (typeof category.name !== "string") throw new Error("Drive align category name must be a string");
    const name = category.name.trim();
    if (name.length > MAX_CATEGORY_NAME_LENGTH) {
      throw new Error(`구분 이름은 ${MAX_CATEGORY_NAME_LENGTH}자까지 쓸 수 있습니다: ${name}`);
    }
    if (name.length > 0 && names.has(name)) throw new Error(`구분 이름이 겹칩니다: ${name}`);
    names.add(name);
    return { code, name };
  });
  return {
    projects,
    categories,
    removeUnusedCategories: booleanValue(request.removeUnusedCategories, "removeUnusedCategories"),
  };
}

export function memberRole(value: unknown): WorkProjectRole {
  if (value !== "repo" && value !== "docs") throw new Error("Member role must be 'repo' or 'docs'");
  return value;
}

export function validateFileExplorerTarget(value: unknown): FileExplorerTarget {
  const target = exactObject(value, ["kind", "id"], "File explorer target");
  if (target.kind !== "project" && target.kind !== "worktree") {
    throw new Error("File explorer target kind must be 'project' or 'worktree'");
  }
  return { kind: target.kind, id: nonEmptyString(target.id, "File explorer target id") };
}

/** relativePath may legitimately be "" (the target's root), unlike every other string field here. */
export function relativePathString(value: unknown): string {
  if (typeof value !== "string") throw new Error("Relative path must be a string");
  return value;
}

/** A path as a session printed it — never trusted, only resolved under the session's own root. */
export function terminalPathString(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 1_024 || value.includes("\0")) {
    throw new Error("Terminal path must be a non-empty string of at most 1024 characters");
  }
  return value;
}

/** Where VS Code should put the cursor; absent opens the file at the top. */
export function validateEditorPosition(value: unknown): { line: number; column: number } | undefined {
  if (value === undefined || value === null) return undefined;
  const input = exactObject(value, ["line", "column"], "Editor position");
  const valid = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 10_000_000;
  if (!valid(input.line) || !valid(input.column)) throw new Error("Editor position must be 1-based integers");
  return { line: input.line as number, column: input.column as number };
}

/** The renderer only ever raises this flag after its own confirmation modal was accepted. */
export function validateOpenEntryOptions(value: unknown): { confirmedRun: boolean } {
  const input = exactObject(value, ["confirmedRun"], "Open entry options");
  if (input.confirmedRun !== undefined && typeof input.confirmedRun !== "boolean") {
    throw new Error("confirmedRun must be a boolean");
  }
  return { confirmedRun: input.confirmedRun === true };
}

export function validateViewBounds(value: unknown): HtmlPreviewBounds {
  const bounds = exactObject(value, ["x", "y", "width", "height"], "View bounds");
  const numeric = (input: unknown, label: string): number => {
    if (typeof input !== "number" || !Number.isFinite(input)) throw new Error(`${label} must be a finite number`);
    return input;
  };
  return {
    x: numeric(bounds.x, "x"),
    y: numeric(bounds.y, "y"),
    width: numeric(bounds.width, "width"),
    height: numeric(bounds.height, "height"),
  };
}

export function validateGitCommitRequest(value: unknown): GitCommitRequest {
  const input = exactObject(value, ["summary", "description", "paths"], "Git commit input");
  if (typeof input.description !== "string") throw new Error("Commit description must be a string");
  if (!Array.isArray(input.paths) || input.paths.some((path) => typeof path !== "string" || path.length === 0)) {
    throw new Error("Commit paths must be non-empty strings");
  }
  return {
    summary: nonEmptyString(input.summary, "Commit summary"),
    description: input.description,
    paths: input.paths as string[],
  };
}

export function positiveInteger(value: unknown, label: string): number {
  const result = integer(value, label);
  if (result < 1) throw new Error(`${label} must be positive`);
  return result;
}

const NOTIFIABLE_STATUSES: readonly NotifiableStatus[] = ["awaiting-input", "awaiting-approval", "exited", "error"];

export function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function numberInRange(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} must be a number`);
  if (value < min || value > max) throw new Error(`${label} must be between ${min} and ${max}`);
  return value;
}

/** A session label as a file name: characters Windows forbids become "-", and it stays short. */
export function exportFileStem(label: string): string {
  const stem = label.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 60);
  return stem.replace(/^[.\s-]+|[.\s-]+$/g, "") || "session";
}

export function exportTimestamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

export function validateRemoteHostAdd(value: unknown): RemoteHostAddInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Remote host request must be an object");
  }
  const raw = value as Record<string, unknown>;
  if (raw.uri !== undefined) return { uri: nonEmptyString(raw.uri, "Pairing link") };
  return { address: nonEmptyString(raw.address, "Host address"), code: nonEmptyString(raw.code, "Pairing code") };
}

/** 미러 스냅숏 상한. 세션 수백 개의 이름도 수십 KB라 넉넉하다. */
const MAX_REMOTE_MIRROR_BYTES = 1024 * 1024;

/**
 * 미러는 main이 읽지 않고 원격 화면에 그대로 전하는 값이다. 테마와 세션 이름만 받는다 — 모르는 필드,
 * 다른 테마 값, 문자열이 아닌 이름은 거절하고 크기를 본다.
 */
export function validateRemoteMirror(value: unknown): RemoteMirror {
  const raw = exactObject(value, ["theme", "labels"], "Remote mirror");
  if (raw.theme !== undefined && raw.theme !== "dark" && raw.theme !== "light") {
    throw new Error("Remote mirror theme must be dark or light");
  }
  if (raw.labels !== undefined && (!isRecord(raw.labels) || Object.values(raw.labels).some((label) => typeof label !== "string"))) {
    throw new Error("Remote mirror labels must map session ids to names");
  }
  if (JSON.stringify(value).length > MAX_REMOTE_MIRROR_BYTES) throw new Error("Remote mirror is too large");
  return raw as RemoteMirror;
}

export function validateSettingsPatch(value: unknown): AppSettingsPatch {
  const raw = exactObject(
    value,
    ["language", "general", "terminal", "notifications", "keybindings", "projects", "files", "fanOut", "appearance", "remote", "pcRoots", "pcClass", "handoff"],
    "Settings patch",
  );
  const patch: AppSettingsPatch = {};
  if (raw.language !== undefined) {
    if (raw.language !== "ko" && raw.language !== "en") throw new Error('Settings language must be "ko" or "en"');
    patch.language = raw.language;
  }
  if (raw.general !== undefined) {
    const general = exactObject(
      raw.general,
      ["closeToTray", "autoResumeSessions", "autoCheckUpdates", "summonShortcut", "taskbarProgress", "reduceMotion", "jkMcp", "repoSyncOnSessionStart", "linearBrief", "linearRecordReminder", "duetWatch", "duetWatchMinutes", "assistantMailbox", "assistantReplyLinks"],
      "Settings general",
    );
    patch.general = {};
    if (general.closeToTray !== undefined) patch.general.closeToTray = booleanValue(general.closeToTray, "Settings closeToTray");
    if (general.autoResumeSessions !== undefined) {
      patch.general.autoResumeSessions = booleanValue(general.autoResumeSessions, "Settings autoResumeSessions");
    }
    if (general.autoCheckUpdates !== undefined) {
      patch.general.autoCheckUpdates = booleanValue(general.autoCheckUpdates, "Settings autoCheckUpdates");
    }
    if (general.taskbarProgress !== undefined) {
      patch.general.taskbarProgress = booleanValue(general.taskbarProgress, "Settings taskbarProgress");
    }
    if (general.jkMcp !== undefined) patch.general.jkMcp = booleanValue(general.jkMcp, "Settings jkMcp");
    if (general.repoSyncOnSessionStart !== undefined) {
      patch.general.repoSyncOnSessionStart = booleanValue(general.repoSyncOnSessionStart, "Settings repoSyncOnSessionStart");
    }
    if (general.reduceMotion !== undefined) {
      patch.general.reduceMotion = booleanValue(general.reduceMotion, "Settings reduceMotion");
    }
    if (general.linearBrief !== undefined) {
      patch.general.linearBrief = booleanValue(general.linearBrief, "Settings linearBrief");
    }
    if (general.linearRecordReminder !== undefined) {
      patch.general.linearRecordReminder = booleanValue(general.linearRecordReminder, "Settings linearRecordReminder");
    }
    if (general.duetWatch !== undefined) patch.general.duetWatch = booleanValue(general.duetWatch, "Settings duetWatch");
    if (general.duetWatchMinutes !== undefined) {
      patch.general.duetWatchMinutes = numberInRange(
        integer(general.duetWatchMinutes, "Settings duetWatchMinutes"),
        DUET_WATCH_MINUTES_RANGE.min,
        DUET_WATCH_MINUTES_RANGE.max,
        "Settings duetWatchMinutes",
      );
    }
    // 폴더(assistantMailboxDir)는 여기서 받지 않는다 — assistants:choose-folder의 폴더 대화상자로만 바뀐다.
    if (general.assistantMailbox !== undefined) {
      patch.general.assistantMailbox = booleanValue(general.assistantMailbox, "Settings assistantMailbox");
    }
    if (general.assistantReplyLinks !== undefined) {
      const links = exactObject(general.assistantReplyLinks, ASSISTANT_IDS, "Settings assistantReplyLinks");
      patch.general.assistantReplyLinks = Object.fromEntries(
        ASSISTANT_IDS.map((id) => {
          const link = links[id] === null ? null : normalizeReplyLink(links[id]);
          if (link === null && links[id] !== null) throw new Error("Settings assistantReplyLinks must be https URLs");
          return [id, link];
        }),
      ) as AssistantReplyLinks;
    }
    if (general.summonShortcut !== undefined) {
      const shortcut = general.summonShortcut;
      // A global key with no modifier would swallow that key in every other program.
      if (shortcut !== null && (typeof shortcut !== "string" || shortcut.length > 64 || !/^(?:(?:Ctrl|Alt|Shift|Super)\+)+[^+]+$/.test(shortcut) || !/(?:Ctrl|Alt|Super)\+/.test(shortcut))) {
        throw new Error("Settings summonShortcut must be a key with Ctrl, Alt or Super, or null");
      }
      patch.general.summonShortcut = shortcut;
    }
  }
  if (raw.terminal !== undefined) {
    const terminal = exactObject(
      raw.terminal,
      ["fontFamily", "fontSize", "lineHeight", "scrollback", "cursorStyle", "cursorBlink"],
      "Settings terminal",
    );
    patch.terminal = {};
    if (terminal.fontFamily !== undefined) patch.terminal.fontFamily = nonEmptyString(terminal.fontFamily, "Settings fontFamily");
    if (terminal.fontSize !== undefined) {
      patch.terminal.fontSize = numberInRange(
        integer(terminal.fontSize, "Settings fontSize"),
        TERMINAL_FONT_SIZE_RANGE.min,
        TERMINAL_FONT_SIZE_RANGE.max,
        "Settings fontSize",
      );
    }
    if (terminal.lineHeight !== undefined) {
      patch.terminal.lineHeight = numberInRange(
        terminal.lineHeight,
        TERMINAL_LINE_HEIGHT_RANGE.min,
        TERMINAL_LINE_HEIGHT_RANGE.max,
        "Settings lineHeight",
      );
    }
    if (terminal.scrollback !== undefined) {
      patch.terminal.scrollback = numberInRange(
        integer(terminal.scrollback, "Settings scrollback"),
        TERMINAL_SCROLLBACK_RANGE.min,
        TERMINAL_SCROLLBACK_RANGE.max,
        "Settings scrollback",
      );
    }
    if (terminal.cursorStyle !== undefined) {
      if (terminal.cursorStyle !== "bar" && terminal.cursorStyle !== "block" && terminal.cursorStyle !== "underline") {
        throw new Error("Settings cursorStyle must be bar, block, or underline");
      }
      patch.terminal.cursorStyle = terminal.cursorStyle;
    }
    if (terminal.cursorBlink !== undefined) patch.terminal.cursorBlink = booleanValue(terminal.cursorBlink, "Settings cursorBlink");
  }
  if (raw.notifications !== undefined) {
    const notifications = exactObject(
      raw.notifications,
      ["desktop", "assistantMail", "statuses", "quietHours", "snoozedUntil", "mutedProjectIds"],
      "Settings notifications",
    );
    patch.notifications = {};
    if (notifications.desktop !== undefined) {
      patch.notifications.desktop = booleanValue(notifications.desktop, "Settings notifications.desktop");
    }
    if (notifications.assistantMail !== undefined) {
      patch.notifications.assistantMail = booleanValue(notifications.assistantMail, "Settings notifications.assistantMail");
    }
    if (notifications.statuses !== undefined) {
      const statuses = exactObject(notifications.statuses, NOTIFIABLE_STATUSES, "Settings notification statuses");
      patch.notifications.statuses = {};
      for (const status of NOTIFIABLE_STATUSES) {
        if (statuses[status] !== undefined) {
          patch.notifications.statuses[status] = booleanValue(statuses[status], `Settings notifications.${status}`);
        }
      }
    }
    if (notifications.quietHours !== undefined) {
      const quietHours = exactObject(notifications.quietHours, ["enabled", "start", "end"], "Settings quietHours");
      const clock = (value: unknown, label: string) => {
        if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
          throw new Error(`Settings quietHours.${label} must be HH:MM`);
        }
        return value;
      };
      patch.notifications.quietHours = {
        ...(quietHours.enabled !== undefined
          ? { enabled: booleanValue(quietHours.enabled, "Settings quietHours.enabled") }
          : {}),
        ...(quietHours.start !== undefined ? { start: clock(quietHours.start, "start") } : {}),
        ...(quietHours.end !== undefined ? { end: clock(quietHours.end, "end") } : {}),
      };
    }
    if (notifications.snoozedUntil !== undefined) {
      const until = notifications.snoozedUntil;
      if (until !== null && (typeof until !== "string" || !Number.isFinite(Date.parse(until)))) {
        throw new Error("Settings snoozedUntil must be an ISO timestamp or null");
      }
      patch.notifications.snoozedUntil = until;
    }
    if (notifications.mutedProjectIds !== undefined) {
      if (!Array.isArray(notifications.mutedProjectIds) || notifications.mutedProjectIds.length > 500) {
        throw new Error("Settings notifications.mutedProjectIds must be an array of at most 500 ids");
      }
      patch.notifications.mutedProjectIds = [
        ...new Set(notifications.mutedProjectIds.map((id, index) => nonEmptyString(id, `Settings mutedProjectIds[${index}]`))),
      ];
    }
  }
  if (raw.files !== undefined) {
    const files = exactObject(raw.files, ["defaultOpenWith", "openWith", "unsupportedOpensWithOs", "compactFolders"], "Settings files");
    patch.files = {};
    if (files.defaultOpenWith !== undefined) {
      if (!isFileOpenTarget(files.defaultOpenWith)) throw new Error("Settings files.defaultOpenWith is invalid");
      patch.files.defaultOpenWith = files.defaultOpenWith;
    }
    if (files.openWith !== undefined) {
      if (typeof files.openWith !== "object" || files.openWith === null || Array.isArray(files.openWith)) {
        throw new Error("Settings files.openWith must be an object");
      }
      const openWith: Record<string, FileOpenTarget> = {};
      for (const [extension, target] of Object.entries(files.openWith)) {
        if (!/^[a-z0-9]{1,16}$/.test(extension) || (target !== "in-app" && target !== "os" && target !== "vscode")) {
          throw new Error(`Settings files.openWith entry ${extension} is invalid`);
        }
        openWith[extension] = target;
      }
      patch.files.openWith = openWith;
    }
    if (files.unsupportedOpensWithOs !== undefined) {
      patch.files.unsupportedOpensWithOs = booleanValue(files.unsupportedOpensWithOs, "Settings files.unsupportedOpensWithOs");
    }
    if (files.compactFolders !== undefined) {
      patch.files.compactFolders = booleanValue(files.compactFolders, "Settings files.compactFolders");
    }
  }
  if (raw.remote !== undefined) {
    const remote = exactObject(raw.remote, ["enabled", "port"], "Settings remote");
    patch.remote = {};
    if (remote.enabled !== undefined) patch.remote.enabled = booleanValue(remote.enabled, "Settings remote enabled");
    if (remote.port !== undefined) {
      const port = integer(remote.port, "Settings remote port");
      if (port < REMOTE_PORT_RANGE.min || port > REMOTE_PORT_RANGE.max) {
        throw new Error(`Settings remote port must be ${REMOTE_PORT_RANGE.min}–${REMOTE_PORT_RANGE.max}`);
      }
      patch.remote.port = port;
    }
  }
  if (raw.appearance !== undefined) {
    const appearance = exactObject(raw.appearance, ["theme", "effects", "density", "claudeTheme"], "Settings appearance");
    const next: NonNullable<AppSettingsPatch["appearance"]> = {};
    if (appearance.effects !== undefined) {
      if (appearance.effects !== "rich" && appearance.effects !== "balanced" && appearance.effects !== "minimal") throw new Error("Invalid visual effects preference");
      next.effects = appearance.effects;
    }
    if (appearance.density !== undefined) {
      if (appearance.density !== "comfortable" && appearance.density !== "compact") throw new Error("Invalid density preference");
      next.density = appearance.density;
    }
    if (appearance.theme !== undefined) {
      if (appearance.theme !== "dark" && appearance.theme !== "light" && appearance.theme !== "system") {
        throw new Error("Settings appearance.theme must be dark, light, or system");
      }
      next.theme = appearance.theme;
    }
    if (appearance.claudeTheme !== undefined) {
      if (typeof appearance.claudeTheme !== "boolean") throw new Error("Settings appearance.claudeTheme must be a boolean");
      next.claudeTheme = appearance.claudeTheme;
    }
    patch.appearance = next;
  }
  if (raw.fanOut !== undefined) {
    const fanOut = exactObject(raw.fanOut, ["templates"], "Settings fanOut");
    if (fanOut.templates !== undefined) {
      if (!Array.isArray(fanOut.templates) || fanOut.templates.length > MAX_FAN_OUT_TEMPLATES) {
        throw new Error(`Settings fanOut.templates must be an array of at most ${MAX_FAN_OUT_TEMPLATES}`);
      }
      patch.fanOut = {
        templates: fanOut.templates.map((item, index) => {
          const template = exactObject(item, ["name", "text"], `Settings fanOut.templates[${index}]`);
          const name = nonEmptyString(template.name, `Settings fanOut.templates[${index}].name`).trim();
          const text = nonEmptyString(template.text, `Settings fanOut.templates[${index}].text`);
          if (name.length > MAX_FAN_OUT_TEMPLATE_NAME_LENGTH || text.length > MAX_FAN_OUT_TEMPLATE_TEXT_LENGTH) {
            throw new Error(`Settings fanOut.templates[${index}] is too long`);
          }
          return { name, text };
        }),
      };
    }
  }
  if (raw.keybindings !== undefined) {
    if (typeof raw.keybindings !== "object" || raw.keybindings === null || Array.isArray(raw.keybindings)) {
      throw new Error("Settings keybindings must be an object");
    }
    const keybindings: Record<string, string | null> = {};
    for (const [actionId, accelerator] of Object.entries(raw.keybindings)) {
      if (accelerator !== null && (typeof accelerator !== "string" || accelerator.length === 0 || accelerator.length > 64)) {
        throw new Error(`Settings keybinding for ${actionId} must be a short string or null`);
      }
      keybindings[actionId] = accelerator as string | null;
    }
    patch.keybindings = keybindings;
  }
  if (raw.projects !== undefined) {
    // IPC는 엄격하다(exactObject·nonEmptyString) — 파서가 고쳐 주는 것(공백 정리, 잘못된 색
    // 순환 기본값)과 게이트웨이가 애초에 받아 주는 것은 다른 문제라, 여기서는 모양이 어긋나면
    // 바로 던지고 정규화는 하지 않는다.
    const projects = exactObject(raw.projects, ["categories", "defaultCategory", "folderTemplates"], "Settings projects");
    patch.projects = {};
    if (projects.categories !== undefined) {
      if (!Array.isArray(projects.categories)) throw new Error("Settings projects.categories must be an array");
      patch.projects.categories = projects.categories.map((item, index): ProjectCategorySetting => {
        const category = exactObject(item, ["name", "color", "code", "templateId"], `Settings projects.categories[${index}]`);
        const color = integer(category.color, `Settings projects.categories[${index}].color`);
        if (color < 1 || color > ACCENT_COLOR_COUNT) {
          throw new Error(`Settings projects.categories[${index}].color must be between 1 and ${ACCENT_COLOR_COUNT}`);
        }
        const name = nonEmptyString(category.name, `Settings projects.categories[${index}].name`);
        const result: ProjectCategorySetting = { name, color };
        if (category.code !== undefined) {
          if (typeof category.code !== "string" || !CATEGORY_CODE_PATTERN.test(category.code)) {
            throw new Error(`Settings projects.categories[${index}].code must be one uppercase letter`);
          }
          result.code = category.code;
        }
        if (category.templateId !== undefined) {
          if (typeof category.templateId !== "string" || !FOLDER_TEMPLATE_ID_PATTERN.test(category.templateId)) {
            throw new Error(`Settings projects.categories[${index}].templateId must be a template id`);
          }
          result.templateId = category.templateId;
        }
        return result;
      });
    }
    if (projects.folderTemplates !== undefined) {
      if (!Array.isArray(projects.folderTemplates) || projects.folderTemplates.length > MAX_FOLDER_TEMPLATES) {
        throw new Error(`Settings projects.folderTemplates must be an array of at most ${MAX_FOLDER_TEMPLATES}`);
      }
      patch.projects.folderTemplates = projects.folderTemplates.map((item, index): ProjectFolderTemplate => {
        const label = `Settings projects.folderTemplates[${index}]`;
        const template = exactObject(item, ["id", "name", "folders"], label);
        if (typeof template.id !== "string" || !FOLDER_TEMPLATE_ID_PATTERN.test(template.id)) {
          throw new Error(`${label}.id must be a template id`);
        }
        const name = nonEmptyString(template.name, `${label}.name`);
        if (name.length > MAX_FOLDER_TEMPLATE_NAME_LENGTH) throw new Error(`${label}.name is too long`);
        if (!Array.isArray(template.folders) || template.folders.length > MAX_FOLDER_TEMPLATE_ENTRIES) {
          throw new Error(`${label}.folders must be an array of at most ${MAX_FOLDER_TEMPLATE_ENTRIES}`);
        }
        const folders = template.folders.map((folder, at) => {
          if (typeof folder !== "string" || folderTemplatePathError(folder) !== null) {
            throw new Error(`${label}.folders[${at}] must be a relative folder path`);
          }
          return folder;
        });
        return { id: template.id, name, folders };
      });
    }
    if (projects.defaultCategory !== undefined) {
      patch.projects.defaultCategory = nonEmptyString(projects.defaultCategory, "Settings projects.defaultCategory");
    }
  }
  if (raw.pcRoots !== undefined) {
    const roots = exactObject(raw.pcRoots, [...PC_ROOT_KEYS], "Settings pcRoots");
    patch.pcRoots = {};
    for (const key of PC_ROOT_KEYS) {
      const root = roots[key];
      if (root === undefined) continue;
      if (root !== null && (typeof root !== "string" || root.trim().length === 0 || root.length > 1024)) {
        throw new Error(`Settings pcRoots.${key} must be a path or null`);
      }
      patch.pcRoots[key] = root === null ? null : root.trim();
    }
  }
  if (raw.pcClass !== undefined) {
    if (raw.pcClass !== null && !isPcClass(raw.pcClass)) throw new Error("Settings pcClass is invalid");
    patch.pcClass = raw.pcClass;
  }
  if (raw.handoff !== undefined) {
    const handoff = exactObject(raw.handoff, ["turnRecord", "publish", "pcName", "excludedWorkProjects"], "Settings handoff");
    patch.handoff = {};
    for (const key of ["turnRecord", "publish"] as const) {
      if (handoff[key] === undefined) continue;
      if (typeof handoff[key] !== "boolean") throw new Error(`Settings handoff.${key} must be a boolean`);
      patch.handoff[key] = handoff[key];
    }
    const pcName = handoff.pcName;
    if (pcName !== undefined) {
      // A blank name is accepted here; mergeSettingsPatch stores it as null.
      if (
        pcName !== null &&
        (typeof pcName !== "string" || pcName.trim().length > MAX_PC_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(pcName))
      ) {
        throw new Error(`Settings handoff.pcName must be null or a string of at most ${MAX_PC_NAME_LENGTH} characters without control characters`);
      }
      patch.handoff.pcName = pcName;
    }
    const excluded = handoff.excludedWorkProjects;
    if (excluded !== undefined) {
      if (
        !Array.isArray(excluded) ||
        excluded.length > MAX_EXCLUDED_WORK_PROJECTS ||
        excluded.some(
          (id) => typeof id !== "string" || id.length === 0 || id.length > MAX_EXCLUDED_WORK_PROJECT_ID_LENGTH,
        )
      ) {
        throw new Error(
          `Settings handoff.excludedWorkProjects must be at most ${MAX_EXCLUDED_WORK_PROJECTS} work project ids`,
        );
      }
      patch.handoff.excludedWorkProjects = [...excluded];
    }
  }
  return patch;
}

export function validatePullRequestQuery(value: unknown): PullRequestListQuery {
  const query = exactObject(value, ["state", "reviewRequested", "search", "cursor", "refresh"], "Pull request query");
  if (!["open", "merged", "closed", "all"].includes(String(query.state))) throw new Error("Pull request state is invalid");
  if (typeof query.reviewRequested !== "boolean" || typeof query.search !== "string") throw new Error("Pull request filters are invalid");
  if (query.cursor !== undefined && (!Number.isInteger(query.cursor) || (query.cursor as number) < 0)) throw new Error("Pull request cursor is invalid");
  if (query.refresh !== undefined && typeof query.refresh !== "boolean") throw new Error("Pull request refresh is invalid");
  return {
    state: query.state as PullRequestListQuery["state"], reviewRequested: query.reviewRequested, search: query.search,
    ...(query.cursor !== undefined ? { cursor: query.cursor as number } : {}),
    ...(query.refresh !== undefined ? { refresh: query.refresh } : {}),
  };
}

export function validateReviewFinishRequest(value: unknown): PullRequestReviewFinishRequest {
  const request = exactObject(value, ["allowUnverifiedReview", "discardChanges"], "Review finish request");
  if (typeof request.allowUnverifiedReview !== "boolean" || typeof request.discardChanges !== "boolean") {
    throw new Error("Review finish flags must be boolean");
  }
  return { allowUnverifiedReview: request.allowUnverifiedReview, discardChanges: request.discardChanges };
}

export function validateReviewAnnotationInput(value: unknown): PullRequestReviewAnnotationInput {
  const input = exactObject(value, ["id", "headSha", "path", "side", "line", "lineText", "body"], "Review annotation");
  if (input.id !== undefined) nonEmptyString(input.id, "Annotation id");
  if (input.side !== "LEFT" && input.side !== "RIGHT") throw new Error("Annotation side is invalid");
  if (typeof input.lineText !== "string" || typeof input.body !== "string") throw new Error("Annotation text must be strings");
  return {
    ...(input.id !== undefined ? { id: input.id as string } : {}),
    headSha: nonEmptyString(input.headSha, "Annotation head SHA"),
    path: nonEmptyString(input.path, "Annotation path"),
    side: input.side,
    line: positiveInteger(input.line, "Annotation line"),
    lineText: input.lineText,
    body: input.body,
  };
}

export function validateWorkspaceFileWriteOptions(value: unknown): WorkspaceFileWriteOptions | undefined {
  if (value === undefined) return undefined;
  const input = exactObject(value, ["expectedMtimeMs", "force"], "File write options");
  const result: WorkspaceFileWriteOptions = {};
  if (input.expectedMtimeMs !== undefined) {
    if (typeof input.expectedMtimeMs !== "number" || !Number.isFinite(input.expectedMtimeMs) || input.expectedMtimeMs < 0) {
      throw new Error("Expected mtime must be a non-negative finite number");
    }
    result.expectedMtimeMs = input.expectedMtimeMs;
  }
  if (input.force !== undefined) {
    result.force = booleanValue(input.force, "Force write");
  }
  return result;
}

export function externalUrl(value: unknown): string {
  const raw = nonEmptyString(value, "URL");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("URL is invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http(s) URLs may be opened");
  return url.toString();
}

export function selectedProject(registry: ProjectRegistryV1, projectId: string): SharedProject {
  const project = registry.projects[projectId];
  if (!project) throw new Error(`Project not found after update: ${projectId}`);
  return project;
}

export function projectForPath(registry: ProjectRegistryV1, rootPath: string): SharedProject {
  const project = Object.values(registry.projects).find(
    (candidate) => path.resolve(candidate.rootPath).toLocaleLowerCase("en-US") === path.resolve(rootPath).toLocaleLowerCase("en-US"),
  );
  if (!project) throw new Error(`Project not found after folder registration: ${rootPath}`);
  return project;
}
