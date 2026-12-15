import type { GitGraphAction, GitGraphCommit, GitGraphSnapshot } from "@shared/git-graph-types";
import {
  checkoutCommitRequest,
  checkoutRemoteRequest,
  cherryPickRequest,
  cleanRequest,
  createBranchRequest,
  createTagRequest,
  deleteBranchRequest,
  deleteRemoteBranchRequest,
  deleteTagRequest,
  discardRequest,
  dropRequest,
  headPlace,
  mergeRequest,
  pushBranchRequest,
  pushTagRequest,
  rebaseRequest,
  renameBranchRequest,
  resetRequest,
  revertRequest,
  shortHash,
  stashApplyRequest,
  stashBranchRequest,
  stashDropRequest,
  stashSaveRequest,
  type ActionRequest,
} from "./graph-requests";
import { isStash, isWorkingTree } from "./graph-rows";
import type { RefLabel } from "./ref-labels";

export type MenuIcon =
  | "branch"
  | "checkout"
  | "cherry-pick"
  | "clean"
  | "copy"
  | "delete"
  | "discard"
  | "info"
  | "merge"
  | "push"
  | "rebase"
  | "rename"
  | "reset"
  | "revert"
  | "stash"
  | "tag";

export type MenuChoice =
  | { type: "ask"; request: ActionRequest }
  /** 묻지 않고 바로 한다. `title`은 작업 중인 세션이 있어 물어야 할 때의 제목. */
  | { type: "run"; action: GitGraphAction; title: string; confirmLabel: string }
  | { type: "copy"; text: string }
  | { type: "tag-details"; tag: string };

export type MenuEntry = "separator" | { id: string; label: string; icon: MenuIcon; danger?: boolean; choice: MenuChoice };

const ask = (id: string, label: string, icon: MenuIcon, request: ActionRequest): MenuEntry => ({
  id,
  label,
  icon,
  danger: request.danger,
  choice: { type: "ask", request },
});

const copy = (id: string, label: string, text: string): MenuEntry => ({
  id,
  label,
  icon: "copy",
  choice: { type: "copy", text },
});

const checkoutBranchChoice = (branch: string): MenuChoice => ({
  type: "run",
  action: { type: "checkout-branch", branch },
  title: `${branch} 브랜치로 checkout할까요?`,
  confirmLabel: "Checkout",
});

/** 같은 이름의 로컬 브랜치가 이미 있으면 새로 만들지 않고 그 브랜치로 옮긴다. */
function checkoutRemoteChoice(remote: string, branch: string, snapshot: GitGraphSnapshot): MenuChoice {
  const exists = snapshot.branches.some((candidate) => candidate.remote === undefined && candidate.name === branch);
  return exists ? checkoutBranchChoice(branch) : { type: "ask", request: checkoutRemoteRequest(remote, branch) };
}

/** 이 이름표를 두 번 눌렀을 때. 태그와 stash는 옮겨 갈 브랜치가 아니라 아무 일도 없다. */
export function labelDoubleClick(label: RefLabel, snapshot: GitGraphSnapshot): MenuChoice | null {
  if (label.kind === "branch" && !label.current) return checkoutBranchChoice(label.text);
  if (label.kind === "remote") return checkoutRemoteChoice(label.remote, label.branch, snapshot);
  return null;
}

/** 현재 브랜치에 이미 들어 있는 커밋인지. 들어 있으면 가져올 것이 없고, 없으면 되돌릴 것이 없다. */
function isInHead(hash: string, snapshot: GitGraphSnapshot): boolean {
  if (!snapshot.head) return false;
  const reachable = new Set([snapshot.head.hash]);
  for (const commit of snapshot.commits) {
    if (!reachable.has(commit.hash)) continue;
    if (commit.hash === hash) return true;
    commit.parents.forEach((parent) => reachable.add(parent));
  }
  return false;
}

function commitMenu(commit: GitGraphCommit, snapshot: GitGraphSnapshot): MenuEntry[] {
  const place = headPlace(snapshot);
  const isHead = snapshot.head?.hash === commit.hash;
  const inHead = isInHead(commit.hash, snapshot);
  const name = shortHash(commit.hash);
  return [
    ask("create-tag", "태그 만들기…", "tag", createTagRequest(commit)),
    ask("create-branch", "브랜치 만들기…", "branch", createBranchRequest(commit)),
    "separator",
    ...(isHead && snapshot.head?.branch === null ? [] : [ask("checkout", "Checkout…", "checkout", checkoutCommitRequest(commit))]),
    ...(inHead
      ? [ask("revert", "Revert…", "revert", revertRequest(commit, snapshot.commits, place))]
      : [ask("cherry-pick", "Cherry-pick…", "cherry-pick", cherryPickRequest(commit, snapshot.commits, place))]),
    ...(inHead && commit.parents.length === 1 ? [ask("drop", "커밋 지우기 (drop)…", "delete", dropRequest(commit, place))] : []),
    "separator",
    ...(inHead ? [] : [ask("merge", "현재 브랜치에 merge…", "merge", mergeRequest(commit.hash, name, place))]),
    ...(isHead ? [] : [ask("rebase", "현재 브랜치를 여기로 rebase…", "rebase", rebaseRequest(commit.hash, name, place))]),
    ask("reset", "현재 브랜치를 여기로 reset…", "reset", resetRequest(commit, place)),
    "separator",
    copy("copy-hash", "커밋 해시 복사", commit.hash),
    copy("copy-subject", "커밋 제목 복사", commit.subject),
  ];
}

function stashMenu(stash: GitGraphCommit): MenuEntry[] {
  return [
    ask("stash-apply", "적용 (apply)…", "stash", stashApplyRequest(stash, false)),
    ask("stash-pop", "꺼내기 (pop)…", "stash", stashApplyRequest(stash, true)),
    ask("stash-branch", "이 stash로 브랜치 만들기…", "branch", stashBranchRequest(stash)),
    ask("stash-drop", "Stash 지우기 (drop)…", "delete", stashDropRequest(stash)),
    "separator",
    copy("copy-name", "Stash 이름 복사", stash.refs.find((ref) => ref.kind === "stash")?.name ?? ""),
    copy("copy-hash", "커밋 해시 복사", stash.hash),
  ];
}

const workingTreeMenu = (): MenuEntry[] => [
  ask("stash-save", "Stash에 넣어 두기…", "stash", stashSaveRequest()),
  "separator",
  ask("discard", "변경 모두 되돌리기…", "discard", discardRequest()),
  ask("clean", "추적하지 않는 파일 지우기…", "clean", cleanRequest()),
];

export function rowMenu(commit: GitGraphCommit, snapshot: GitGraphSnapshot): MenuEntry[] {
  if (isWorkingTree(commit)) return workingTreeMenu();
  return isStash(commit) ? stashMenu(commit) : commitMenu(commit, snapshot);
}

/** 추적하는 원격이 있으면 push할 때 그것을 먼저 고른다. */
export function trackedRemote(branch: string, snapshot: GitGraphSnapshot): string | null {
  const upstream = snapshot.branches.find((candidate) => candidate.remote === undefined && candidate.name === branch)?.upstream;
  return snapshot.remotes.find((remote) => upstream?.startsWith(`${remote}/`)) ?? null;
}

export function labelMenu(label: RefLabel, commit: GitGraphCommit, snapshot: GitGraphSnapshot): MenuEntry[] {
  const place = headPlace(snapshot);
  const { remotes } = snapshot;
  const bringIn = (): MenuEntry[] => [
    ...(isInHead(commit.hash, snapshot)
      ? []
      : [ask("merge", "현재 브랜치에 merge…", "merge", mergeRequest(label.key, label.text, place))]),
    ...(snapshot.head?.hash === commit.hash
      ? []
      : [ask("rebase", "현재 브랜치를 여기로 rebase…", "rebase", rebaseRequest(label.key, label.text, place))]),
  ];
  const copyName = (what: string): MenuEntry[] => ["separator", copy("copy-name", `${what} 이름 복사`, label.text)];

  switch (label.kind) {
    case "branch":
      return [
        ...(label.current
          ? []
          : [{ id: "checkout", label: "Checkout", icon: "checkout" as const, choice: checkoutBranchChoice(label.text) }]),
        ask("rename", "이름 바꾸기…", "rename", renameBranchRequest(label.text)),
        ...(label.current ? [] : [ask("delete", "브랜치 지우기…", "delete", deleteBranchRequest(label.text, commit.hash)), ...bringIn()]),
        ...(remotes.length > 0
          ? [ask("push", "Push…", "push", pushBranchRequest(label.text, remotes, trackedRemote(label.text, snapshot)))]
          : []),
        ...(label.remotes.length > 0 ? ["separator" as const] : []),
        ...label.remotes.map((remote) =>
          ask(`delete-remote:${remote}`, `${remote}에서 지우기…`, "delete", deleteRemoteBranchRequest(remote, label.text)),
        ),
        ...copyName("브랜치"),
      ];
    case "remote":
      return [
        { id: "checkout", label: "Checkout…", icon: "checkout", choice: checkoutRemoteChoice(label.remote, label.branch, snapshot) },
        ...bringIn(),
        ask("delete-remote", "원격에서 지우기…", "delete", deleteRemoteBranchRequest(label.remote, label.branch)),
        ...copyName("브랜치"),
      ];
    case "tag":
      return [
        { id: "details", label: "태그 정보 보기", icon: "info", choice: { type: "tag-details", tag: label.text } },
        ...(remotes.length > 0 ? [ask("push", "태그 push…", "push", pushTagRequest(label.text, remotes))] : []),
        ask("delete", "태그 지우기…", "delete", deleteTagRequest(label.text, remotes)),
        ...copyName("태그"),
      ];
    case "stash":
      return stashMenu(commit);
    case "head":
      return commitMenu(commit, snapshot);
  }
}
