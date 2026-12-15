import { WORKING_TREE, type GitGraphCommit, type GitGraphRef, type GitGraphSnapshot } from "@shared/git-graph-types";

export const isWorkingTree = (commit: Pick<GitGraphCommit, "hash">): boolean => commit.hash === WORKING_TREE;
export const isStash = (commit: Pick<GitGraphCommit, "refs">): boolean => commit.refs.some((ref) => ref.kind === "stash");

/**
 * 화면의 행. 커밋하지 않은 변경이 있으면 HEAD의 자식인 가상의 커밋을 맨 위에 얹는다 — 그러면 레인 배치가
 * HEAD까지 자리를 잡아 줘서, 점선이 다른 브랜치의 점을 지나지 않는다.
 */
export function graphRows(snapshot: GitGraphSnapshot): GitGraphCommit[] {
  if (snapshot.changeCount === 0) return snapshot.commits;
  const changes: GitGraphCommit = {
    hash: WORKING_TREE,
    parents: snapshot.head ? [snapshot.head.hash] : [],
    subject: `커밋하지 않은 변경 (${snapshot.changeCount.toLocaleString("ko-KR")})`,
    authorName: "",
    authorEmail: "",
    authoredAt: "",
    committedAt: "",
    refs: [],
  };
  return [changes, ...snapshot.commits];
}

export interface Lineage {
  /** 이 커밋과 이어진 커밋들(조상과 자손). */
  hashes: ReadonlySet<string>;
  /** 이 커밋을 담고 있는 브랜치·태그·stash. */
  includedIn: GitGraphRef[];
}

/** 자식이 늘 부모보다 위에 있는 목록이라, 위로 한 번 아래로 한 번 훑으면 끝난다. */
export function lineageOf(commits: readonly GitGraphCommit[], hash: string): Lineage {
  const start = commits.findIndex((commit) => commit.hash === hash);
  if (start === -1) return { hashes: new Set(), includedIn: [] };
  const descendants = new Set([hash]);
  const includedIn: GitGraphRef[] = [];
  for (let row = start; row >= 0; row -= 1) {
    const commit = commits[row]!;
    if (row !== start && !commit.parents.some((parent) => descendants.has(parent))) continue;
    descendants.add(commit.hash);
    includedIn.unshift(...commit.refs);
  }
  const ancestors = new Set(commits[start]!.parents);
  for (let row = start + 1; row < commits.length; row += 1) {
    const commit = commits[row]!;
    if (ancestors.has(commit.hash)) commit.parents.forEach((parent) => ancestors.add(parent));
  }
  return { hashes: new Set([...descendants, ...ancestors]), includedIn };
}

/** Ctrl+↑/↓: 화면에서 이웃한 커밋이 아니라 이 커밋의 자식이나 첫 부모로 간다. */
export function relatedRow(commits: readonly GitGraphCommit[], row: number, direction: "child" | "parent"): number | null {
  const commit = commits[row];
  if (!commit) return null;
  if (direction === "parent") {
    const found = commits.findIndex((candidate) => candidate.hash === commit.parents[0]);
    return found === -1 ? null : found;
  }
  for (let above = row - 1; above >= 0; above -= 1) {
    if (commits[above]!.parents[0] === commit.hash) return above;
  }
  for (let above = row - 1; above >= 0; above -= 1) {
    if (commits[above]!.parents.includes(commit.hash)) return above;
  }
  return null;
}

/** `2026-12-15 00:15` — 폭이 늘 같아 열이 흔들리지 않는다. */
export function commitDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** 새로 읽은 목록에서 전에 없던 커밋. 처음 읽었거나 겹치는 것이 없으면(다른 브랜치만 골랐다) 새 커밋이 아니다. */
export function freshCommits(before: readonly GitGraphCommit[], after: readonly GitGraphCommit[]): Set<string> {
  const known = new Set(before.map((commit) => commit.hash));
  const firstKnown = after.findIndex((commit) => known.has(commit.hash));
  // 아는 커밋보다 위에 있는 것만 본다. 아래쪽은 더 불러온 옛 커밋이다.
  return new Set(after.slice(0, Math.max(0, firstKnown)).map((commit) => commit.hash));
}
