import { describe, expect, it } from "vitest";
import { ASSISTANTS, type AssistantId } from "../../shared/assistant-types";
import { isJobFinished, type Job, type JobState } from "../../shared/job-types";
import { defaultPolicies, moveJob, startsWithoutApproval } from "./job-state";

const AT = "2026-12-23T01:00:00.000Z";
const LATER = "2026-12-23T02:00:00.000Z";

const NEXT: Record<JobState, JobState[]> = {
  "awaiting-approval": ["queued", "rejected", "canceled"],
  queued: ["running", "failed", "canceled"],
  running: ["needs-answer", "review", "failed", "canceled"],
  "needs-answer": ["running", "review", "failed", "canceled"],
  review: ["running", "done", "canceled"],
  done: [], rejected: [], failed: [], canceled: [],
};
const STATES = Object.keys(NEXT) as JobState[];
const ALL_PAIRS = STATES.flatMap((from) => STATES.map((to): [JobState, JobState] => [from, to]));

function job(patch: Partial<Job> = {}): Job {
  const state = patch.state ?? "queued";
  return {
    id: "job-0000abcd",
    title: "title",
    requester: "me",
    request: "request",
    requestHash: "hash",
    projectId: "p",
    kind: "research",
    agent: "claude",
    state,
    wait: state === "needs-answer" ? "stopped" : null,
    question: null,
    note: null,
    sessionId: null,
    cwd: null,
    worktreeId: null,
    promptDelivered: false,
    result: null,
    approvedBy: null,
    history: [],
    createdAt: AT,
    updatedAt: AT,
    ...patch,
  };
}

describe("상태 전이", () => {
  it.each(ALL_PAIRS)("%s → %s", (from, to) => {
    if (from === to) {
      const before = job({ state: from });
      expect(moveJob(before, { state: to }, LATER)).toBe(before);
      return;
    }
    const wait = to === "needs-answer" ? "permission" : undefined;
    const act = () => moveJob(job({ state: from }), { state: to, wait }, LATER);
    if (NEXT[from].includes(to)) expect(act().state).toBe(to);
    else expect(act).toThrow();
  });

  it("답 필요를 벗어나면 이유와 질문을 지운다", () => {
    const asked = job({ state: "needs-answer", wait: "question", question: "어느 색?" });
    expect(moveJob(asked, { state: "running" }, AT)).toMatchObject({ wait: null, question: null });
  });

  it("바뀔 때마다 이력을 더하고, 같은 내용이면 더하지 않는다", () => {
    const next = moveJob(job({ state: "queued", history: [] }), { state: "running" }, AT);
    expect(next.history).toEqual([{ at: AT, state: "running", note: null }]);
    expect(moveJob(next, { state: "running" }, LATER)).toBe(next);
  });

  it.each([
    ["wait", { wait: "permission" as const }],
    ["question", { question: "어느 색?" }],
    ["note", { note: "half done" }],
  ])("같은 상태에서 %s만 바뀌어도 변경이다", (_field, patch) => {
    const before = job({ state: "needs-answer" });
    const next = moveJob(before, { state: "needs-answer", ...patch }, LATER);
    expect(next).toMatchObject({ ...patch, updatedAt: LATER });
    expect(next.history).toHaveLength(1);
  });

  it("생략한 값은 그대로 둔다", () => {
    const asked = job({ state: "needs-answer", wait: "question", question: "어느 색?", note: "half done" });
    expect(moveJob(asked, { state: "needs-answer" }, LATER)).toBe(asked);
    expect(moveJob(asked, { state: "running" }, LATER).note).toBe("half done");
  });

  it("이력에는 그때 넘긴 note만 남긴다", () => {
    const next = moveJob(job({ state: "running", note: "half done" }), { state: "failed" }, AT);
    expect(next.history).toEqual([{ at: AT, state: "failed", note: null }]);
    const reasoned = moveJob(job({ state: "running" }), { state: "failed", note: "boom" }, AT);
    expect(reasoned.history).toEqual([{ at: AT, state: "failed", note: "boom" }]);
  });

  it("이유 없이 답 필요가 되면 던진다", () => {
    expect(() => moveJob(job({ state: "running" }), { state: "needs-answer" }, AT)).toThrow();
    expect(() => moveJob(job({ state: "needs-answer" }), { state: "needs-answer", wait: null }, AT)).toThrow();
  });

  it("답 필요가 아니면 이유와 질문을 받지 않는다", () => {
    const next = moveJob(job(), { state: "running", wait: "question", question: "?" }, AT);
    expect(next).toMatchObject({ wait: null, question: null });
  });

  it("입력한 작업은 바꾸지 않는다", () => {
    const before = job({ state: "queued" });
    const copy = structuredClone(before);
    moveJob(before, { state: "running", note: "go" }, LATER);
    expect(before).toEqual(copy);
  });

  it.each(STATES)("%s의 종료 여부는 다음 전이가 없는지와 같다", (state) => {
    expect(isJobFinished(state)).toBe(NEXT[state].length === 0);
  });
});

describe("권한표", () => {
  it("비서의 초기 권한은 모두 승인 필요, 내 작업은 바로 시작", () => {
    for (const requester of Object.keys(ASSISTANTS) as AssistantId[])
      expect(startsWithoutApproval({ requester, projectId: "p", kind: "research" }, defaultPolicies())).toBe(false);
    expect(startsWithoutApproval({ requester: "me", projectId: "p", kind: "code" }, defaultPolicies())).toBe(true);
  });

  it("초기값은 비서마다 비어 있고 동시 1개", () => {
    const policies = defaultPolicies();
    expect(Object.keys(policies).sort()).toEqual(Object.keys(ASSISTANTS).sort());
    for (const policy of Object.values(policies))
      expect(policy).toEqual({ projectIds: [], kinds: [], autoStart: false, maxConcurrent: 1 });
  });

  it.each([
    [{ autoStart: true, projectIds: ["p"], kinds: ["research" as const] }, true],
    [{ autoStart: false, projectIds: ["p"], kinds: ["research" as const] }, false],
    [{ autoStart: true, projectIds: ["other"], kinds: ["research" as const] }, false],
    [{ autoStart: true, projectIds: ["p"], kinds: ["code" as const] }, false],
  ])("권한표는 폴더·종류·자동 시작이 모두 맞아야 통과", (policy, expected) => {
    const policies = { ...defaultPolicies(), duet: { ...defaultPolicies().duet, ...policy } };
    expect(startsWithoutApproval({ requester: "duet", projectId: "p", kind: "research" }, policies)).toBe(expected);
  });
});
