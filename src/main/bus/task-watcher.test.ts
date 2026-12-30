import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionView } from "../../shared/api-types";
import type { DeliveryRecord } from "../../shared/delivery-types";
import type { StatusChip, TerminalStatus } from "../../shared/terminal-types";
import type { DeliveryRequest } from "../control/delivery-queue";
import { statusTopic, turnTopic, TurnPublisher } from "./session-topics";
import { TaskWatcher, WAIT_CHIP_KEY } from "./task-watcher";
import { TopicBus } from "./topic-bus";

function session(id: string, kind = "claude", status: TerminalStatus = "awaiting-input"): TerminalSessionView {
  return { id, kind, status, projectId: "p", name: id, title: null, pid: 1, cwd: "C:/x" } as unknown as TerminalSessionView;
}

function delivered(id: string, to: string, settledAt: number): DeliveryRecord {
  return { id, from: null, to, projectId: "p", text: "일", state: "delivered", reason: null, createdAt: settledAt, settledAt };
}

const T0 = Date.parse("2026-12-30T10:00:00Z");
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

describe("TaskWatcher", () => {
  let bus: TopicBus;
  let sessions: TerminalSessionView[];
  let sent: DeliveryRequest[];
  let heldRecords: DeliveryRecord[];
  let deliveryListener: (record: DeliveryRecord) => void;
  let chips: Map<string, StatusChip>;
  let enabled: boolean;
  let holdNotices: boolean;
  let watcher: TaskWatcher;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    bus = new TopicBus();
    sessions = [session("a"), session("b", "codex"), session("sh", "powershell")];
    sent = [];
    heldRecords = [];
    chips = new Map();
    enabled = true;
    holdNotices = false;
    watcher = new TaskWatcher({
      bus,
      sessions: () => sessions,
      enabled: () => enabled,
      isAgent: (kind) => kind === "claude" || kind === "codex",
      setChip: (id, chip) => chips.set(id, chip),
      clearChips: (id) => chips.delete(id),
      replyGraceMs: 4000,
      delivery: {
        enqueue: async (request) => {
          sent.push(request);
          const record: DeliveryRecord = {
            ...delivered(`n${sent.length}`, request.to, Date.now()),
            text: request.text,
            ...(holdNotices ? { state: "held" as const, settledAt: null } : {}),
          };
          if (holdNotices) heldRecords.push(record);
          return record;
        },
        edit: async (id, text) => {
          const record = heldRecords.find((candidate) => candidate.id === id);
          if (!record) return null;
          record.text = text;
          return record;
        },
        held: (sessionId) => heldRecords.filter((record) => sessionId === undefined || record.to === sessionId),
        onChange: (listener) => {
          deliveryListener = listener;
          return () => undefined;
        },
      },
    });
  });
  afterEach(() => {
    watcher.dispose();
    vi.useRealTimers();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);

  it("sends the target's reply back to the sender when the turn ends, once", async () => {
    watcher.watch("a", delivered("d1", "b", T0));
    expect(chips.get("a")).toEqual({ key: WAIT_CHIP_KEY, text: "대기 1", color: "blue" });
    expect(watcher.waitingOn("a")).toEqual(["b"]);

    bus.publish(turnTopic("b"), { phase: "prompt", at: iso(100), text: "일" });
    expect(sent).toEqual([]);
    bus.publish(turnTopic("b"), { phase: "reply", at: iso(5000), text: "다 고쳤습니다.", event: "Stop" });
    await flush();

    expect(sent).toEqual([{ to: "a", text: "[done b (codex)] 다 고쳤습니다.", raw: true }]);
    expect(chips.has("a")).toBe(false);
    expect(watcher.waitingOn("a")).toEqual([]);
    bus.publish(turnTopic("b"), { phase: "reply", at: iso(9000), text: "또 다른 턴", event: "Stop" });
    await flush();
    expect(sent).toHaveLength(1);
  });

  it("ignores a reply from before the hand-over and clips a long one with a pointer to the screen", async () => {
    watcher.watch("a", delivered("d1", "b", T0));
    bus.publish(turnTopic("b"), { phase: "reply", at: iso(-1000), text: "이전 턴", event: "Stop" });
    await flush();
    expect(sent).toEqual([]);

    bus.publish(turnTopic("b"), { phase: "reply", at: iso(2000), text: "가".repeat(700), event: "Stop" });
    await flush();
    expect(sent[0].text).toBe(`[done b (codex)] ${"가".repeat(600)}…\n(전체 화면: jk_read b)`);
  });

  it("starts counting only when a held hand-over is delivered, and drops the watch if it fails", async () => {
    const held: DeliveryRecord = { ...delivered("d1", "b", T0), state: "held", settledAt: null };
    watcher.watch("a", held);
    bus.publish(turnTopic("b"), { phase: "reply", at: iso(1000), text: "하던 일 끝", event: "Stop" });
    await flush();
    expect(sent).toEqual([]);

    deliveryListener({ ...held, state: "delivered", settledAt: T0 + 2000 });
    bus.publish(turnTopic("b"), { phase: "reply", at: iso(3000), text: "맡은 일 끝", event: "Stop" });
    await flush();
    expect(sent.map((request) => request.text)).toEqual(["[done b (codex)] 맡은 일 끝"]);

    watcher.watch("a", { ...held, id: "d2" });
    deliveryListener({ ...held, id: "d2", state: "failed", settledAt: T0 + 4000 });
    expect(watcher.waitingOn("a")).toEqual([]);
  });

  it("falls back to the status when no reply text comes, after a grace period", async () => {
    watcher.watch("a", delivered("d1", "b", T0));
    bus.publish(statusTopic("b"), "awaiting-input");
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([]);

    bus.publish(statusTopic("b"), "working");
    bus.publish(statusTopic("b"), "awaiting-approval");
    bus.publish(statusTopic("b"), "working");
    bus.publish(statusTopic("b"), "awaiting-input");
    await vi.advanceTimersByTimeAsync(3999);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.map((request) => request.text)).toEqual(["[done b (codex)] 맡긴 턴을 마쳤습니다. jk_read b 로 결과를 확인하세요."]);
  });

  it("tells the sender when the target exits, and says a turn was interrupted", async () => {
    watcher.watch("a", delivered("d1", "b", T0));
    bus.publish(statusTopic("b"), "exited");
    await flush();
    expect(sent[0].text).toBe("[exit b (codex)] 맡긴 세션이 끝났습니다 (exited). 답변을 받지 못했을 수 있습니다.");

    watcher.watch("a", delivered("d2", "b", T0));
    bus.publish(turnTopic("b"), { phase: "reply", at: iso(1000), text: null, event: "Interrupt" });
    await flush();
    expect(sent[1].text).toBe("[stopped b (codex)] 맡긴 턴이 중단됐습니다. jk_read b 로 화면을 확인하세요.");
  });

  it("skips the notice when the target answered the sender itself", async () => {
    watcher.watch("a", delivered("d1", "b", T0));
    watcher.noteDirectSend("b", "a");
    bus.publish(turnTopic("b"), { phase: "reply", at: iso(1000), text: "끝", event: "Stop" });
    await flush();
    expect(sent).toEqual([]);
    expect(chips.has("a")).toBe(false);
  });

  it("joins a second notice to one still held for the same sender", async () => {
    sessions = [...sessions, session("c")];
    holdNotices = true;
    watcher.watch("a", delivered("d1", "b", T0));
    watcher.watch("a", delivered("d2", "c", T0));
    bus.publish(turnTopic("b"), { phase: "reply", at: iso(1000), text: "b 끝", event: "Stop" });
    await flush();
    bus.publish(turnTopic("c"), { phase: "reply", at: iso(2000), text: "c 끝", event: "Stop" });
    await flush();
    expect(sent).toHaveLength(1);
    expect(heldRecords[0].text).toBe("[done b (codex)] b 끝\n\n[done c (claude)] c 끝");
  });

  it("watches agents only, never a session's own sends to itself, and nothing when turned off", async () => {
    watcher.watch("sh", delivered("d1", "b", T0));
    watcher.watch("a", delivered("d2", "sh", T0));
    watcher.watch("a", delivered("d3", "a", T0));
    enabled = false;
    watcher.watch("a", delivered("d4", "b", T0));
    expect(chips.size).toBe(0);
  });

  it("forgets the watches of a sender that exits", () => {
    watcher.watch("a", delivered("d1", "b", T0));
    bus.publish(statusTopic("a"), "exited");
    expect(watcher.targetsOf("a")).toEqual([]);
  });
});

describe("TurnPublisher", () => {
  it("publishes a prompt or a reply once, when its timestamp is new, in the order they happened", () => {
    const bus = new TopicBus();
    const seen: unknown[] = [];
    bus.subscribe("session/*/turn", (sample) => seen.push(sample.value));
    const publisher = new TurnPublisher(bus);
    const prompt = { text: "일", at: iso(0), turnKey: null, truncated: false };
    const reply = { text: "끝", at: iso(1000), event: "Stop", turnKey: null, truncated: false };

    publisher.publish({ sessionId: "s", lastPrompt: prompt, lastReply: null });
    publisher.publish({ sessionId: "s", lastPrompt: prompt, lastReply: null });
    publisher.publish({ sessionId: "s", lastPrompt: prompt, lastReply: reply });
    publisher.publish({ sessionId: "t", lastPrompt: prompt, lastReply: reply });

    expect(seen).toEqual([
      { phase: "prompt", at: iso(0), text: "일" },
      { phase: "reply", at: iso(1000), text: "끝", event: "Stop" },
      { phase: "prompt", at: iso(0), text: "일" },
      { phase: "reply", at: iso(1000), text: "끝", event: "Stop" },
    ]);
  });
});
