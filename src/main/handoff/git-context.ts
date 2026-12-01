import type { GitChangedFile, GitContext } from "../../shared/handoff-types";
import { runReadOnlyGit } from "../projects/read-only-git";

const GIT_TIMEOUT_MS = 3_000;
const MAX_CHANGED_FILES = 50;

const STATUS_MAX_BUFFER = 16 * 1024 * 1024;

function git(
  cwd: string,
  args: string[],
  maxBuffer?: number,
): Promise<{ stdout: string; stderr: string }> {
  return runReadOnlyGit(["-C", cwd, ...args], { windowsHide: true, timeout: GIT_TIMEOUT_MS,
    ...(maxBuffer ? { maxBuffer } : {}),
  });
}

/** Drops user info (`user:token@`) from URL-style remotes; other forms (SCP style) pass through. */
export function stripUrlCredentials(remote: string): string {
  let url: URL;
  try {
    url = new URL(remote);
  } catch {
    return remote;
  }
  if (!url.username && !url.password) return remote;
  url.username = "";
  url.password = "";
  return url.toString();
}

/** Parses `status --porcelain=v1 -z`: `XY path\0`, with an extra `orig\0` entry after renames/copies. */
function parsePorcelain(stdout: string): GitChangedFile[] {
  const entries = stdout.split("\0");
  const files: GitChangedFile[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    files.push({ status, path: entry.slice(3) });
    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") i++;
  }
  return files;
}

function parseAheadBehind(stdout: string): { ahead: number; behind: number } | null {
  const [left, right] = stdout.trim().split(/\s+/).map(Number);
  if (!Number.isInteger(left) || !Number.isInteger(right)) return null;
  return { behind: left, ahead: right };
}

/** Never throws. Returns null when branch or head cannot be read (not a repository, missing folder). */
export async function readGitContext(cwd: string): Promise<GitContext | null> {
  // `git -C ""` keeps the process cwd, which would describe the app's own repository.
  if (!cwd.trim()) return null;
  const [branch, head, status, counts, remote] = await Promise.allSettled([
    git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(cwd, ["rev-parse", "HEAD"]),
    // No optional locks: the agent in this repo may be running its own add/commit.
    git(
      cwd,
      ["--no-optional-locks", "-c", "core.quotepath=false", "status", "--porcelain=v1", "-z"],
      STATUS_MAX_BUFFER,
    ),
    git(cwd, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]),
    git(cwd, ["remote", "get-url", "origin"]),
  ]);
  if (branch.status !== "fulfilled" || head.status !== "fulfilled") return null;

  // A failed status is unknown, not "no changes".
  const changed = status.status === "fulfilled" ? parsePorcelain(status.value.stdout) : null;
  const aheadBehind = counts.status === "fulfilled" ? parseAheadBehind(counts.value.stdout) : null;
  const remoteUrl = remote.status === "fulfilled" ? remote.value.stdout.trim() : "";

  return {
    branch: branch.value.stdout.trim(),
    head: head.value.stdout.trim(),
    changedFiles: changed ? changed.slice(0, MAX_CHANGED_FILES) : null,
    changedCount: changed ? changed.length : null,
    ahead: aheadBehind?.ahead ?? null,
    behind: aheadBehind?.behind ?? null,
    remote: remoteUrl ? stripUrlCredentials(remoteUrl) : null,
  };
}
