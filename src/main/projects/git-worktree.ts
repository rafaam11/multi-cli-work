import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { countChangedFiles } from "./git-status";
import { runReadOnlyGit } from "./read-only-git";

const execFileAsync = promisify(execFile);

const REMOVE_TIMEOUT_MS = 30_000;
const STATUS_TIMEOUT_MS = 5_000;
// A checkout of a large repository takes far longer than a query.
const ADD_TIMEOUT_MS = 60_000;

export interface ParsedGitWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  lockedReason: string | null;
  prunableReason: string | null;
}

export function normalizeWorkspacePath(input: string, platform: NodeJS.Platform = process.platform): string {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  let resolved = pathApi.resolve(input);
  // Git for Windows may expand an 8.3 temp-directory alias (RUNNER~1) to its long form in
  // `worktree list`. Resolve existing native paths first so registry, project and Git paths share
  // the same identity. Missing/prunable paths intentionally fall back to lexical normalization.
  if (platform === process.platform) {
    try {
      resolved = fs.realpathSync.native(resolved);
    } catch {
      // The path can legitimately be missing while stale worktree metadata is still displayed.
    }
  }
  const normalized = pathApi.normalize(resolved);
  return platform === "win32" ? normalized.toLocaleLowerCase("en-US") : normalized;
}

/** Parses `git worktree list --porcelain -z` without ever splitting path values on whitespace. */
export function parseGitWorktreePorcelain(output: string): ParsedGitWorktree[] {
  const result: ParsedGitWorktree[] = [];
  let current: ParsedGitWorktree | null = null;
  const finish = () => {
    if (current) result.push(current);
    current = null;
  };
  for (const token of output.split("\0")) {
    if (!token) {
      finish();
      continue;
    }
    if (token.startsWith("worktree ")) {
      finish();
      current = {
        path: token.slice("worktree ".length),
        head: null,
        branch: null,
        detached: false,
        lockedReason: null,
        prunableReason: null,
      };
    } else if (current && token.startsWith("HEAD ")) current.head = token.slice(5);
    else if (current && token.startsWith("branch refs/heads/")) current.branch = token.slice("branch refs/heads/".length);
    else if (current && token === "detached") current.detached = true;
    else if (current && (token === "locked" || token.startsWith("locked "))) {
      current.lockedReason = token.slice("locked".length).trim() || "locked";
    } else if (current && (token === "prunable" || token.startsWith("prunable "))) {
      current.prunableReason = token.slice("prunable".length).trim() || "prunable";
    }
  }
  finish();
  return result;
}

export class GitWorktreeError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GitWorktreeError";
  }
}

function gitFailure(action: string, error: unknown): GitWorktreeError {
  const stderr = (error as { stderr?: string }).stderr?.trim();
  return new GitWorktreeError(stderr ? `${action}: ${stderr}` : `${action} failed`, { cause: error });
}

/** `<repo>/../<repo name>-wt/<branch slug>` — outside the repo, so agents never crawl their own
 *  sibling worktrees and `.gitignore` stays untouched. */
export function defaultWorktreePath(projectRootPath: string, branch: string): string {
  const slug = branch.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "worktree";
  return path.join(path.dirname(projectRootPath), `${path.basename(projectRootPath)}-wt`, slug);
}

export async function listGitWorktrees(repoRootPath: string): Promise<ParsedGitWorktree[]> {
  try {
    const result = await runReadOnlyGit(["-C", repoRootPath, "worktree", "list", "--porcelain", "-z"], {
      windowsHide: true,
      timeout: STATUS_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    return parseGitWorktreePorcelain(result.stdout).map((item) => ({ ...item, path: path.resolve(item.path) }));
  } catch (error) {
    throw gitFailure("git worktree list", error);
  }
}

export async function gitCommonDir(rootPath: string): Promise<string> {
  try {
    const result = await runReadOnlyGit(["-C", rootPath, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      windowsHide: true,
      timeout: STATUS_TIMEOUT_MS,
    });
    return path.resolve(result.stdout.trim());
  } catch (error) {
    throw gitFailure("git rev-parse --git-common-dir", error);
  }
}

export type NewWorktreeRef = { branch: string } | { detachedAt: string };

/** branch는 repoRootPath의 HEAD에서 새로 만든다. 이미 있으면 GitWorktreeError. */
export async function addGitWorktree(repoRootPath: string, worktreePath: string, ref: NewWorktreeRef): Promise<void> {
  const target = "branch" in ref ? ["-b", ref.branch, worktreePath, "HEAD"] : ["--detach", worktreePath, ref.detachedAt];
  try {
    await execFileAsync("git", ["-C", repoRootPath, "worktree", "add", ...target], {
      windowsHide: true,
      timeout: ADD_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    throw gitFailure("git worktree add", error);
  }
}

/** 방금 만든 브랜치를 되돌릴 때만 쓴다. `git branch -D`. */
export async function deleteGitBranch(repoRootPath: string, branch: string): Promise<void> {
  try {
    await execFileAsync("git", ["-C", repoRootPath, "branch", "-D", branch], {
      windowsHide: true,
      timeout: REMOVE_TIMEOUT_MS,
    });
  } catch (error) {
    throw gitFailure("git branch -D", error);
  }
}

export async function removeGitWorktree(repoRootPath: string, worktreePath: string, force: boolean): Promise<void> {
  try {
    await execFileAsync(
      "git",
      ["-C", repoRootPath, "worktree", "remove", ...(force ? ["--force"] : []), worktreePath],
      { windowsHide: true, timeout: REMOVE_TIMEOUT_MS },
    );
  } catch (error) {
    throw gitFailure("git worktree remove", error);
  }
}

/** How many files stand uncommitted in the worktree — the gate the remove flow checks before
 *  touching anything. An unreadable status is not evidence that the worktree is clean. */
export async function worktreeChangedFileCount(worktreePath: string): Promise<number> {
  try {
    const result = await runReadOnlyGit(["-C", worktreePath, "status", "--porcelain"], {
      windowsHide: true,
      timeout: STATUS_TIMEOUT_MS,
    });
    return countChangedFiles(result.stdout);
  } catch (error) {
    throw gitFailure("git status", error);
  }
}
