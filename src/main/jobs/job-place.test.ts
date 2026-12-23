// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultWorktreePath } from "../projects/git-worktree";
import { readWorktreeRegistry } from "../projects/worktree-registry";
import { jobBranch, prepareJobPlace } from "./job-place";

const JOB_ID = "job-0123abcd";
const NOW = "2026-12-23T00:00:00.000Z";
const NOT_A_REPO = "코드 수정은 커밋이 있는 git 저장소에서만 할 수 있습니다";

let base: string;
let repo: string;
let jobsDir: string;
let registryPath: string;

const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const branches = () => git("branch", "--list", "mcw/*");
const entries = async () => Object.values((await readWorktreeRegistry({ registryPath })).worktrees);
const worktreeDir = () => defaultWorktreePath(repo, jobBranch(JOB_ID));

function initRepo(commit = true): void {
  fs.mkdirSync(repo);
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  git("config", "core.hooksPath", ".git/hooks");
  if (commit) {
    fs.writeFileSync(path.join(repo, ".gitignore"), "*.local\n");
    git("add", ".gitignore");
    git("commit", "-m", "initial");
  }
}

function writePostCheckoutHook(body: string): void {
  fs.writeFileSync(path.join(repo, ".git", "hooks", "post-checkout"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function prepare(kind: "research" | "artifact" | "code", id = JOB_ID, overrides: { worktreeRegistryPath?: string } = {}) {
  return prepareJobPlace(
    { id, kind, projectId: "project-1" },
    { projectRoot: repo, jobsDir, worktreeRegistryPath: registryPath, idFactory: () => "worktree-1", now: () => NOW, ...overrides },
  );
}

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mcw-job-place-")));
  repo = path.join(base, "repo");
  jobsDir = path.join(base, "jobs");
  registryPath = path.join(base, "worktrees.json");
});

afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));

describe("prepareJobPlace", { timeout: 30_000 }, () => {
  it("names the job branch", () => {
    expect(jobBranch(JOB_ID)).toBe("mcw/job-0123abcd");
  });

  it.each(["..", "../escape", "a/b", "a\\b", "", "a b"])("refuses the id %j before touching the disk", async (id) => {
    initRepo();
    for (const kind of ["research", "artifact", "code"] as const) {
      await expect(prepare(kind, id)).rejects.toThrow("job id");
    }
    expect(fs.readdirSync(base)).toEqual(["repo"]);
    expect(branches()).toBe("");
  });

  it("조사는 대상 폴더를 그대로 쓰고 undo해도 폴더가 남는다", async () => {
    fs.mkdirSync(repo);
    const place = await prepare("research");

    expect(place).toMatchObject({ cwd: repo, worktreeId: null });
    await place.undo();
    expect(fs.existsSync(repo)).toBe(true);
  });

  it("결과물은 작업 폴더를 만들고, 비어 있으면 undo가 지운다", async () => {
    const place = await prepare("artifact");

    expect(place).toMatchObject({ cwd: path.join(jobsDir, JOB_ID), worktreeId: null });
    expect(fs.statSync(place.cwd).isDirectory()).toBe(true);
    await place.undo();
    expect(fs.existsSync(place.cwd)).toBe(false);
  });

  it("결과물은 작업 폴더를 만들고, 파일이 생긴 뒤에는 undo해도 지우지 않는다", async () => {
    const place = await prepare("artifact");
    const file = path.join(place.cwd, "result.md");
    fs.writeFileSync(file, "result");

    await place.undo();
    expect(fs.readFileSync(file, "utf8")).toBe("result");
  });

  it("결과물 폴더가 이미 있으면 던지고 그대로 둔다", async () => {
    const existing = path.join(jobsDir, JOB_ID);
    fs.mkdirSync(existing, { recursive: true });

    await expect(prepare("artifact")).rejects.toMatchObject({ code: "EEXIST" });
    expect(fs.existsSync(existing)).toBe(true);
  });

  it("코드 수정은 mcw/<jobId> 브랜치의 worktree와 기록을 만든다", async () => {
    initRepo();
    const place = await prepare("code");

    expect(place).toMatchObject({ cwd: worktreeDir(), worktreeId: "worktree-1" });
    expect(execFileSync("git", ["-C", place.cwd, "branch", "--show-current"], { encoding: "utf8" }).trim()).toBe("mcw/job-0123abcd");
    expect(await entries()).toEqual([
      { id: "worktree-1", projectId: "project-1", path: place.cwd, branch: "mcw/job-0123abcd", createdAt: NOW, updatedAt: NOW },
    ]);
  });

  it("undo하면 worktree·기록·브랜치가 모두 없다", async () => {
    initRepo();
    const place = await prepare("code");

    await place.undo();
    expect(fs.existsSync(place.cwd)).toBe(false);
    expect(await entries()).toEqual([]);
    expect(branches()).toBe("");
    expect(git("worktree", "list")).not.toContain("repo-wt");
  });

  it.each([
    ["a new file", "note.txt"],
    ["a changed file", ".gitignore"],
    ["an ignored file", "secret.local"],
  ])("keeps folder, entry and branch when the worktree has %s", async (_label, name) => {
    initRepo();
    git("config", "status.showUntrackedFiles", "no");
    const place = await prepare("code");
    const file = path.join(place.cwd, name);
    fs.writeFileSync(file, "my work");

    await expect(place.undo()).rejects.toThrow("남겼습니다");
    expect(fs.readFileSync(file, "utf8")).toBe("my work");
    expect(await entries()).toHaveLength(1);
    expect(branches()).toContain("mcw/job-0123abcd");
  });

  it("keeps everything when the job branch has a new commit", async () => {
    initRepo();
    const place = await prepare("code");
    execFileSync("git", ["-C", place.cwd, "commit", "--allow-empty", "-m", "work"]);

    await expect(place.undo()).rejects.toThrow("남겼습니다");
    expect(fs.existsSync(place.cwd)).toBe(true);
    expect(await entries()).toHaveLength(1);
    expect(branches()).toContain("mcw/job-0123abcd");
  });

  it("keeps everything when a commit was made on a detached HEAD", async () => {
    initRepo();
    const place = await prepare("code");
    const inWorktree = (...args: string[]) => execFileSync("git", ["-C", place.cwd, ...args], { encoding: "utf8" }).trim();
    inWorktree("checkout", "--detach");
    inWorktree("commit", "--allow-empty", "-m", "detached work");
    const commit = inWorktree("rev-parse", "HEAD");

    await expect(place.undo()).rejects.toThrow("남겼습니다");
    expect(inWorktree("rev-parse", "HEAD")).toBe(commit);
    expect(await entries()).toHaveLength(1);
    expect(branches()).toContain("mcw/job-0123abcd");
  });

  it("keeps everything when the worktree HEAD cannot be read", async () => {
    initRepo();
    const place = await prepare("code");
    fs.rmSync(path.join(place.cwd, ".git"));

    await expect(place.undo()).rejects.toThrow("남겼습니다");
    expect(fs.existsSync(place.cwd)).toBe(true);
    expect(await entries()).toHaveLength(1);
    expect(branches()).toContain("mcw/job-0123abcd");
  });

  it("git 저장소가 아니면 던지고 기록이 남지 않는다", async () => {
    fs.mkdirSync(repo);

    await expect(prepare("code")).rejects.toThrow(NOT_A_REPO);
    expect(await entries()).toEqual([]);
    expect(fs.existsSync(worktreeDir())).toBe(false);
  });

  it("커밋이 없는 저장소면 던지고 브랜치·폴더가 남지 않는다", async () => {
    initRepo(false);

    await expect(prepare("code")).rejects.toThrow(NOT_A_REPO);
    expect(branches()).toBe("");
    expect(fs.existsSync(worktreeDir())).toBe(false);
    expect(await entries()).toEqual([]);
  });

  it("keeps git's own error for other failures", async () => {
    const error = await prepare("code").then(() => null, (reason: Error) => reason);

    expect(error).not.toBeNull();
    expect(error?.message).not.toContain(NOT_A_REPO);
  });

  it("throws on an existing branch and leaves it alone", async () => {
    initRepo();
    git("branch", "mcw/job-0123abcd");
    const tip = git("rev-parse", "mcw/job-0123abcd");

    await expect(prepare("code")).rejects.toThrow("mcw/job-0123abcd");
    expect(git("rev-parse", "mcw/job-0123abcd")).toBe(tip);
    expect(fs.existsSync(worktreeDir())).toBe(false);
    expect(await entries()).toEqual([]);
  });

  it("throws on an existing target folder and leaves it alone", async () => {
    initRepo();
    fs.mkdirSync(worktreeDir(), { recursive: true });

    await expect(prepare("code")).rejects.toThrow(worktreeDir());
    expect(fs.existsSync(worktreeDir())).toBe(true);
    expect(branches()).toBe("");
  });

  it("rolls back when git fails after creating the branch and folder", async () => {
    initRepo();
    writePostCheckoutHook("exit 1");

    await expect(prepare("code")).rejects.toThrow("git worktree add");
    expect(fs.existsSync(worktreeDir())).toBe(false);
    expect(branches()).toBe("");
    expect(await entries()).toEqual([]);
  });

  it("rolls back the worktree and branch when the entry cannot be written", async () => {
    initRepo();
    fs.writeFileSync(path.join(base, "blocker"), "");

    await expect(
      prepare("code", JOB_ID, { worktreeRegistryPath: path.join(base, "blocker", "worktrees.json") }),
    ).rejects.toThrow("blocker");
    expect(fs.existsSync(worktreeDir())).toBe(false);
    expect(branches()).toBe("");
  });

  it("throws the original error when the rollback has to keep the folder", async () => {
    initRepo();
    writePostCheckoutHook("echo made > made-by-hook.txt\nexit 1");

    await expect(prepare("code")).rejects.toThrow("git worktree add");
    expect(fs.existsSync(path.join(worktreeDir(), "made-by-hook.txt"))).toBe(true);
    expect(branches()).toContain("mcw/job-0123abcd");
  });
});
