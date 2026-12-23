import { ASSISTANT_IDS } from "../../shared/assistant-types";
import type { Job, JobPolicies, JobState, JobWait } from "../../shared/job-types";

const NEXT: Record<JobState, readonly JobState[]> = {
  "awaiting-approval": ["queued", "rejected", "canceled"],
  queued: ["running", "failed", "canceled"],
  running: ["needs-answer", "review", "failed", "canceled"],
  "needs-answer": ["running", "review", "failed", "canceled"],
  review: ["running", "done", "canceled"],
  done: [],
  rejected: [],
  failed: [],
  canceled: [],
};

export interface JobChange { state: JobState; wait?: JobWait | null; question?: string | null; note?: string | null }

/** 허용되지 않은 전이면 던진다. 바뀐 것이 없으면 같은 객체를 돌려준다. */
export function moveJob(job: Job, change: JobChange, at: string): Job {
  const { state } = change;
  if (state !== job.state && !NEXT[job.state].includes(state)) {
    throw new Error(`Invalid job transition: ${job.state} -> ${state}`);
  }
  const asking = state === "needs-answer";
  const wait = asking ? (change.wait === undefined ? job.wait : change.wait) : null;
  const question = asking ? (change.question === undefined ? job.question : change.question) : null;
  const note = change.note === undefined ? job.note : change.note;
  if (asking && wait === null) throw new Error("needs-answer requires a wait reason");
  if (state === job.state && wait === job.wait && question === job.question && note === job.note) return job;
  // 이력에는 유지된 이전 note가 아니라 이번에 넘긴 것만 남긴다.
  const history = [...job.history, { at, state, note: change.note ?? null }];
  return { ...job, state, wait, question, note, history, updatedAt: at };
}

/** 모든 비서는 승인 필요에서 시작한다. */
export function defaultPolicies(): JobPolicies {
  return Object.fromEntries(
    ASSISTANT_IDS.map((id) => [id, { projectIds: [], kinds: [], autoStart: false, maxConcurrent: 1 }]),
  ) as unknown as JobPolicies;
}

/** 내가 만든 작업은 만든 것이 곧 승인이다. */
export function startsWithoutApproval(
  job: Pick<Job, "requester" | "projectId" | "kind">, policies: JobPolicies): boolean {
  if (job.requester === "me") return true;
  const policy = policies[job.requester];
  return policy.autoStart && policy.projectIds.includes(job.projectId) && policy.kinds.includes(job.kind);
}
