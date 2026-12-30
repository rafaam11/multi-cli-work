import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionView } from "../../shared/api-types";
import type { DeliveryRecord } from "../../shared/delivery-types";
import { TopicBus } from "./topic-bus";
import { MAX_SUBSCRIPTIONS, TopicSubscriptions, renderSampleValue } from "./topic-subscriptions";

function session(id: string, kind = "claude"): TerminalSessionView {
  return { id, kind, status: "awaiting-input", projectId: "p", name: id, title: null, pid: 1, cwd: "C:/x" } as unknown as TerminalSessionView;
}

describe("TopicSubscriptions", () => {
  let bus: TopicBus;
  let sent: Array<{ to: string; text: string }>;
  let subscriptions: TopicSubscriptions;
  let nextId: number;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    bus = new TopicBus();
    sent = [];
    nextId = 0;
    subscriptions = new TopicSubscriptions({
      bus,
      sessions: () => [session("a"), session("b", "codex"), session("far"), session("sh", "powershell")],
      delivery: {
        enqueue: async (request) => {
          sent.push({ to: request.to, text: request.text });
          return {} as DeliveryRecord;
        },
      },
      isAgent: (kind) => kind !== "powershell",
      sameScope: (_subscriber, other) => other !== "far",
      idFactory: () => `sub${++nextId}`,
      minIntervalMs: 30_000,
    });
  });
  afterEach(() => {
    subscriptions.dispose();
    vi.useRealTimers();
  });

  it("delivers one sample for a once subscription and names the session it is about", () => {
    subscriptions.subscribe("a", "session/*/status", true);
    bus.publish("session/b/status", "awaiting-input");
    bus.publish("session/b/status", "working");
    expect(sent).toEqual([{ to: "a", text: "[topic session/b/status b (codex)] awaiting-input" }]);
    expect(subscriptions.list("a")).toEqual([]);
  });

  it("keeps a session from hearing about itself or about a session outside its scope", () => {
    subscriptions.subscribe("a", "session/*/status", true);
    bus.publish("session/a/status", "working");
    bus.publish("session/far/status", "working");
    expect(sent).toEqual([]);
    expect(subscriptions.list("a")).toHaveLength(1);
  });

  it("paces a lasting subscription: the first sample at once, then the latest one per interval", () => {
    subscriptions.subscribe("a", "note/build", false);
    bus.publish("note/build", "1");
    bus.publish("note/build", "2");
    bus.publish("note/build", "3");
    expect(sent.map((item) => item.text)).toEqual(["[topic note/build] 1"]);
    vi.advanceTimersByTime(30_000);
    expect(sent.map((item) => item.text)).toEqual(["[topic note/build] 1", "[topic note/build] 3"]);
  });

  it("unsubscribes by id or pattern, replaces a repeated pattern, and limits how many a session holds", () => {
    const first = subscriptions.subscribe("a", "note/x", false);
    expect(subscriptions.subscribe("a", "note/x", true).id).not.toBe(first.id);
    expect(subscriptions.list("a")).toEqual([{ id: "sub2", pattern: "note/x", once: true }]);
    expect(subscriptions.unsubscribe("a", "note/x")).toBe(1);
    for (let index = 0; index < MAX_SUBSCRIPTIONS; index += 1) subscriptions.subscribe("a", `note/n${index}`, true);
    expect(() => subscriptions.subscribe("a", "note/extra", true)).toThrow(/10개/);
    subscriptions.dropSession("a");
    expect(subscriptions.list("a")).toEqual([]);
  });

  it("refuses a shell, an unknown session and a malformed pattern", () => {
    expect(() => subscriptions.subscribe("sh", "note/x", true)).toThrow(/에이전트/);
    expect(() => subscriptions.subscribe("nobody", "note/x", true)).toThrow(/에이전트/);
    expect(() => subscriptions.subscribe("a", "note//x", true)).toThrow(/패턴/);
  });

  it("renders turn samples and notes as one clipped line", () => {
    expect(renderSampleValue({ phase: "reply", at: "x", text: "다\n고쳤습니다" })).toBe("턴 끝남: 다 고쳤습니다");
    expect(renderSampleValue({ text: "빌드 통과", from: "빌더" })).toBe("빌드 통과 (from 빌더)");
    expect(renderSampleValue({ paths: ["src/a.ts", "b.md"] })).toBe("고친 파일: src/a.ts, b.md");
    expect([...renderSampleValue("가".repeat(900))].length).toBe(401);
  });
});
