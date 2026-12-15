import type { GitGraphHead, GitGraphRef } from "@shared/git-graph-types";

export type RefLabel =
  | { kind: "head"; key: string; text: string }
  /** 로컬 브랜치. 같은 커밋에 있는 같은 이름의 원격 브랜치는 `remotes`로 합친다. */
  | { kind: "branch"; key: string; text: string; current: boolean; remotes: string[] }
  | { kind: "remote"; key: string; text: string; remote: string; branch: string }
  | { kind: "tag"; key: string; text: string }
  | { kind: "stash"; key: string; text: string };

const ORDER: Record<RefLabel["kind"], number> = { head: 0, branch: 1, remote: 2, tag: 3, stash: 4 };

export function refLabels(refs: readonly GitGraphRef[], head: GitGraphHead | null): RefLabel[] {
  const locals = new Set(refs.filter((ref) => ref.kind === "local").map((ref) => ref.name));
  const remoteBranch = (ref: GitGraphRef) => ref.name.slice((ref.remote ?? "").length + 1);
  const labels = refs.flatMap((ref): RefLabel[] => {
    switch (ref.kind) {
      case "head":
        return [{ kind: "head", key: ref.fullName, text: "HEAD" }];
      case "local": {
        const remotes = refs.filter((other) => other.kind === "remote" && remoteBranch(other) === ref.name).map((other) => other.remote ?? "");
        return [{ kind: "branch", key: ref.fullName, text: ref.name, current: head?.branch === ref.name, remotes }];
      }
      case "remote":
        return locals.has(remoteBranch(ref))
          ? []
          : [{ kind: "remote", key: ref.fullName, text: ref.name, remote: ref.remote ?? "", branch: remoteBranch(ref) }];
      default:
        return [{ kind: ref.kind, key: ref.fullName, text: ref.name }];
    }
  });
  const rank = (label: RefLabel) => (label.kind === "branch" && label.current ? -1 : ORDER[label.kind]);
  return labels.sort((a, b) => rank(a) - rank(b));
}

/** 이름표 하나가 이보다 길면 말줄임한다. 전체 이름은 툴팁에 있다. */
export const MAX_LABEL_WIDTH = 190;
const LABEL_CHROME = 26;
const LABEL_GAP = 4;
const MORE_WIDTH = 34;
const MIN_BUDGET = 130;

/** 글자를 재지 않고 어림한다 — 행마다 DOM을 재면 스크롤이 끊긴다. 틀려도 이름표가 말줄임될 뿐이다. */
function textWidth(text: string): number {
  let width = 0;
  for (const character of text) width += character.codePointAt(0)! > 0x2e7f ? 11 : 6.2;
  return width;
}

export function labelWidth(label: RefLabel): number {
  const remotes = label.kind === "branch" ? label.remotes.reduce((sum, remote) => sum + textWidth(remote) + 11, 0) : 0;
  return Math.min(MAX_LABEL_WIDTH, LABEL_CHROME + textWidth(label.text) + remotes);
}

/** 설명 열의 절반까지만 이름표에 주고 나머지는 `+N`으로 접는다. 커밋 제목이 밀려나지 않는다. */
export function fitLabels(labels: readonly RefLabel[], descriptionWidth: number): { shown: RefLabel[]; hidden: RefLabel[] } {
  const budget = Math.max(MIN_BUDGET, descriptionWidth / 2);
  let used = 0;
  let count = 0;
  for (const label of labels) {
    const rest = labels.length - count - 1;
    const next = used + labelWidth(label) + LABEL_GAP;
    // 첫 이름표는 늘 보인다. 길면 그 안에서 말줄임된다.
    if (count > 0 && next + (rest > 0 ? MORE_WIDTH : 0) > budget) break;
    used = next;
    count += 1;
  }
  return { shown: labels.slice(0, count), hidden: labels.slice(count) };
}
