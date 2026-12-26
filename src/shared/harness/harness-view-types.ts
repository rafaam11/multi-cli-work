import type { DoctorSection } from "./doctor-types";
import type { InstallEvent, InstallRunResult, InstallStep } from "./install-types";

/** 비교 대상. 앱에 든 기본 목록이거나 Drive에 올라온 PC의 hostId다. */
export const HARNESS_BUILTIN_SOURCE = "builtin";

export interface HarnessPc {
  hostId: string;
  pcName: string;
  /** 마지막으로 올린 시각. 파일이 깨졌으면 null. */
  updatedAt: string | null;
  /** 7일 넘게 갱신이 없다. */
  stale: boolean;
  self: boolean;
  /** 읽지 못한 이유. 있으면 비교 대상으로 고를 수 없다. */
  error?: string;
}

export interface HarnessState {
  /** Drive 공유 폴더를 쓸 수 있는지. */
  driveReady: boolean;
  /** 지금 쓰는 Drive 공유 폴더. 이 폴더가 곧 사용자 구분이다. */
  location: string | null;
  /** 이 PC의 목록을 Drive에 올리는지. 기본은 꺼짐. */
  publish: boolean;
  /** 올리기를 켠 Drive와 지금 Drive가 달라 올리지 않고 있다. 다시 켜야 이어진다. */
  publishPaused: boolean;
  publishError: string | null;
  pcs: HarnessPc[];
  running: boolean;
}

/** 다른 PC로 옮기지 않은 항목. 값은 담지 않는다. */
export interface HarnessSkippedItem {
  section: DoctorSection;
  name: string;
  reason: string;
}

export interface HarnessOwnItem {
  id: string;
  section: DoctorSection;
  title: string;
}

export interface HarnessComparison {
  /** 적용할 때 되돌려 보내는 지문. 그 사이 달라졌으면 적용을 거절한다. */
  token: string;
  source: string;
  steps: InstallStep[];
  onlyHere: HarnessOwnItem[];
  /** 고른 PC가 올리지 못한 항목. 필요하면 직접 설치한다. */
  skipped: HarnessSkippedItem[];
}

export interface HarnessPublishPreview {
  files: { path: string; text: string }[];
  skipped: HarnessSkippedItem[];
}

export type HarnessEvent = InstallEvent | { type: "state" };
export type { InstallRunResult, InstallStep };
