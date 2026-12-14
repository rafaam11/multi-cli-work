// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRemoteFixture, type RemoteFixture } from "../repo-sync/engine/test-fixtures";
import { pullBaseBranch, readBasePullTarget } from "./base-pull";

// 실제 git을 여러 번 부른다. 전체 스위트가 병렬로 돌 때 5초 기본값을 넘긴다.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let fx: RemoteFixture;

const pull = (repo = fx.work) =>
  pullBaseBranch(repo, {
    withLock: async (_repoPath, run) => {
      await run();
      return true;
    },
  });

/** other에서 브랜치를 만들어 push한다. */
function pushBranch(name: string, file: string, content: string): void {
  fx.git(fx.other, "switch", "-q", "-c", name);
  fx.commit(fx.other, file, content);
  fx.git(fx.other, "push", "-q", "-u", "origin", name);
  fx.git(fx.other, "switch", "-q", "main");
}

const read = (file: string) => fs.readFileSync(path.join(fx.work, file), "utf8");
const write = (file: string, content: string) => fs.writeFileSync(path.join(fx.work, file), content);
const mergeInProgress = () => fs.existsSync(path.join(fx.work, ".git", "MERGE_HEAD"));

beforeEach(() => {
  fx = createRemoteFixture();
  // merge 커밋은 코드가 직접 만든다. CI에는 전역 git 사용자 정보가 없다.
  fx.git(fx.work, "config", "user.name", "t");
  fx.git(fx.work, "config", "user.email", "t@t");
  // 이 PC의 전역 autocrlf가 체크아웃한 파일의 줄바꿈을 바꾸지 않게 한다.
  fx.git(fx.work, "config", "core.autocrlf", "false");
});
afterEach(() => fx.cleanup());

describe("readBasePullTarget", () => {
  it("picks the branch the folder is on when that is dev or main, even if the other one exists", async () => {
    pushBranch("dev", "dev.txt", "dev\n");
    fx.git(fx.work, "fetch", "-q");
    expect(await readBasePullTarget(fx.work)).toEqual({ branch: "main", base: "main", remote: "origin" });
    fx.git(fx.work, "switch", "-q", "dev");
    expect(await readBasePullTarget(fx.work)).toEqual({ branch: "dev", base: "dev", remote: "origin" });
  });

  it("picks dev before main on a work branch, and main when there is no dev", async () => {
    fx.git(fx.work, "switch", "-q", "-c", "feature/x");
    expect(await readBasePullTarget(fx.work)).toEqual({ branch: "feature/x", base: "main", remote: "origin" });
    pushBranch("dev", "dev.txt", "dev\n");
    fx.git(fx.work, "fetch", "-q");
    expect(await readBasePullTarget(fx.work)).toEqual({ branch: "feature/x", base: "dev", remote: "origin" });
  });

  it("falls back to master for a repo without dev or main", async () => {
    fx.git(fx.work, "push", "-q", "origin", "main:master");
    fx.git(fx.work, "update-ref", "-d", "refs/remotes/origin/main");
    fx.git(fx.work, "switch", "-q", "-c", "feature/x");
    expect(await readBasePullTarget(fx.work)).toEqual({ branch: "feature/x", base: "master", remote: "origin" });
  });

  it("does not offer dev on a main that is not on the remote", async () => {
    pushBranch("dev", "dev.txt", "dev\n");
    fx.git(fx.work, "fetch", "-q");
    fx.git(fx.work, "update-ref", "-d", "refs/remotes/origin/main");
    expect(await readBasePullTarget(fx.work)).toBeNull();
  });

  it("uses the remote the branch tracks when there are several", async () => {
    fx.git(fx.work, "remote", "rename", "origin", "company");
    fx.git(fx.work, "remote", "add", "origin", fx.origin);
    expect(await readBasePullTarget(fx.work)).toEqual({ branch: "main", base: "main", remote: "company" });
  });

  it("returns null without a remote, on a detached HEAD, and outside a repo", async () => {
    fx.git(fx.work, "switch", "-q", "--detach", "main");
    expect(await readBasePullTarget(fx.work)).toBeNull();
    fx.git(fx.work, "switch", "-q", "main");
    fx.git(fx.work, "remote", "remove", "origin");
    expect(await readBasePullTarget(fx.work)).toBeNull();
    expect(await readBasePullTarget(fx.root)).toBeNull();
  });
});

describe("pullBaseBranch on dev or main", () => {
  it("fast-forwards to what another PC pushed", async () => {
    fx.pushFromOther(2);
    expect(await pull()).toMatchObject({ status: "updated", commits: 2, target: { branch: "main", base: "main" } });
    expect(fx.head(fx.work)).toBe(fx.head(fx.other));
  });

  it("says it is up to date when nothing is new", async () => {
    expect(await pull()).toMatchObject({ status: "up-to-date" });
  });

  it("keeps uncommitted edits that the incoming commits do not touch", async () => {
    fx.pushFromOther(1);
    write("README.md", "mine\n");
    expect(await pull()).toMatchObject({ status: "updated", commits: 1 });
    expect(read("README.md")).toBe("mine\n");
    expect(read("other-1.txt")).toBe("1\n");
  });

  it("stops without touching anything when an uncommitted edit overlaps", async () => {
    fx.commit(fx.other, "README.md", "theirs\n");
    fx.git(fx.other, "push", "-q");
    write("README.md", "mine\n");
    const before = fx.head(fx.work);
    expect(await pull()).toMatchObject({ status: "skipped", reason: "overlap", files: ["README.md"] });
    expect(fx.head(fx.work)).toBe(before);
    expect(read("README.md")).toBe("mine\n");
  });

  it("stops without touching anything when an untracked file would be overwritten", async () => {
    fx.commit(fx.other, "clash.txt", "theirs\n");
    fx.git(fx.other, "push", "-q");
    write("clash.txt", "mine\n");
    expect(await pull()).toMatchObject({ status: "skipped", reason: "overlap", files: ["clash.txt"] });
    expect(read("clash.txt")).toBe("mine\n");
  });

  it("names an overlapping file with a Korean name as it is written", async () => {
    fx.commit(fx.other, "메모.md", "theirs\n");
    fx.git(fx.other, "push", "-q");
    write("메모.md", "mine\n");
    expect(await pull()).toMatchObject({ status: "skipped", reason: "overlap", files: ["메모.md"] });
  });

  it("does not make a merge commit on main when it has diverged", async () => {
    fx.pushFromOther(1);
    fx.commit(fx.work, "local.txt", "x\n");
    const before = fx.head(fx.work);
    expect(await pull()).toMatchObject({ status: "skipped", reason: "diverged", ahead: 1, behind: 1 });
    expect(fx.head(fx.work)).toBe(before);
  });
});

describe("pullBaseBranch on a work branch", () => {
  beforeEach(() => {
    fx.git(fx.work, "switch", "-q", "-c", "feature/x");
  });

  it("fast-forwards when the branch has no commits of its own", async () => {
    fx.pushFromOther(1);
    expect(await pull()).toMatchObject({ status: "updated", commits: 1, target: { branch: "feature/x", base: "main" } });
    expect(fx.head(fx.work)).toBe(fx.head(fx.other));
  });

  it("merges the latest base into the branch, and stays on the branch", async () => {
    fx.commit(fx.work, "mine.txt", "mine\n");
    fx.pushFromOther(2);
    expect(await pull()).toMatchObject({ status: "merged", commits: 2, target: { branch: "feature/x", base: "main" } });
    expect(fx.git(fx.work, "branch", "--show-current").trim()).toBe("feature/x");
    expect(fx.git(fx.work, "rev-list", "--parents", "-1", "HEAD").trim().split(" ")).toHaveLength(3);
    expect(read("mine.txt")).toBe("mine\n");
    expect(read("other-2.txt")).toBe("2\n");
  });

  it("takes a dev that only appeared on the remote after the last fetch", async () => {
    pushBranch("dev", "dev.txt", "dev\n");
    expect(await pull()).toMatchObject({ status: "updated", target: { base: "dev" } });
    expect(read("dev.txt")).toBe("dev\n");
  });

  it("reports the conflicting files and leaves the working tree alone", async () => {
    fx.commit(fx.work, "README.md", "mine\n");
    fx.commit(fx.other, "README.md", "theirs\n");
    fx.git(fx.other, "push", "-q");
    const before = fx.head(fx.work);
    const touched = fs.statSync(path.join(fx.work, "README.md")).mtimeMs;
    expect(await pull()).toMatchObject({ status: "skipped", reason: "conflict", files: ["README.md"] });
    // merge를 해 보고 되돌렸다면 내용은 같아도 파일을 다시 쓴 흔적이 남는다.
    expect(fs.statSync(path.join(fx.work, "README.md")).mtimeMs).toBe(touched);
    expect(fx.head(fx.work)).toBe(before);
    expect(read("README.md")).toBe("mine\n");
    expect(mergeInProgress()).toBe(false);
  });

  it("rolls a merge back when it fails after it started", async () => {
    fx.commit(fx.work, "mine.txt", "mine\n");
    fx.pushFromOther(1);
    const hooks = path.join(fx.root, "hooks");
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, "pre-merge-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    fx.git(fx.work, "config", "core.hooksPath", hooks.replace(/\\/g, "/"));
    const before = fx.head(fx.work);
    expect(await pull()).toMatchObject({ status: "failed", failKind: "git" });
    expect(fx.head(fx.work)).toBe(before);
    expect(mergeInProgress()).toBe(false);
    expect(fs.existsSync(path.join(fx.work, "other-1.txt"))).toBe(false);
  });

  it("asks for a commit first when a merge is needed and there are uncommitted edits", async () => {
    fx.commit(fx.work, "mine.txt", "mine\n");
    fx.pushFromOther(1);
    write("README.md", "editing\n");
    const before = fx.head(fx.work);
    expect(await pull()).toMatchObject({ status: "skipped", reason: "dirty" });
    expect(fx.head(fx.work)).toBe(before);
    expect(read("README.md")).toBe("editing\n");
  });
});

describe("pullBaseBranch guards", () => {
  it("does not start while a merge is already in progress", async () => {
    fx.pushFromOther(1);
    fs.writeFileSync(path.join(fx.work, ".git", "MERGE_HEAD"), `${fx.head(fx.work)}\n`);
    expect(await pull()).toMatchObject({ status: "skipped", reason: "in-progress-op" });
  });

  it("reports a remote it cannot reach", async () => {
    fx.git(fx.work, "remote", "set-url", "origin", path.join(fx.root, "gone.git"));
    expect(await pull()).toMatchObject({ status: "failed", failKind: "network" });
  });

  it("skips a folder that is not a repo and a repo with nothing to pull from", async () => {
    expect(await pull(fx.root)).toMatchObject({ status: "skipped", reason: "not-a-repo", target: null });
    fx.git(fx.work, "remote", "remove", "origin");
    expect(await pull()).toMatchObject({ status: "skipped", reason: "no-base", target: null });
  });

  it("gives up when another update holds the repo", async () => {
    fx.pushFromOther(1);
    const before = fx.head(fx.work);
    expect(await pullBaseBranch(fx.work, { withLock: async () => false })).toMatchObject({
      status: "failed",
      failKind: "timeout",
    });
    expect(fx.head(fx.work)).toBe(before);
  });
});
