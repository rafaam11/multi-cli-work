// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORKING_TREE, type GitGraphQuery, type GitGraphSnapshot } from "../../shared/git-graph-types";
import {
  parseChangedFiles,
  parseGitLog,
  parseGitRefs,
  readChangedFiles,
  readCommitDetails,
  readFileDiff,
  readGitGraph,
  readGitGraphFingerprint,
  readTagDetails,
} from "./git-graph-read";
import { TestRepo } from "./test-repo";

// 실제 git을 여러 번 띄운다. 느린 러너에서는 한 시험이 기본 5초를 넘긴다(v1.93.0 릴리스 빌드에서 실패).
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const ALL: GitGraphQuery = { count: 200, branches: null, includeRemotes: true };

const load = async (root: string, query: GitGraphQuery): Promise<GitGraphSnapshot> => (await readGitGraph(root, query)).snapshot;

describe("git graph parsers", () => {
  it("reads unicode subjects and merge parents", () => {
    const [commit] = parseGitLog("abc\x1fleft right\x1f홍길동\x1fh@example.com\x1f2026-01-01T00:00:00Z\x1f2026-01-02T00:00:00Z\x1f한글 제목\x1e");
    expect(commit).toMatchObject({ parents: ["left", "right"], subject: "한글 제목", authorName: "홍길동" });
  });

  it("splits a remote branch at the remote's own name, even one with a slash", () => {
    const { branches } = parseGitRefs("abc\x1f\x1frefs/remotes/team/fork/feature/x\x1f\x1f\n", ["team", "team/fork"]);
    expect(branches).toEqual([{ fullName: "refs/remotes/team/fork/feature/x", name: "team/fork/feature/x", hash: "abc", remote: "team/fork" }]);
  });

  it("leaves origin/HEAD out and points an annotated tag at its commit", () => {
    const { byCommit } = parseGitRefs(
      "abc\x1f\x1frefs/remotes/origin/HEAD\x1frefs/remotes/origin/main\x1f\ntagobject\x1fabc\x1frefs/tags/v1\x1f\x1f\n",
      ["origin"],
    );
    expect(byCommit.get("abc")?.map((ref) => ref.name)).toEqual(["v1"]);
  });

  it("pairs statuses with line counts, renames and binary files included", () => {
    const raw = [
      ":100644 100644 a b M", "src/a.ts",
      ":100644 100644 a b R090", "old name.ts", "new name.ts",
      ":000000 100644 0 b A", "image.png",
      "3\t1\tsrc/a.ts",
      "5\t0\t", "old name.ts", "new name.ts",
      "-\t-\timage.png",
      "",
    ].join("\0");
    expect(parseChangedFiles(raw)).toEqual([
      { path: "src/a.ts", status: "M", additions: 3, deletions: 1 },
      { path: "new name.ts", oldPath: "old name.ts", status: "R", additions: 5, deletions: 0 },
      { path: "image.png", status: "A", additions: null, deletions: null },
    ]);
  });
});

describe("reading a repository", () => {
  let repo: TestRepo;
  beforeEach(async () => { repo = await TestRepo.create(); });
  afterEach(() => repo.remove());

  it("reads a repository without commits", async () => {
    await repo.write("draft.txt", "draft");
    await expect(load(repo.root, ALL)).resolves.toMatchObject({ commits: [], hasMore: false, head: null, changeCount: 1 });
    await expect(readChangedFiles(repo.root, { from: null, to: WORKING_TREE })).resolves.toEqual([
      { path: "draft.txt", status: "?", additions: null, deletions: null },
    ]);
  });

  it("reads commits with their refs, the branch state and whether more remain", async () => {
    await repo.commit("a.txt", "a", "첫 커밋");
    const latest = await repo.commit("b.txt", "b", "second");
    await repo.git("remote", "add", "origin", "https://example.com/r.git");
    await repo.git("update-ref", "refs/remotes/origin/main", latest);
    await repo.git("branch", "--set-upstream-to=origin/main", "main");
    await repo.git("tag", "v2");
    const snapshot = await load(repo.root, { ...ALL, count: 1 });

    expect(snapshot.hasMore).toBe(true);
    expect(snapshot.head).toEqual({ hash: latest, branch: "main" });
    expect(snapshot).toMatchObject({ upstream: "origin/main", ahead: 0, behind: 0, remotes: ["origin"], operation: null });
    expect(snapshot.commits).toHaveLength(1);
    expect(snapshot.commits[0]!.refs.map((ref) => [ref.kind, ref.name])).toEqual([
      ["local", "main"],
      ["remote", "origin/main"],
      ["tag", "v2"],
    ]);
    expect((await load(repo.root, ALL)).commits.map((commit) => commit.subject)).toEqual(["second", "첫 커밋"]);
  });

  it("labels a detached HEAD", async () => {
    const hash = await repo.commit("a.txt", "a", "root");
    await repo.git("checkout", "--detach", hash);
    const snapshot = await load(repo.root, ALL);
    expect(snapshot.head).toEqual({ hash, branch: null });
    expect(snapshot.commits[0]!.refs[0]).toEqual({ name: "HEAD", fullName: "HEAD", kind: "head" });
  });

  it("leaves out commits that only a tool's private ref holds", async () => {
    await repo.commit("a.txt", "a", "root");
    await repo.git("checkout", "--detach");
    const hidden = await repo.commit("b.txt", "b", "checkpoint");
    await repo.git("update-ref", "refs/tool/checkpoint", hidden);
    await repo.git("checkout", "main");
    expect((await load(repo.root, ALL)).commits.map((commit) => commit.subject)).toEqual(["root"]);
  });

  it("shows only the chosen branches and forgets ones that are gone", async () => {
    await repo.commit("a.txt", "a", "root");
    await repo.git("checkout", "-b", "side");
    await repo.commit("b.txt", "b", "side work");
    await repo.git("checkout", "main");
    await repo.commit("c.txt", "c", "main work");
    const only = await load(repo.root, { ...ALL, branches: ["refs/heads/side", "--output=x", "refs/heads/gone"] });
    expect(only.commits.map((commit) => commit.subject)).toEqual(["side work", "root"]);
    expect((await load(repo.root, { ...ALL, branches: ["refs/heads/gone"] })).commits).toHaveLength(3);
  });

  it("puts a stash above the commit it was made on, without its internal commits", async () => {
    const base = await repo.commit("a.txt", "a", "root");
    await repo.write("a.txt", "changed");
    await repo.write("new.txt", "new");
    await repo.git("stash", "push", "-u", "-m", "하던 일");
    const { commits } = await load(repo.root, ALL);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ parents: [base], subject: "On main: 하던 일", refs: [{ kind: "stash", name: "stash@{0}" }] });
  });

  it("reads details with line counts and compares a merge with its first parent", async () => {
    await repo.commit("base.txt", "one\ntwo\n", "root");
    await repo.git("checkout", "-b", "side");
    await repo.commit("side.txt", "side\n", "side");
    await repo.git("checkout", "main");
    await repo.commit("base.txt", "one\nthree\nfour\n", "본문 있는 커밋\n\n둘째 줄");
    const changed = await readCommitDetails(repo.root, await repo.head());
    expect(changed).toMatchObject({ subject: "본문 있는 커밋", message: "본문 있는 커밋\n\n둘째 줄", authorName: "테스터" });
    expect(changed.files).toEqual([{ path: "base.txt", status: "M", additions: 2, deletions: 1 }]);

    await repo.git("merge", "--no-ff", "side", "-m", "merge");
    const merged = await readCommitDetails(repo.root, await repo.head());
    expect(merged.parents).toHaveLength(2);
    expect(merged.files.map((file) => file.path)).toEqual(["side.txt"]);
  });

  it("reads text, renamed, deleted and binary diffs", async () => {
    const root = await repo.commit("old.txt", "같은 내용\n".repeat(20), "root");
    await repo.git("mv", "old.txt", "새 이름.txt");
    const next = await repo.commit("image.bin", Buffer.from([0, 1, 2]), "rename and binary");
    const files = await readChangedFiles(repo.root, { from: root, to: next });
    expect(files).toEqual(expect.arrayContaining([
      { path: "새 이름.txt", oldPath: "old.txt", status: "R", additions: 0, deletions: 0 },
      { path: "image.bin", status: "A", additions: null, deletions: null },
    ]));
    const renamed = await readFileDiff(repo.root, { from: root, to: next, path: "새 이름.txt", oldPath: "old.txt" });
    expect(renamed.original).toBe(renamed.modified);
    await expect(readFileDiff(repo.root, { from: root, to: next, path: "image.bin" })).resolves.toMatchObject({ binary: true });
    await expect(readFileDiff(repo.root, { from: null, to: root, path: "old.txt" })).resolves.toMatchObject({ original: "" });
  });

  it("compares the working folder with a commit", async () => {
    const root = await repo.commit("a.txt", "a\n", "root");
    await repo.write("a.txt", "a\nb\n");
    await repo.write("폴더/new.txt", "new\n");
    expect(await readChangedFiles(repo.root, { from: root, to: WORKING_TREE })).toEqual([
      { path: "a.txt", status: "M", additions: 1, deletions: 0 },
      { path: "폴더/new.txt", status: "?", additions: null, deletions: null },
    ]);
    await expect(readFileDiff(repo.root, { from: root, to: WORKING_TREE, path: "a.txt" })).resolves.toMatchObject({ original: "a\n", modified: "a\nb\n" });
    await expect(readFileDiff(repo.root, { from: root, to: WORKING_TREE, path: "../outside.txt" })).rejects.toThrow();
  });

  it("rejects anything that is not a full hash", async () => {
    await repo.commit("a.txt", "a", "root");
    await expect(readCommitDetails(repo.root, "HEAD")).rejects.toThrow(/해시/);
    await expect(readChangedFiles(repo.root, { from: "--output=x", to: WORKING_TREE })).rejects.toThrow(/해시/);
    await expect(readCommitDetails(repo.root, "f".repeat(40))).rejects.toThrow();
  });

  it("reads annotated and plain tags", async () => {
    const hash = await repo.commit("a.txt", "a", "root");
    await repo.git("tag", "plain");
    await repo.git("tag", "-a", "v1", "-m", "첫 배포\n\n내용");
    await expect(readTagDetails(repo.root, "plain")).resolves.toMatchObject({ hash, message: null });
    await expect(readTagDetails(repo.root, "v1")).resolves.toMatchObject({ hash, taggerName: "테스터", taggerEmail: "test@example.com", message: "첫 배포\n\n내용" });
    await expect(readTagDetails(repo.root, "none")).rejects.toThrow(/찾을 수 없습니다/);
  });

  it("changes its fingerprint for commits, refs, edits and stashes, and only then", async () => {
    await repo.commit("a.txt", "a", "root");
    const seen = [(await readGitGraph(repo.root, ALL)).fingerprint];
    expect(await readGitGraphFingerprint(repo.root)).toBe(seen[0]);
    const steps = [
      () => repo.git("branch", "side"),
      () => repo.commit("b.txt", "b", "second"),
      () => repo.write("a.txt", "edited"),
      () => repo.git("stash"),
    ];
    for (const step of steps) {
      await step();
      const now = await readGitGraphFingerprint(repo.root);
      expect(seen).not.toContain(now);
      seen.push(now);
    }
  });
});
