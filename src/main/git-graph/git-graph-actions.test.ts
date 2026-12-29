// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitGraphAction } from "../../shared/git-graph-types";
import { parseGitGraphAction, parseSeenHead, runGitGraphAction } from "./git-graph-actions";
import { readHead, readOperation } from "./git-graph-read";
import { TestRepo } from "./test-repo";

// 실제 git을 여러 번 띄운다. 느린 러너에서는 한 시험이 기본 5초를 넘긴다(v1.93.0 릴리스 빌드에서 실패).
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const HASH = "a".repeat(40);

describe("parseGitGraphAction", () => {
  it("keeps only the fields the action takes", () => {
    expect(parseGitGraphAction({ type: "reset", hash: HASH, mode: "hard", cwd: "C:/elsewhere" })).toEqual({ type: "reset", hash: HASH, mode: "hard" });
    expect(parseGitGraphAction({ type: "fetch" })).toEqual({ type: "fetch" });
  });

  it.each([
    [null],
    [{ type: "gc" }],
    [{ type: "constructor" }],
    [{ type: "reset", hash: HASH, mode: "keep" }],
    [{ type: "reset", hash: "HEAD~1", mode: "hard" }],
    [{ type: "checkout-branch", branch: "--orphan" }],
    [{ type: "merge", ref: "main", noFastForward: false, squash: false }],
    [{ type: "rebase", onto: "--exec=calc" }],
    [{ type: "push-branch", branch: "main", remote: "--receive-pack=x", force: false }],
    [{ type: "cherry-pick", hash: HASH, mainline: 0, noCommit: false }],
    [{ type: "create-branch", hash: HASH, name: "x", checkout: "yes" }],
    [{ type: "create-tag", hash: HASH, name: "v1", message: "" }],
  ])("refuses %j", (value) => {
    expect(() => parseGitGraphAction(value)).toThrow();
  });

  it("reads the HEAD the screen was showing", () => {
    expect(parseSeenHead(null)).toBeNull();
    expect(parseSeenHead({ hash: HASH, branch: null, extra: 1 })).toEqual({ hash: HASH, branch: null });
    expect(() => parseSeenHead({ hash: "HEAD", branch: "main" })).toThrow();
  });
});

describe("runGitGraphAction", () => {
  let repo: TestRepo;
  beforeEach(async () => { repo = await TestRepo.create(); });
  afterEach(() => repo.remove());

  /** 화면이 최신일 때의 실행. */
  const run = async (action: GitGraphAction) => runGitGraphAction(repo.root, parseGitGraphAction(action), await readHead(repo.root));
  const branch = () => repo.git("branch", "--show-current");
  const subjects = async () => (await repo.git("log", "--format=%s")).split("\n");

  it("creates, switches, renames and deletes branches", async () => {
    const hash = await repo.commit("a.txt", "a", "root");
    await run({ type: "create-branch", hash, name: "feature/한글", checkout: true });
    expect(await branch()).toBe("feature/한글");
    await run({ type: "rename-branch", branch: "feature/한글", name: "feature/two" });
    const tip = await repo.commit("b.txt", "b", "unmerged");
    await run({ type: "checkout-branch", branch: "main" });
    await expect(run({ type: "delete-branch", branch: "feature/two", hash, force: true })).rejects.toThrow(/새 커밋이 생겨/);
    await expect(run({ type: "delete-branch", branch: "feature/two", hash: tip, force: false })).rejects.toThrow(/not fully merged/);
    await run({ type: "delete-branch", branch: "feature/two", hash: tip, force: true });
    expect(await repo.git("branch", "--format=%(refname:short)")).toBe("main");
    await expect(run({ type: "create-branch", hash, name: "bad..name", checkout: false })).rejects.toThrow(/쓸 수 없는 이름/);
  });

  it("checks out a commit and a tag's commit without a branch", async () => {
    const first = await repo.commit("a.txt", "a", "root");
    await repo.commit("b.txt", "b", "second");
    await run({ type: "checkout-commit", hash: first });
    expect(await readHead(repo.root)).toEqual({ hash: first, branch: null });
  });

  it("refuses to move HEAD when another session committed or switched since the screen was drawn", async () => {
    const seen = await repo.commit("a.txt", "a", "root");
    await repo.commit("b.txt", "b", "someone else's work");
    const reset = parseGitGraphAction({ type: "reset", hash: seen, mode: "hard" });
    await expect(runGitGraphAction(repo.root, reset, { hash: seen, branch: "main" })).rejects.toThrow(/그새/);
    expect(await subjects()).toEqual(["someone else's work", "root"]);

    await repo.git("switch", "-c", "same-commit");
    await expect(runGitGraphAction(repo.root, reset, { hash: await repo.head(), branch: "main" })).rejects.toThrow(/그새/);
  });

  it("merges with git's usual message, and keeps a merge commit when asked", async () => {
    await repo.commit("a.txt", "a", "root");
    await repo.git("switch", "-c", "side");
    await repo.commit("b.txt", "b", "side work");
    await repo.git("switch", "main");
    await run({ type: "merge", ref: "refs/heads/side", noFastForward: true, squash: false });
    expect((await subjects())[0]).toBe("Merge branch 'side'");
    expect((await repo.git("rev-list", "--parents", "-1", "HEAD")).split(" ")).toHaveLength(3);
  });

  it("squashes a branch into staged changes without committing", async () => {
    await repo.commit("a.txt", "a", "root");
    await repo.git("switch", "-c", "side");
    await repo.commit("b.txt", "b", "side work");
    await repo.git("switch", "main");
    await run({ type: "merge", ref: "refs/heads/side", noFastForward: false, squash: true });
    expect(await subjects()).toEqual(["root"]);
    expect(await repo.git("diff", "--cached", "--name-only")).toBe("b.txt");
  });

  it("rebases the current branch", async () => {
    await repo.commit("a.txt", "a", "root");
    await repo.git("switch", "-c", "side");
    await repo.commit("b.txt", "b", "side work");
    await repo.git("switch", "main");
    await repo.commit("c.txt", "c", "main work");
    await repo.git("switch", "side");
    await run({ type: "rebase", onto: "refs/heads/main" });
    expect(await subjects()).toEqual(["side work", "main work", "root"]);
  });

  it("names the conflicting files, leaves the operation open and aborts it", async () => {
    await repo.commit("same.txt", "base\n", "root");
    await repo.git("switch", "-c", "side");
    const picked = await repo.commit("same.txt", "side\n", "side change");
    await repo.git("switch", "main");
    const before = await repo.commit("same.txt", "main\n", "main change");
    const attempts: Array<[GitGraphAction, "merge" | "cherry-pick" | "rebase"]> = [
      [{ type: "merge", ref: "refs/heads/side", noFastForward: false, squash: false }, "merge"],
      [{ type: "cherry-pick", hash: picked, mainline: null, noCommit: false }, "cherry-pick"],
      [{ type: "rebase", onto: "refs/heads/side" }, "rebase"],
    ];
    for (const [action, operation] of attempts) {
      await expect(run(action)).rejects.toThrow(new RegExp(`${operation}\\): same.txt`));
      expect(await readOperation(repo.root)).toBe(operation);
      await run({ type: "abort", operation });
      expect(await readOperation(repo.root)).toBeNull();
      expect(await readHead(repo.root)).toEqual({ hash: before, branch: "main" });
    }
    await expect(run({ type: "abort", operation: "merge" })).rejects.toThrow(/이미 끝났습니다/);
  });

  it("cherry-picks, with and without a commit, and reverts a merge against its first parent", async () => {
    await repo.commit("a.txt", "a", "root");
    await repo.git("switch", "-c", "side");
    const picked = await repo.commit("b.txt", "b", "side work");
    await repo.git("switch", "main");
    await run({ type: "cherry-pick", hash: picked, mainline: null, noCommit: true });
    expect(await repo.git("diff", "--cached", "--name-only")).toBe("b.txt");
    await repo.git("reset", "--hard");
    await run({ type: "cherry-pick", hash: picked, mainline: null, noCommit: false });
    expect((await subjects())[0]).toBe("side work");
    await repo.git("reset", "--hard", "HEAD~1");
    await repo.git("merge", "--no-ff", "side", "-m", "merge side");
    await run({ type: "revert", hash: await repo.head(), mainline: 1 });
    expect((await subjects())[0]).toBe('Revert "merge side"');
    await expect(repo.read("b.txt")).rejects.toThrow();
  });

  it("resets softly, mixed and hard", async () => {
    const first = await repo.commit("a.txt", "a", "root");
    const second = await repo.commit("a.txt", "b", "second");
    const states: Array<["soft" | "mixed" | "hard", string]> = [["soft", "M  a.txt"], ["mixed", "M a.txt"], ["hard", ""]];
    for (const [mode, status] of states) {
      await repo.git("reset", "--hard", second);
      await run({ type: "reset", hash: first, mode });
      expect(await repo.head()).toBe(first);
      expect(await repo.git("status", "--porcelain")).toBe(status);
    }
  });

  it("drops one commit, also when it is the latest, and refuses shapes a rebase would flatten", async () => {
    const root = await repo.commit("a.txt", "a", "root");
    const middle = await repo.commit("b.txt", "b", "middle");
    await repo.commit("c.txt", "c", "last");
    await run({ type: "drop", hash: middle });
    expect(await subjects()).toEqual(["last", "root"]);
    await run({ type: "drop", hash: await repo.head() });
    expect(await subjects()).toEqual(["root"]);
    expect(await branch()).toBe("main");

    await expect(run({ type: "drop", hash: root })).rejects.toThrow(/최초 커밋/);
    await expect(run({ type: "drop", hash: middle })).rejects.toThrow(/현재 브랜치/);
    const early = await repo.commit("d.txt", "d", "early");
    await repo.git("switch", "-c", "side");
    await repo.commit("e.txt", "e", "side work");
    await repo.git("switch", "main");
    await repo.git("merge", "--no-ff", "side", "-m", "merge side");
    await expect(run({ type: "drop", hash: early })).rejects.toThrow(/merge 커밋이 있어/);
  });

  it("creates plain and annotated tags and deletes them", async () => {
    const hash = await repo.commit("a.txt", "a", "root");
    await run({ type: "create-tag", hash, name: "plain", message: null });
    await run({ type: "create-tag", hash, name: "v1", message: "첫 배포" });
    expect(await repo.git("cat-file", "-t", "plain")).toBe("commit");
    expect(await repo.git("cat-file", "-t", "v1")).toBe("tag");
    await run({ type: "delete-tag", tag: "plain", remote: null });
    expect(await repo.git("tag")).toBe("v1");
  });

  it("finds a stash by hash after another one was pushed on top", async () => {
    await repo.commit("a.txt", "a", "root");
    await repo.write("a.txt", "first");
    await run({ type: "stash-save", message: "첫째", includeUntracked: false });
    const wanted = await repo.git("rev-parse", "stash@{0}");
    await repo.write("new.txt", "second");
    await run({ type: "stash-save", message: "", includeUntracked: true });
    await run({ type: "stash-pop", hash: wanted });
    expect(await repo.read("a.txt")).toBe("first");
    expect((await repo.git("stash", "list")).split("\n")).toHaveLength(1);
    await expect(run({ type: "stash-drop", hash: wanted })).rejects.toThrow(/이미 없어졌습니다/);

    await run({ type: "discard-changes" });
    const other = await repo.git("rev-parse", "stash@{0}");
    await run({ type: "stash-apply", hash: other });
    expect(await repo.read("new.txt")).toBe("second");
    await run({ type: "clean-untracked" });
    await run({ type: "stash-branch", hash: other, name: "from-stash" });
    expect(await branch()).toBe("from-stash");
    expect(await repo.git("stash", "list")).toBe("");
  });

  it("discards tracked edits and cleans untracked files separately", async () => {
    await repo.commit("a.txt", "a", "root");
    await repo.write("a.txt", "edited");
    await repo.write("dir/new.txt", "new");
    await run({ type: "discard-changes" });
    expect(await repo.read("a.txt")).toBe("a");
    expect(await repo.read("dir/new.txt")).toBe("new");
    await run({ type: "clean-untracked" });
    await expect(repo.read("dir/new.txt")).rejects.toThrow();
  });

  describe("with a remote", () => {
    let remote: TestRepo;
    beforeEach(async () => {
      remote = await TestRepo.create();
      await remote.git("config", "receive.denyCurrentBranch", "ignore");
      await repo.commit("a.txt", "a", "root");
      await repo.git("remote", "add", "origin", remote.root);
    });
    afterEach(() => remote.remove());
    const remoteTip = (name: string) => remote.git("rev-parse", `refs/heads/${name}`);

    it("pushes, follows the remote, and pulls only fast-forward", async () => {
      await run({ type: "push-branch", branch: "main", remote: "origin", force: false });
      expect(await remoteTip("main")).toBe(await repo.head());
      expect(await repo.git("rev-parse", "--abbrev-ref", "main@{upstream}")).toBe("origin/main");

      await remote.git("reset", "--hard");
      const theirs = await remote.commit("b.txt", "b", "their work");
      await run({ type: "fetch" });
      await run({ type: "pull" });
      expect(await repo.head()).toBe(theirs);
      await expect(run({ type: "push-branch", branch: "main", remote: "nowhere", force: false })).rejects.toThrow(/원격 저장소를/);
    });

    it("does not force away a commit that was fetched but never taken in", async () => {
      await run({ type: "push-branch", branch: "main", remote: "origin", force: false });
      await remote.git("reset", "--hard");
      const theirs = await remote.commit("b.txt", "b", "their work");
      await repo.commit("c.txt", "c", "mine");
      await run({ type: "fetch" });
      await expect(run({ type: "push-branch", branch: "main", remote: "origin", force: true })).rejects.toThrow();
      expect(await remoteTip("main")).toBe(theirs);
    });

    it("force-pushes a rewritten branch of one's own", async () => {
      await run({ type: "push-branch", branch: "main", remote: "origin", force: false });
      await repo.git("commit", "--amend", "-m", "rewritten");
      await run({ type: "push-branch", branch: "main", remote: "origin", force: true });
      expect(await remoteTip("main")).toBe(await repo.head());
    });

    it("checks out and deletes a remote branch", async () => {
      const hash = await repo.head();
      await repo.git("push", "origin", "main:refs/heads/team/work");
      await run({ type: "checkout-remote-branch", remote: "origin", branch: "team/work", localName: "work" });
      expect(await branch()).toBe("work");
      expect(await repo.git("rev-parse", "--abbrev-ref", "work@{upstream}")).toBe("origin/team/work");
      await run({ type: "delete-remote-branch", remote: "origin", branch: "team/work" });
      expect(await remote.git("for-each-ref", "refs/heads/team")).toBe("");
      expect(await repo.head()).toBe(hash);
    });

    it("pushes a tag and deletes it on both sides", async () => {
      await run({ type: "create-tag", hash: await repo.head(), name: "v1", message: null });
      await run({ type: "push-tag", tag: "v1", remote: "origin" });
      expect(await remote.git("tag")).toBe("v1");
      await run({ type: "delete-tag", tag: "v1", remote: "origin" });
      expect(await remote.git("tag")).toBe("");
      expect(await repo.git("tag")).toBe("");
    });
  });
});
