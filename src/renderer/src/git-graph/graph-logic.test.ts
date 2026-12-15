import type { GitGraphCommit, GitGraphFile, GitGraphRef, GitGraphSnapshot } from "@shared/git-graph-types";
import { afterEach, describe, expect, it } from "vitest";
import { fileTreeRows, filesInTreeOrder } from "./file-tree";
import { authorInitials } from "./graph-colors";
import { DEFAULT_COLUMNS, loadColumns, loadGraphWidth, saveColumns, saveGraphWidth, visibleColumns } from "./graph-columns";
import { findPattern, findRows, splitMatches } from "./graph-find";
import { edgePath, graphWidthFor, laneX, ROW_HEIGHT, rowMetrics } from "./graph-geometry";
import { commitDate, freshCommits, graphRows, lineageOf, relatedRow } from "./graph-rows";
import { fitLabels, refLabels } from "./ref-labels";

const commit = (hash: string, parents: string[] = [], extra: Partial<GitGraphCommit> = {}): GitGraphCommit => ({
  hash, parents, subject: `subject ${hash}`, authorName: "홍길동", authorEmail: "h@example.com",
  authoredAt: "2026-12-15T00:15:00", committedAt: "2026-12-15T00:15:00", refs: [], ...extra,
});
const local = (name: string): GitGraphRef => ({ name, fullName: `refs/heads/${name}`, kind: "local" });
const remote = (name: string, origin = "origin"): GitGraphRef => ({ name: `${origin}/${name}`, fullName: `refs/remotes/${origin}/${name}`, kind: "remote", remote: origin });
const tag = (name: string): GitGraphRef => ({ name, fullName: `refs/tags/${name}`, kind: "tag" });
const file = (path: string): GitGraphFile => ({ path, status: "M", additions: 1, deletions: 0 });
const snapshot = (commits: GitGraphCommit[], extra: Partial<GitGraphSnapshot> = {}): GitGraphSnapshot => ({
  commits, hasMore: false, head: { hash: commits[0]?.hash ?? "x", branch: "main" }, upstream: null, ahead: null, behind: null,
  branches: [], remotes: ["origin"], changeCount: 0, operation: null, ...extra,
});

describe("graph rows", () => {
  it("puts the uncommitted changes on top as a child of HEAD", () => {
    const rows = graphRows(snapshot([commit("other"), commit("head")], { head: { hash: "head", branch: "main" }, changeCount: 1234 }));
    expect(rows[0]).toMatchObject({ hash: "*", parents: ["head"], subject: "커밋하지 않은 변경 (1,234)" });
    expect(graphRows(snapshot([commit("a")]))).toHaveLength(1);
  });

  // m ─ a ─ b, side ─ b, lone
  const history = [
    commit("m", ["a", "side"], { refs: [local("main")] }),
    commit("lone", ["b"], { refs: [local("lone")] }),
    commit("side", ["b"]),
    commit("a", ["b"], { refs: [tag("v1")] }),
    commit("b"),
  ];

  it("follows a commit's ancestors and descendants and names what contains it", () => {
    const { hashes, includedIn } = lineageOf(history, "a");
    expect([...hashes].sort()).toEqual(["a", "b", "m"]);
    expect(includedIn.map((ref) => ref.name)).toEqual(["main", "v1"]);
  });

  it("steps to the first parent and to the child on the same line", () => {
    expect(relatedRow(history, 0, "parent")).toBe(3);
    expect(relatedRow(history, 3, "child")).toBe(0);
    expect(relatedRow(history, 2, "child")).toBe(0);
    expect(relatedRow(history, 4, "parent")).toBeNull();
    expect(relatedRow(history, 0, "child")).toBeNull();
  });

  it("calls only commits above the known ones new", () => {
    expect([...freshCommits(history.slice(1, 3), history)]).toEqual(["m"]);
    expect(freshCommits([], history).size).toBe(0);
    expect(freshCommits([commit("elsewhere")], history).size).toBe(0);
  });

  it("writes dates at one width", () => {
    expect(commitDate("2026-01-05T09:03:00")).toBe("2026-01-05 09:03");
    expect(commitDate("")).toBe("");
  });

  it("makes initials from Korean and Latin names", () => {
    expect(authorInitials("홍길동")).toBe("홍");
    expect(authorInitials("Ada Love Lace")).toBe("AL");
    expect(authorInitials("  ")).toBe("?");
  });
});

describe("ref labels", () => {
  const head = { hash: "x", branch: "main" };

  it("joins a branch with its remotes and puts the current branch first", () => {
    const labels = refLabels([tag("v1"), local("dev"), remote("main"), remote("only"), local("main"), remote("main", "fork")], head);
    expect(labels.map((label) => label.text)).toEqual(["main", "dev", "origin/only", "v1"]);
    expect(labels[0]).toMatchObject({ kind: "branch", current: true, remotes: ["origin", "fork"] });
    expect(labels[2]).toMatchObject({ kind: "remote", remote: "origin", branch: "only" });
  });

  it("folds what does not fit in half the column, but always shows one", () => {
    const labels = refLabels(Array.from({ length: 8 }, (_unused, index) => local(`feature/branch-${index}`)), null);
    const narrow = fitLabels(labels, 300);
    expect(narrow.shown).toHaveLength(1);
    expect(narrow.hidden).toHaveLength(7);
    expect(fitLabels(labels, 4000).hidden).toHaveLength(0);
    expect(fitLabels(refLabels([local("x".repeat(200))], null), 100).shown).toHaveLength(1);
  });
});

describe("find", () => {
  const options = { text: "", matchCase: false, regex: false };
  const commits = [commit("abc123", [], { subject: "Fix (a+b)" }), commit("def456", [], { subject: "other", refs: [local("fix/menu")] }), commit("0abc99", [], { subject: "third" })];

  it("treats the text literally unless asked for a regular expression", () => {
    expect(findRows(commits, findPattern({ ...options, text: "(a+b)" }) as RegExp)).toEqual([0]);
    expect(findRows(commits, findPattern({ ...options, text: "fix" }) as RegExp)).toEqual([0, 1]);
    expect(findRows(commits, findPattern({ ...options, text: "Fix", matchCase: true }) as RegExp)).toEqual([0]);
    expect(findRows(commits, findPattern({ ...options, text: "^ot.er$", regex: true }) as RegExp)).toEqual([1]);
  });

  it("matches a hash only from its start", () => {
    expect(findRows(commits, findPattern({ ...options, text: "abc" }) as RegExp)).toEqual([0]);
  });

  it("says when the expression is wrong or matches nothing in particular", () => {
    expect(findPattern({ ...options, text: "(", regex: true })).toBe("invalid");
    expect(findPattern({ ...options, text: "x*", regex: true })).toBe("invalid");
    expect(findPattern(options)).toBeNull();
  });

  it("splits text around its matches", () => {
    expect(splitMatches("aXbxc", findPattern({ ...options, text: "x" }) as RegExp)).toEqual(["a", "X", "b", "x", "c"]);
    expect(splitMatches("abc", null)).toEqual(["abc"]);
  });
});

describe("file tree", () => {
  const files = ["src/main/a.ts", "README.md", "src/main/b10.ts", "src/main/b2.ts", "docs/x/y/z.md"].map(file);

  it("joins single-folder chains and puts folders before files", () => {
    expect(fileTreeRows(files, new Set()).map((row) => `${"  ".repeat(row.depth)}${row.name}`)).toEqual([
      "docs/x/y", "  z.md", "src/main", "  a.ts", "  b2.ts", "  b10.ts", "README.md",
    ]);
  });

  it("hides a closed folder's files but still walks them in order", () => {
    expect(fileTreeRows(files, new Set(["src/main"])).map((row) => row.name)).toEqual(["docs/x/y", "z.md", "src/main", "README.md"]);
    expect(filesInTreeOrder(files).map((entry) => entry.path)).toEqual(["docs/x/y/z.md", "src/main/a.ts", "src/main/b2.ts", "src/main/b10.ts", "README.md"]);
  });
});

describe("columns", () => {
  afterEach(() => localStorage.clear());

  it("gives up the commit column, then the author, before the subject", () => {
    expect(visibleColumns(DEFAULT_COLUMNS, 1200, 100)).toEqual(["date", "author", "commit"]);
    expect(visibleColumns(DEFAULT_COLUMNS, 760, 100)).toEqual(["date", "author"]);
    expect(visibleColumns(DEFAULT_COLUMNS, 620, 100)).toEqual(["date"]);
    expect(visibleColumns({ ...DEFAULT_COLUMNS, hidden: ["date"] }, 1200, 100)).toEqual(["author", "commit"]);
  });

  it("remembers widths and survives a broken value", () => {
    saveColumns({ widths: { date: 10, author: 200, commit: 90 }, hidden: ["commit"] });
    expect(loadColumns()).toEqual({ widths: { date: 56, author: 200, commit: 90 }, hidden: ["commit"] });
    localStorage.setItem("multi-cli-work.git-graph.columns.v1", "{broken");
    expect(loadColumns()).toEqual(DEFAULT_COLUMNS);
    saveGraphWidth("repo", 222);
    expect(loadGraphWidth("repo")).toBe(222);
    expect(loadGraphWidth("another")).toBeNull();
  });

  it("caps the graph column on a narrow window", () => {
    expect(graphWidthFor(1, 1000)).toBe(64);
    expect(graphWidthFor(40, 1000)).toBe(300);
    expect(graphWidthFor(40, 600)).toBe(192);
  });
});

describe("edge paths", () => {
  const rowY = (row: number) => row * ROW_HEIGHT;
  const edge = { fromRow: 0, toRow: 3, fromLane: 0, viaLane: 0, toLane: 0, colorIndex: 0, isMerge: false };

  it("runs straight when the lane does not change", () => {
    expect(edgePath(edge, rowY, 0)).toBe(`M ${laneX(0)} 0 L ${laneX(0)} 72`);
  });

  it("bends only in the row below the child or above the parent", () => {
    expect(edgePath({ ...edge, viaLane: 1, toLane: 1 }, rowY, 0)).toMatch(new RegExp(`C .* ${laneX(1)} 24 L ${laneX(1)} 72$`));
    expect(edgePath({ ...edge, toLane: 1 }, rowY, 0)).toMatch(new RegExp(`^M ${laneX(0)} 0 L ${laneX(0)} 48 C .* ${laneX(1)} 72$`));
  });

  it("stops at the end of the list when the parent is not loaded", () => {
    expect(edgePath({ ...edge, toRow: null, viaLane: 1, toLane: 1 }, rowY, 100)).toMatch(/ 100$/);
  });
});

describe("row metrics", () => {
  it("pushes the rows under an open commit down by the details' height", () => {
    const metrics = rowMetrics(5, 1, 200);
    expect([0, 1, 2, 4].map(metrics.top)).toEqual([0, 24, 248, 296]);
    expect(metrics.detailsTop).toBe(48);
    expect(metrics.height).toBe(5 * 24 + 200);
  });

  it("finds the row under a point, counting the details as the open commit's", () => {
    const metrics = rowMetrics(5, 1, 200);
    expect([0, 30, 60, 247, 250, 1000].map(metrics.rowAt)).toEqual([0, 1, 1, 1, 2, 4]);
    expect(rowMetrics(5, null, 200).rowAt(60)).toBe(2);
  });
});
