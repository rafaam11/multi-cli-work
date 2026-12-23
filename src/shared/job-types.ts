/** 비서나 내가 맡긴 작업. main(src/main/jobs/)이 보호된 CLI 세션에서 돌린다. */
import type { AssistantId } from "./assistant-types";
import type { HumanController } from "./session-control";

export type JobKind = "research" | "artifact" | "code";
export type JobAgent = "claude" | "codex";
export type JobRequester = "me" | AssistantId;
export type JobState =
  | "awaiting-approval" | "queued" | "running" | "needs-answer" | "review"
  | "done" | "rejected" | "failed" | "canceled";
/** 답 필요의 이유. question이면 Job.question에 글이 있다. */
export type JobWait =
  | "question" | "permission" | "folder-trust" | "app-restart" | "session-ended" | "stopped" | "prompt-failed";
export interface JobEvent { at: string; state: JobState; note: string | null }

export interface Job {
  /** "job-" + 16진수 8자 */
  id: string;
  title: string;
  requester: JobRequester;
  request: string;
  /** sha256(request) */
  requestHash: string;
  projectId: string;
  kind: JobKind;
  agent: JobAgent;
  state: JobState;
  /** needs-answer일 때만 */
  wait: JobWait | null;
  question: string | null;
  /** 마지막 진행, 실패·거절 이유 */
  note: string | null;
  sessionId: string | null;
  cwd: string | null;
  worktreeId: string | null;
  promptDelivered: boolean;
  result: { summary: string; files: string[] } | null;
  approvedBy: HumanController | { kind: "policy" } | null;
  history: JobEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface JobPolicy { projectIds: string[]; kinds: JobKind[]; autoStart: boolean; maxConcurrent: number }
export type JobPolicies = Record<AssistantId, JobPolicy>;
export interface JobsSnapshot { jobs: Job[]; error: string | null }
export interface CreateJobInput { title: string; request: string; projectId: string; kind: JobKind; agent: JobAgent }

export const JOB_STATE_LABELS: Record<JobState, string> = {
  "awaiting-approval": "승인 대기",
  queued: "대기열",
  running: "실행 중",
  "needs-answer": "답 필요",
  review: "검토",
  done: "완료",
  rejected: "거절",
  failed: "실패",
  canceled: "취소",
};

export const JOB_WAIT_LABELS: Record<JobWait, string> = {
  question: "질문",
  permission: "승인 카드",
  "folder-trust": "폴더 신뢰 확인",
  "app-restart": "앱 재시작",
  "session-ended": "세션 종료",
  stopped: "보고 없이 멈춤",
  "prompt-failed": "첫 지시 전달 실패",
};

export const JOB_KIND_LABELS: Record<JobKind, string> = {
  research: "조사",
  artifact: "결과물",
  code: "코드 수정",
};

export function isJobFinished(state: JobState): boolean {
  return state === "done" || state === "rejected" || state === "failed" || state === "canceled";
}
