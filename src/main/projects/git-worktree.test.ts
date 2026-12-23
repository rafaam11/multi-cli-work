// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addGitWorktree,
  deleteGitBranch,
  GitWorktreeError,
  normalizeWorkspacePath,
  parseGitWorktreePorcelain,
} from "./git-worktree";

describe("parseGitWorktreePorcelain", () => {
  it("parses nul-delimited paths, detached, lock and prune metadata", () => {
    const output = [
      "worktree C:/작업 공간/repo",
      "HEAD 0123456789abcdef0123456789abcdef01234567",
      "branch refs/heads/main",
      "",
      "worktree C:/작업 공간/repo-wt/분리",
      "HEAD abcdef0123456789abcdef0123456789abcdef01",
      "detached",
      "locked 다른 프로세스가 사용 중",
      "prunable gitdir file points to non-existent location",
      "",
    ].join("\0");

    expect(parseGitWorktreePorcelain(output)).toEqual([
      {
        path: "C:/작업 공간/repo",
        head: "0123456789abcdef0123456789abcdef01234567",
        branch: "main",
        detached: false,
        lockedReason: null,
        prunableReason: null,
      },
      {
        path: "C:/작업 공간/repo-wt/분리",
        head: "abcdef0123456789abcdef0123456789abcdef01",
        branch: null,
        detached: true,
        lockedReason: "다른 프로세스가 사용 중",
        prunableReason: "gitdir file points to non-existent location",
      },
    ]);
  });

  it("normalizes paths case-insensitively only on Windows", () => {
    expect(normalizeWorkspacePath("C:/Repo/Feature", "win32")).toBe(
      path.win32.resolve("C:/Repo/Feature").toLocaleLowerCase("en-US"),
    );
    expect(normalizeWorkspacePath("/Repo/Feature", "linux")).toBe(path.posix.resolve("/Repo/Feature"));
  });

  it("canonicalizes an existing native path before comparing it", () => {
    const input = path.join(process.env.RUNNER_TEMP ?? process.cwd(), ".");
    const canonical = fs.realpathSync.native(input);

    expect(normalizeWorkspacePath(input)).toBe(
      process.platform === "win32" ? canonical.toLocaleLowerCase("en-US") : canonical,
    );
  });
});

describe("addGitWorktree / deleteGitBranch", { timeout: 30_000 }, () => {
  let base: string;
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();

  beforeEach(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mcw-git-worktree-")));
    repo = path.join(base, "repo");
    fs.mkdirSync(repo);
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("commit", "--allow-empty", "-m", "initial");
  });

  afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));

  it("creates a new branch from HEAD in the worktree", async () => {
    const target = path.join(base, "wt");
    await addGitWorktree(repo, target, { branch: "mcw/one" });

    expect(git("rev-parse", "mcw/one")).toBe(git("rev-parse", "HEAD"));
    expect(execFileSync("git", ["-C", target, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("mcw/one");
  });

  it("throws GitWorktreeError when the branch already exists", async () => {
    git("branch", "mcw/one");
    const target = path.join(base, "wt");

    await expect(addGitWorktree(repo, target, { branch: "mcw/one" })).rejects.toBeInstanceOf(GitWorktreeError);
    expect(fs.existsSync(target)).toBe(false);
    expect(git("branch", "--list", "mcw/one")).not.toBe("");
  });

  it("creates a detached worktree at the given ref", async () => {
    git("update-ref", "refs/test/pinned", "HEAD");
    const target = path.join(base, "wt");
    await addGitWorktree(repo, target, { detachedAt: "refs/test/pinned" });

    expect(execFileSync("git", ["-C", target, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("");
    expect(git("branch", "--list")).toBe("* main");
  });

  it("deletes a branch and reports a missing one as GitWorktreeError", async () => {
    git("branch", "mcw/one");
    await deleteGitBranch(repo, "mcw/one");

    expect(git("branch", "--list", "mcw/one")).toBe("");
    await expect(deleteGitBranch(repo, "mcw/one")).rejects.toBeInstanceOf(GitWorktreeError);
  });
});
