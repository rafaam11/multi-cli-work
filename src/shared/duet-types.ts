/**
 * Duet 커밋 수신(2026-12-12). 클라우드에서 도는 Claude(Claude Duet, 클라우드 Claude Code)가 사용자의 레포에 올린
 * 커밋을 MCW가 받아 알림·홈·흐름 보기에 보인다. main의 감시기(src/main/duet/)는 원격을 `git fetch`만 하고
 * merge하지 않는다 — 반영은 지금처럼 사용자나 레포 최신화가 한다.
 *
 * 판정: 커밋 꼬리말 `Via: duet`이면 Duet, 없어도 작성자가 noreply@anthropic.com이면 "클라우드 Claude"로 본다.
 */

/** Duet이 커밋에 붙이는 꼬리말 키와 값. 대소문자는 가리지 않는다. */
export const DUET_TRAILER_KEY = "Via";
export const DUET_TRAILER_VALUE = "duet";
/** 꼬리말이 없을 때 클라우드 Claude로 보는 작성자 메일. */
export const CLOUD_CLAUDE_EMAIL = "noreply@anthropic.com";
/** 홈·흐름 보기가 보이는 기간. */
export const DUET_RECENT_MS = 24 * 60 * 60_000;

export type DuetCommitSource = "duet" | "cloud-claude";

export interface DuetCommit {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  /** 커밋 시각(ISO). */
  committedAt: string;
  source: DuetCommitSource;
  /** 아직 로컬 브랜치에 반영되지 않았다(HEAD..@{u}). */
  pending: boolean;
  /** 바꾼 파일(레포 기준 상대 경로, `/` 구분). 앞 몇 개만. */
  files: string[];
  /** files가 잘렸으면 원래 개수. */
  fileCount: number;
}

export interface DuetRepoState {
  /** 레포 최상위 경로(이 PC 기준). */
  path: string;
  /** 표시 이름(폴더 이름 또는 등록 이름). */
  label: string;
  branch: string | null;
  upstream: string | null;
  /** 최근 24시간의 Duet·클라우드 Claude 커밋, 새것 먼저. */
  commits: DuetCommit[];
  /** 아직 반영 안 된 Duet 커밋이 바꾼 파일 ∩ 로컬 미커밋 변경. 비어 있으면 겹침 없음. */
  overlap: string[];
  checkedAt: string;
  /** 마지막 fetch 실패 사유. 실패해도 로컬에 있는 원격 추적 브랜치로 판정은 한다. */
  error: string | null;
}

export interface DuetSnapshot {
  enabled: boolean;
  intervalMinutes: number;
  /** 마지막으로 한 바퀴를 끝낸 시각. 아직 없으면 null. */
  lastRunAt: string | null;
  running: boolean;
  /** Duet 커밋이 있거나 겹침이 있는 레포만. */
  repos: DuetRepoState[];
}

export const EMPTY_DUET_SNAPSHOT: DuetSnapshot = {
  enabled: false,
  intervalMinutes: 5,
  lastRunAt: null,
  running: false,
  repos: [],
};

/** 레포 하나의 요약 수: 받을 커밋, 최근 커밋, 겹친 파일. */
export function duetRepoCounts(repo: Pick<DuetRepoState, "commits" | "overlap">): {
  pending: number;
  recent: number;
  overlap: number;
} {
  return {
    pending: repo.commits.filter((commit) => commit.pending).length,
    recent: repo.commits.length,
    overlap: repo.overlap.length,
  };
}

/** 비교용 경로 키: 구분자를 `/`로, 끝 구분자 제거, Windows 드라이브 경로는 소문자. */
export function duetPathKey(candidate: string): string {
  let key = candidate.replace(/\\/g, "/");
  while (key.length > 1 && key.endsWith("/") && !/^[A-Za-z]:\/$/.test(key)) key = key.slice(0, -1);
  return /^[A-Za-z]:/.test(key) || key.startsWith("//") ? key.toLowerCase() : key;
}

/** 이 경로(세션 cwd 등)가 들어 있는 레포. 가장 깊은 레포를 고른다. */
export function duetRepoForPath<T extends Pick<DuetRepoState, "path">>(repos: readonly T[], candidate: string | null | undefined): T | null {
  if (!candidate) return null;
  const key = duetPathKey(candidate);
  let best: T | null = null;
  let bestLength = -1;
  for (const repo of repos) {
    const repoKey = duetPathKey(repo.path);
    const inside = key === repoKey || key.startsWith(repoKey.endsWith("/") ? repoKey : `${repoKey}/`);
    if (inside && repoKey.length > bestLength) {
      best = repo;
      bestLength = repoKey.length;
    }
  }
  return best;
}

/**
 * 흐름 보기(데스크톱·폰)에 싣는 요약. 경로·파일 이름은 빼고 레포 이름과 개수만 — 폰에는 이만큼만 간다.
 */
export interface DuetFlowSummary {
  repos: Array<{
    label: string;
    pending: number;
    recent: number;
    overlap: number;
    /** 가장 최근 커밋의 제목·시각. */
    latestSubject: string | null;
    latestAt: string | null;
  }>;
  /** 최근 커밋 sha 전체(신호용). 새 sha가 나타나면 Duet → MCW 신호를 한 번 보낸다. */
  shas: string[];
}

export function duetFlowSummary(snapshot: DuetSnapshot | null | undefined): DuetFlowSummary | null {
  if (!snapshot || !snapshot.enabled) return null;
  return {
    repos: snapshot.repos.map((repo) => ({
      label: repo.label,
      ...duetRepoCounts(repo),
      latestSubject: repo.commits[0]?.subject ?? null,
      latestAt: repo.commits[0]?.committedAt ?? null,
    })),
    shas: snapshot.repos.flatMap((repo) => repo.commits.map((commit) => commit.sha)),
  };
}

/** 지난번 요약에 없던 sha가 있으면 true. 처음(이전이 null)은 알리지 않는다. */
export function duetHasNewCommits(previous: DuetFlowSummary | null, next: DuetFlowSummary | null): boolean {
  if (!previous || !next) return false;
  const known = new Set(previous.shas);
  return next.shas.some((sha) => !known.has(sha));
}
