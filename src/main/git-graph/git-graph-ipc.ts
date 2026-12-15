import { WORKING_TREE, type GitGraphDiffRequest, type GitGraphQuery, type GitGraphRange } from "../../shared/git-graph-types";
import type { IpcRegistrar } from "../ipc-gateways";
import { externalUrl } from "../ipc-validation";
import { parseGitGraphAction, parseSeenHead, runGitGraphAction } from "./git-graph-actions";
import { assertCommitHash, GitGraphError } from "./git-graph-git";
import { readChangedFiles, readCommitDetails, readFileDiff, readGitGraph, readTagDetails } from "./git-graph-read";
import type { GitGraphWindow, GitGraphWindowEvent, GitGraphWindows } from "./git-graph-windows";

const MAX_BRANCHES = 2_000;
const MAX_PATH_LENGTH = 4_096;
const MAX_CLIPBOARD_LENGTH = 1024 * 1024;

export interface GitGraphIpcOptions {
  windows: GitGraphWindows;
  /** 저장소를 바꾸는 일을 앱의 다른 기능(최신화·pull)과 차례대로 세운다. 못 얻으면 false. */
  withLock(rootPath: string, run: () => Promise<void>): Promise<boolean>;
  workingSessions(rootPath: string): string[];
  copyText(text: string): void;
  openExternal(url: string): Promise<void>;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new GitGraphError("요청이 올바르지 않습니다");
  return value as Record<string, unknown>;
}

function parseQuery(value: unknown): GitGraphQuery {
  const { count, branches, includeRemotes } = record(value);
  if (typeof count !== "number" || !Number.isFinite(count) || typeof includeRemotes !== "boolean") {
    throw new GitGraphError("요청이 올바르지 않습니다");
  }
  if (branches !== null && !(Array.isArray(branches) && branches.length <= MAX_BRANCHES && branches.every((name) => typeof name === "string"))) {
    throw new GitGraphError("요청이 올바르지 않습니다");
  }
  return { count, branches: branches as string[] | null, includeRemotes };
}

function parseRange(value: unknown): GitGraphRange {
  const { from, to } = record(value);
  if (from !== null) assertCommitHash(from);
  if (to !== WORKING_TREE) assertCommitHash(to);
  return { from, to: to as string };
}

function parsePath(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > MAX_PATH_LENGTH || value.includes("\0")) {
    throw new GitGraphError("파일 경로가 올바르지 않습니다");
  }
  return value;
}

function parseDiffRequest(value: unknown): GitGraphDiffRequest {
  const { path: filePath, oldPath } = record(value);
  return { ...parseRange(value), path: parsePath(filePath), ...(oldPath === undefined ? {} : { oldPath: parsePath(oldPath) }) };
}

function parseName(value: unknown): string {
  if (typeof value !== "string" || !/^[^\0-\x20~^:?*[\\]{1,255}$/.test(value)) throw new GitGraphError("이름이 올바르지 않습니다");
  return value;
}

/** Git Graph 창의 채널. 요청한 창을 보고 어느 저장소인지 정하므로, 화면은 폴더 경로를 보내지 않는다. */
export function registerGitGraphIpc(registrar: IpcRegistrar, options: GitGraphIpcOptions): void {
  const { windows } = options;
  const handle = (channel: string, listener: (entry: GitGraphWindow, ...args: unknown[]) => unknown) =>
    registrar.handle(`graph-window:${channel}`, (event, ...args) => listener(windows.owner(event as GitGraphWindowEvent), ...args));

  handle("get-context", (entry) => entry.context);
  handle("get-appearance", () => windows.appearance());
  handle("load", async (entry, query) => {
    const { root } = entry.context;
    const { snapshot, fingerprint } = await readGitGraph(root, parseQuery(query));
    if (entry.context.root === root) entry.watcher.saw(fingerprint);
    return snapshot;
  });
  handle("commit-details", (entry, hash) => {
    assertCommitHash(hash);
    return readCommitDetails(entry.context.root, hash);
  });
  handle("changed-files", (entry, range) => readChangedFiles(entry.context.root, parseRange(range)));
  handle("file-diff", (entry, request) => readFileDiff(entry.context.root, parseDiffRequest(request)));
  handle("tag-details", (entry, name) => readTagDetails(entry.context.root, parseName(name)));
  handle("run", async (entry, rawAction, rawHead) => {
    const action = parseGitGraphAction(rawAction);
    const head = parseSeenHead(rawHead);
    const { root } = entry.context;
    const ran = await options.withLock(root, () => runGitGraphAction(root, action, head));
    if (!ran) throw new GitGraphError("앱이 이 저장소에서 다른 Git 작업을 하고 있습니다. 잠시 뒤 다시 해 주세요");
  });
  handle("working-sessions", (entry) => options.workingSessions(entry.context.root));
  handle("copy-text", (_entry, text) => {
    if (typeof text !== "string" || text.length > MAX_CLIPBOARD_LENGTH) throw new GitGraphError("복사할 글이 올바르지 않습니다");
    options.copyText(text);
  });
  handle("open-external", (_entry, url) => options.openExternal(externalUrl(url)));
  handle("minimize", ({ window }) => window.minimize());
  handle("toggle-maximize", ({ window }) => (window.isMaximized() ? window.unmaximize() : window.maximize()));
  handle("close", ({ window }) => window.close());
  handle("get-window-state", ({ window }) => ({ maximized: window.isMaximized() }));
}
