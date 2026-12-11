// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionView } from "../../shared/api-types";
import type { BoardMessage } from "../../shared/board-types";
import type { CrossPcEntry, DriveStatus } from "../../shared/cross-pc-types";
import type { LocalSessionRecord } from "../../shared/handoff-types";
import type { LinearFlowSummary } from "../../shared/linear-types";
import type { RemoteFlowSignal, RemoteFlowSnapshot } from "../../shared/remote-flow-types";
import { flowJk, flowPcs, flowRecord, FLOW_PROMPT_MAX, RemoteFlowFeed, type RemoteFlowFeedSource } from "./remote-flow-feed";

const session = (id: string, projectId: string | null, overrides: Partial<TerminalSessionView> = {}): TerminalSessionView => ({
  id,
  projectId,
  tool: null,
  title: null,
  name: null,
  kind: "claude",
  cwd: "C:/work",
  providerConversationId: null,
  interruptedByShutdown: false,
  createdAt: "2026-12-11T00:00:00.000Z",
  updatedAt: "2026-12-11T00:00:00.000Z",
  status: "working",
  pid: 1,
  exitCode: null,
  ...overrides,
});

const record = (sessionId: string, overrides: Partial<LocalSessionRecord> = {}): LocalSessionRecord => ({
  sessionId,
  kind: "claude",
  provider: null,
  label: "Claude",
  status: "working",
  cwd: "C:/work",
  projectId: "p1",
  providerConversationId: null,
  lastPrompt: { text: "테스트 고쳐 줘", at: "2026-12-11T01:00:00.000Z", turnKey: null, truncated: false },
  lastReply: { text: "고쳤습니다\n둘째 줄", at: "2026-12-11T01:01:00.000Z", event: "stop", turnKey: null, truncated: false },
  replyMatchesPrompt: true,
  git: { branch: "main", head: "abc", remote: null, changedCount: 3, ahead: 1, behind: 0 } as LocalSessionRecord["git"],
  updatedAt: "2026-12-11T01:01:00.000Z",
  closedAt: null,
  ...overrides,
});

const message = (overrides: Partial<BoardMessage> = {}): BoardMessage => ({
  id: "m1",
  projectId: "p1",
  author: { kind: "session", sessionId: "s1", name: "Claude", agent: "claude" },
  kind: "direct",
  text: "리뷰 부탁해",
  to: [{ sessionId: "s2", name: "Codex", agent: "codex", delivery: "delivered", deliveryId: "d1" }],
  createdAt: "2026-12-11T01:00:00.000Z",
  ...overrides,
});

const pcEntry = (overrides: Partial<CrossPcEntry> = {}): CrossPcEntry => ({
  hostId: "pc-b",
  pcName: "노트북",
  appVersion: "1.71.0",
  online: true,
  writtenAt: "2026-12-11T01:00:00.000Z",
  sessions: [
    {
      sessionId: "r1",
      kind: "claude",
      provider: null,
      label: "Claude",
      status: "idle",
      lastActivityAt: "2026-12-11T00:50:00.000Z",
      closedAt: null,
      project: { name: "mcw", path: "multi-cli-work", pathKind: "logical" },
      workProject: null,
      git: null,
      lastPrompt: { text: "비밀 요청 문구", at: "2026-12-11T00:50:00.000Z" },
      lastReplyAt: null,
    },
  ],
  ...overrides,
});

const drive: DriveStatus = { state: "ok", base: "G:/", hostId: "pc-a", pcName: "데스크톱", lastPublishedAt: "2026-12-11T01:00:00.000Z", lastError: null };

const linear: LinearFlowSummary = { configured: true, lastError: null, prjKeyByProject: {}, projects: [] };

function source(overrides: Partial<RemoteFlowFeedSource> = {}): RemoteFlowFeedSource {
  return {
    sessions: () => [session("s1", "p1"), session("s2", "p1", { kind: "codex" }), session("t1", null)],
    projects: async () => [
      { id: "p1", rootPath: "C:/work/mcw", displayName: "mcw" },
      { id: "p-unused", rootPath: "C:/secret/other", displayName: "other" },
    ],
    workProjects: async () => [
      { id: "wp", name: "바이브코딩", members: [{ projectId: "p1", role: "repo" }] },
      { id: "wp-unused", name: "다른 업무", members: [{ projectId: "p-unused", role: "repo" }] },
    ],
    agents: async () => [{ id: "claude", label: "Claude Code" }],
    excludedWorkProjects: () => ["wp"],
    records: () => [record("s1"), record("gone")],
    board: async () => [message()],
    drive: () => drive,
    pcs: () => [pcEntry()],
    hostLinks: async () => ({ "pc-b": "off" as const }),
    linear: vi.fn(async () => linear),
    appVersion: "1.71.0",
    ...overrides,
  };
}

function listener() {
  const snapshots: RemoteFlowSnapshot[] = [];
  const signals: RemoteFlowSignal[][] = [];
  return {
    snapshots,
    signals,
    value: { snapshot: (flow: RemoteFlowSnapshot) => snapshots.push(flow), signals: (batch: RemoteFlowSignal[]) => signals.push(batch) },
  };
}

/**
 * 곧 돌 타이머와 그 뒤 약속들만 돌린다(1ms씩 10번) — 새로 고침 간격(refreshMs)까지 시계를 당기지 않게.
 * 가짜 타이머는 틱 도중에 건 0ms 타이머를 1ms 뒤로 미룬다.
 */
async function settle(): Promise<void> {
  for (let round = 0; round < 10; round += 1) await vi.advanceTimersByTimeAsync(1);
}

afterEach(() => vi.useRealTimers());

describe("remote flow helpers", () => {
  it("cuts prompts, keeps a reply excerpt and carries git counts", () => {
    const long = "가".repeat(FLOW_PROMPT_MAX + 20);
    const flow = flowRecord(record("s1", { lastPrompt: { text: long, at: "t", turnKey: null, truncated: false } }));
    expect(Array.from(flow.lastPrompt!.text)).toHaveLength(FLOW_PROMPT_MAX + 1);
    expect(flow.lastReply).toEqual({ text: "고쳤습니다\n둘째 줄", at: "2026-12-11T01:01:00.000Z" });
    expect(flow).toMatchObject({ branch: "main", changedCount: 3, ahead: 1, behind: 0 });
    expect(flowRecord(record("s1", { git: null, lastPrompt: null, lastReply: null }))).toEqual({
      branch: null,
      changedCount: null,
      ahead: null,
      behind: null,
      lastPrompt: null,
      lastReply: null,
    });
  });

  it("drops the agent and delivery details from jk messages", () => {
    expect(flowJk(message())).toEqual({
      id: "m1",
      author: { kind: "session", sessionId: "s1", name: "Claude" },
      to: [{ sessionId: "s2", name: "Codex" }],
      text: "리뷰 부탁해",
      createdAt: "2026-12-11T01:00:00.000Z",
    });
    expect(flowJk(message({ author: { kind: "user" } })).author).toEqual({ kind: "user" });
  });

  it("strips the last prompt from other PCs", () => {
    const [entry] = flowPcs([pcEntry()]);
    expect(entry!.sessions[0]).not.toHaveProperty("lastPrompt");
    expect(entry!.sessions[0]!.label).toBe("Claude");
  });
});

describe("RemoteFlowFeed", () => {
  it("builds one snapshot limited to the folders and sessions on screen", async () => {
    vi.useFakeTimers();
    const feed = new RemoteFlowFeed({ source: source() });
    const first = listener();
    feed.subscribe(first.value);
    await settle();
    expect(first.snapshots).toHaveLength(1);
    const flow = first.snapshots[0]!;
    expect(flow.sessions.map((item) => item.id)).toEqual(["s1", "s2", "t1"]);
    expect(flow.sessions[0]).toEqual({
      id: "s1",
      projectId: "p1",
      kind: "claude",
      status: "working",
      createdAt: "2026-12-11T00:00:00.000Z",
      name: null,
      title: null,
      tool: null,
    });
    expect(flow.projects).toEqual([{ id: "p1", rootPath: "C:/work/mcw", displayName: "mcw" }]);
    expect(flow.workProjects).toEqual([{ id: "wp", name: "바이브코딩" }]);
    expect(flow.projectMembership).toEqual({ p1: { workProjectId: "wp", role: "repo" } });
    expect(flow.excludedWorkProjects).toEqual(["wp"]);
    expect(Object.keys(flow.records)).toEqual(["s1"]);
    expect(Object.keys(flow.latestJk).sort()).toEqual(["s1", "s2"]);
    expect(flow.drive).toEqual({ state: "ok", lastPublishedAt: "2026-12-11T01:00:00.000Z", lastError: null });
    expect(flow.pcs[0]!.sessions[0]).not.toHaveProperty("lastPrompt");
    expect(JSON.stringify(flow)).not.toContain("C:/secret/other");
    expect(JSON.stringify(flow)).not.toContain("비밀 요청 문구");
    feed.dispose();
  });

  it("throttles notifications into one snapshot and stops when the last subscriber leaves", async () => {
    vi.useFakeTimers();
    const sessions = vi.fn(() => [session("s1", "p1")]);
    const feed = new RemoteFlowFeed({ source: source({ sessions }), throttleMs: 1000, refreshMs: 60_000 });
    const first = listener();
    const off = feed.subscribe(first.value);
    await settle();
    expect(sessions).toHaveBeenCalledTimes(1);
    feed.notify();
    feed.notify();
    feed.notify();
    await vi.advanceTimersByTimeAsync(980);
    expect(sessions).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(sessions).toHaveBeenCalledTimes(2);
    expect(first.snapshots).toHaveLength(2);

    // 두 번째 구독자는 만들어 둔 한 장을 곧바로 받는다.
    const second = listener();
    const offSecond = feed.subscribe(second.value);
    expect(second.snapshots).toHaveLength(1);
    off();
    offSecond();
    expect(feed.subscriberCount).toBe(0);
    feed.notify();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sessions).toHaveBeenCalledTimes(2);
  });

  it("refreshes on its own timer while subscribed", async () => {
    vi.useFakeTimers();
    const sessions = vi.fn(() => [session("s1", "p1")]);
    const feed = new RemoteFlowFeed({ source: source({ sessions }), throttleMs: 1000, refreshMs: 30_000 });
    feed.subscribe(listener().value);
    await settle();
    const before = sessions.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000 + 1000);
    expect(sessions.mock.calls.length).toBeGreaterThan(before);
    feed.dispose();
  });

  it("sends board signals at once, once per delivery", async () => {
    vi.useFakeTimers();
    const feed = new RemoteFlowFeed({ source: source() });
    const first = listener();
    feed.boardMessage(message());
    expect(first.signals).toHaveLength(0);
    feed.subscribe(first.value);
    feed.boardMessage(message());
    feed.boardMessage(message({ id: "m1-copy" }));
    expect(first.signals).toEqual([[{ from: "session:s1", to: "session:s2", tone: "message", key: "delivery:d1" }]]);
    feed.dispose();
  });

  it("asks Linear again only when the folders change or the summary is old", async () => {
    vi.useFakeTimers();
    let current = [session("s1", "p1")];
    const ask = vi.fn(async () => linear);
    const feed = new RemoteFlowFeed({ source: source({ sessions: () => current, linear: ask }), throttleMs: 0, linearMs: 60_000 });
    const first = listener();
    feed.subscribe(first.value);
    await settle();
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(["p1"]);
    expect(first.snapshots.at(-1)!.linear).toEqual(linear);
    feed.notify();
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    current = [session("s1", "p1"), session("s3", "p2")];
    feed.notify();
    await settle();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenLastCalledWith(["p1", "p2"]);
    feed.dispose();
  });

  it("falls back to empty values when a source fails", async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    const feed = new RemoteFlowFeed({
      source: source({
        projects: async () => {
          throw new Error("registry");
        },
        drive: () => {
          throw new Error("drive");
        },
      }),
      log,
    });
    const first = listener();
    feed.subscribe(first.value);
    await settle();
    expect(first.snapshots[0]!.projects).toEqual([]);
    expect(first.snapshots[0]!.drive).toEqual({ state: "off", lastPublishedAt: null, lastError: null });
    expect(log).toHaveBeenCalled();
    feed.dispose();
  });
});
