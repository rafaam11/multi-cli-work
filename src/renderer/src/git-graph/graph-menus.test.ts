import type { GitGraphCommit, GitGraphRef, GitGraphSnapshot } from "@shared/git-graph-types";
import { describe, expect, it } from "vitest";
import { labelDoubleClick, labelMenu, rowMenu, type MenuEntry } from "./graph-menus";
import { changesFiles, type ActionRequest, type RequestValues } from "./graph-requests";
import { graphRows } from "./graph-rows";
import { refLabels } from "./ref-labels";

const PREFIX: Record<string, string> = { local: "refs/heads/", remote: "refs/remotes/", tag: "refs/tags/" };
const ref = (kind: GitGraphRef["kind"], name: string, remote?: string): GitGraphRef => ({
  kind,
  name,
  fullName: `${PREFIX[kind] ?? ""}${name}`,
  ...(remote ? { remote } : {}),
});
const commit = (hash: string, parents: string[], refs: GitGraphRef[] = []): GitGraphCommit => ({
  hash,
  parents,
  refs,
  subject: `subject ${hash}`,
  authorName: "a",
  authorEmail: "a@b",
  authoredAt: "",
  committedAt: "",
});

// side ─ base, head(main) ─ middle ─ base, stash ─ head
const snapshot: GitGraphSnapshot = {
  commits: [
    commit("stash", ["head"], [ref("stash", "stash@{0}")]),
    commit("side", ["base"], [ref("local", "side"), ref("remote", "origin/topic", "origin")]),
    commit("head", ["middle"], [ref("local", "main"), ref("remote", "origin/main", "origin")]),
    commit("middle", ["base"], [ref("tag", "v1")]),
    commit("base", []),
  ],
  hasMore: false,
  head: { hash: "head", branch: "main" },
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  branches: [
    { fullName: "refs/heads/main", name: "main", hash: "head", upstream: "origin/main" },
    { fullName: "refs/heads/side", name: "side", hash: "side" },
  ],
  remotes: ["origin"],
  changeCount: 2,
  operation: null,
};
const find = (hash: string) => snapshot.commits.find((candidate) => candidate.hash === hash)!;
const ids = (entries: MenuEntry[]) => entries.flatMap((entry) => (entry === "separator" ? [] : [entry.id]));
const label = (hash: string, text: string) =>
  refLabels(find(hash).refs, snapshot.head).find((candidate) => candidate.text === text)!;
const requestOf = (entries: MenuEntry[], id: string): ActionRequest => {
  const entry = entries.find((candidate) => candidate !== "separator" && candidate.id === id);
  if (!entry || entry === "separator" || entry.choice.type !== "ask") throw new Error(`no dialog for ${id}`);
  return entry.choice.request;
};
const initial = (request: ActionRequest): RequestValues =>
  Object.fromEntries(request.fields.map((field) => [field.id, field.initial]));

describe("row menus", () => {
  it("offers to bring a commit in only when the current branch lacks it", () => {
    expect(ids(rowMenu(find("side"), snapshot))).toEqual([
      "create-tag", "create-branch", "checkout", "cherry-pick", "merge", "rebase", "reset", "copy-hash", "copy-subject",
    ]);
    expect(ids(rowMenu(find("middle"), snapshot))).toEqual([
      "create-tag", "create-branch", "checkout", "revert", "drop", "rebase", "reset", "copy-hash", "copy-subject",
    ]);
    expect(ids(rowMenu(find("base"), snapshot))).not.toContain("drop");
  });

  it("has its own menus for a stash and for the uncommitted changes", () => {
    expect(ids(rowMenu(find("stash"), snapshot))).toEqual([
      "stash-apply", "stash-pop", "stash-branch", "stash-drop", "copy-name", "copy-hash",
    ]);
    expect(ids(rowMenu(graphRows(snapshot)[0]!, snapshot))).toEqual(["stash-save", "discard", "clean"]);
  });

  it("marks what throws work away", () => {
    const danger = (entries: MenuEntry[]) => entries.flatMap((entry) => (entry !== "separator" && entry.danger ? [entry.id] : []));
    expect(danger(rowMenu(find("middle"), snapshot))).toEqual(["drop", "rebase", "reset"]);
    expect(danger(rowMenu(graphRows(snapshot)[0]!, snapshot))).toEqual(["discard", "clean"]);
  });
});

describe("label menus", () => {
  it("does not offer to check out, delete or merge the current branch", () => {
    expect(ids(labelMenu(label("head", "main"), find("head"), snapshot))).toEqual(["rename", "push", "delete-remote:origin", "copy-name"]);
    expect(ids(labelMenu(label("side", "side"), find("side"), snapshot))).toEqual([
      "checkout", "rename", "delete", "merge", "rebase", "push", "copy-name",
    ]);
    expect(ids(labelMenu(label("side", "origin/topic"), find("side"), snapshot))).toEqual([
      "checkout", "merge", "rebase", "delete-remote", "copy-name",
    ]);
    expect(ids(labelMenu(label("middle", "v1"), find("middle"), snapshot))).toEqual(["details", "push", "delete", "copy-name"]);
  });

  it("leaves pushing out when there is no remote", () => {
    const offline = { ...snapshot, remotes: [] };
    expect(ids(labelMenu(label("side", "side"), find("side"), offline))).not.toContain("push");
    expect(ids(labelMenu(label("middle", "v1"), find("middle"), offline))).not.toContain("push");
  });

  it("checks out on a double click, asking for a name only when a local branch must be made", () => {
    expect(labelDoubleClick(label("side", "side"), snapshot)).toMatchObject({
      type: "run",
      action: { type: "checkout-branch", branch: "side" },
    });
    expect(labelDoubleClick(label("side", "origin/topic"), snapshot)).toMatchObject({ type: "ask" });
    const tracked = { ...snapshot, branches: [...snapshot.branches, { fullName: "refs/heads/topic", name: "topic", hash: "side" }] };
    expect(labelDoubleClick(label("side", "origin/topic"), tracked)).toMatchObject({ type: "run", action: { branch: "topic" } });
    expect(labelDoubleClick(label("head", "main"), snapshot)).toBeNull();
    expect(labelDoubleClick(label("middle", "v1"), snapshot)).toBeNull();
  });
});

describe("dialogs", () => {
  it("builds the action from what was filled in", () => {
    const branch = requestOf(rowMenu(find("side"), snapshot), "create-branch");
    expect(branch.action({ ...initial(branch), name: "  feature/x " })).toEqual({
      type: "create-branch",
      hash: "side",
      name: "feature/x",
      checkout: true,
    });
    const merge = requestOf(labelMenu(label("side", "side"), find("side"), snapshot), "merge");
    expect(merge.action({ mode: "squash" })).toEqual({ type: "merge", ref: "refs/heads/side", noFastForward: false, squash: true });
    const tag = requestOf(rowMenu(find("side"), snapshot), "create-tag");
    expect(tag.action({ name: "v2", message: "" })).toMatchObject({ message: null });
  });

  it("asks which parent counts only for a merge commit", () => {
    const merged = { ...snapshot, commits: [commit("m", ["side", "base"]), ...snapshot.commits] };
    const pick = requestOf(rowMenu(merged.commits[0]!, merged), "cherry-pick");
    expect(pick.action(initial(pick))).toMatchObject({ mainline: 1 });
    const plain = requestOf(rowMenu(find("side"), snapshot), "cherry-pick");
    expect(plain.action(initial(plain))).toMatchObject({ mainline: null, noCommit: false });
  });

  it("asks for a remote only when there are several, starting from the tracked one", () => {
    const one = requestOf(labelMenu(label("head", "main"), find("head"), snapshot), "push");
    expect(one.action(initial(one))).toEqual({ type: "push-branch", branch: "main", remote: "origin", force: false });
    const two = requestOf(labelMenu(label("head", "main"), find("head"), { ...snapshot, remotes: ["fork", "origin"] }), "push");
    expect(two.action(initial(two))).toMatchObject({ remote: "origin" });
  });

  it("knows which actions change files under a running session", () => {
    expect(changesFiles({ type: "create-branch", hash: "x", name: "y", checkout: false })).toBe(false);
    expect(changesFiles({ type: "create-branch", hash: "x", name: "y", checkout: true })).toBe(true);
    expect(changesFiles({ type: "reset", hash: "x", mode: "hard" })).toBe(true);
    expect(changesFiles({ type: "fetch" })).toBe(false);
  });
});
