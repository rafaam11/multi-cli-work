import type { GitGraphCommit } from "@shared/git-graph-types";

export interface FindOptions {
  text: string;
  matchCase: boolean;
  regex: boolean;
}

/** 찾을 말이 없으면 null, 정규식이 틀렸으면 "invalid". */
export function findPattern({ text, matchCase, regex }: FindOptions): RegExp | null | "invalid" {
  if (!text) return null;
  try {
    const pattern = new RegExp(regex ? text : text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), matchCase ? "gu" : "giu");
    // `a*`처럼 빈 글에도 맞는 식은 모든 행에 걸린다. 찾은 것이 아니다.
    return pattern.test("") ? "invalid" : pattern;
  } catch {
    return "invalid";
  }
}

/** 커밋이 맞는 행들. 해시는 앞에서부터만 본다 — 가운데 글자가 우연히 맞은 것은 찾던 커밋이 아니다. */
export function findRows(commits: readonly GitGraphCommit[], pattern: RegExp): number[] {
  const hits = (text: string) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  };
  const startsAt = (text: string) => {
    pattern.lastIndex = 0;
    return pattern.exec(text)?.index === 0;
  };
  const rows: number[] = [];
  commits.forEach((commit, row) => {
    if (
      hits(commit.subject) ||
      hits(commit.authorName) ||
      hits(commit.authorEmail) ||
      commit.refs.some((ref) => hits(ref.name)) ||
      startsAt(commit.hash)
    ) {
      rows.push(row);
    }
  });
  return rows;
}

/** 맞은 글자를 표시하려고 나눈 조각. 홀수 번째가 맞은 곳이다. */
export function splitMatches(text: string, pattern: RegExp | null): string[] {
  if (!pattern) return [text];
  const parts: string[] = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(end, match.index), match[0]);
    end = match.index + match[0].length;
  }
  parts.push(text.slice(end));
  return parts;
}
