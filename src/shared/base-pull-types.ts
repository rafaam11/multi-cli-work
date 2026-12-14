import type { RepoFailKind, RepoSkipReason } from "./repo-sync-types";

/**
 * 패인 머리줄의 "최신 dev·main 받기" 버튼. 레포 일괄 최신화(repo-sync)는 현재 브랜치의 upstream만 앞으로 감지만,
 * 이 버튼은 작업 브랜치에 원격의 최신 dev·main을 합치는 것까지 한다.
 */

/** 받아 올 수 있는 기준 브랜치. 작업 브랜치에서는 이 순서로 원격에 있는 첫 번째를 고른다. */
export const BASE_BRANCHES = ["dev", "main", "master"] as const;

/** 지금 누르면 무엇을 받는지. `branch`가 `base`와 같으면 그 브랜치를 앞으로 감고, 다르면 합친다. */
export interface BasePullTarget {
  branch: string;
  base: string;
  remote: string;
}

export type BasePullSkipReason =
  | Extract<RepoSkipReason, "not-a-repo" | "in-progress-op" | "dirty" | "diverged">
  /** 원격에 받을 dev·main·master가 없거나 detached HEAD다. */
  | "no-base"
  /** 합치면 충돌한다. 작업 파일은 건드리지 않았다. */
  | "conflict"
  /** 커밋하지 않은 파일을 덮어써야 해서 git이 멈췄다. 작업 파일은 그대로다. */
  | "overlap";

export interface BasePullResult {
  /** `updated`는 fast-forward, `merged`는 merge 커밋을 만든 것이다. */
  status: "updated" | "merged" | "up-to-date" | "skipped" | "failed";
  target: BasePullTarget | null;
  /** 이번에 들어온 커밋 수. */
  commits?: number;
  ahead?: number;
  behind?: number;
  reason?: BasePullSkipReason;
  /** `conflict`·`overlap`일 때 걸린 파일(레포 기준 상대 경로). */
  files?: string[];
  failKind?: RepoFailKind;
  error?: string;
}
