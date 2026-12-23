// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MobileAttentionStore } from "./mobile-attention-store";
import type { TerminalSessionView } from "../../shared/api-types";
import type { TerminalEvent } from "../../shared/terminal-types";
import {
  REMOTE_CLOSE,
  REMOTE_PROTOCOL_VERSION,
  type RemoteMirror,
  type RemotePending,
  type RemoteServerMessage,
  type RemoteSessionSummary,
  type RemoteTurn,
} from "../../shared/remote-types";
import { RemoteSessionHub, toRemoteTurn, type RemoteHubFlowSource, type RemoteHubOptions } from "./remote-session-hub";
import type { RemoteFlowListener } from "./remote-flow-feed";
import type { RemoteFlowSnapshot } from "../../shared/remote-flow-types";
import type { RemoteAssistantSnapshot, RemoteSendResult } from "../../shared/remote-assistant-types";
import { TerminalSizeArbiter } from "./size-arbiter";
import { SessionControl } from "../session-control/session-control";
import { CONTROL_REFUSED, VIEW_ONLY_REFUSED } from "../../shared/session-control";

const view = (id: string, overrides: Partial<TerminalSessionView> = {}): TerminalSessionView => ({
  id,
  projectId: "p1",
  tool: null,
  title: "제목",
  name: null,
  kind: "claude",
  cwd: "C:/work",
  providerConversationId: null,
  interruptedByShutdown: false,
  createdAt: "2026-09-30T00:00:00.000Z",
  updatedAt: "2026-09-30T00:00:00.000Z",
  status: "working",
  pid: 1,
  exitCode: null,
  ...overrides,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(attention?: MobileAttentionStore, flow?: RemoteHubFlowSource, assistants?: RemoteHubOptions["assistants"], extra: Partial<RemoteHubOptions> = {}) {
  const listeners = new Set<(event: TerminalEvent) => void>();
  let resolveAttach: ((value: { session: TerminalSessionView; replay: string; sequence: number }) => void) | null = null;
  const gateway = {
    isSessionViewed: vi.fn(async (_id: string) => false),
    list: vi.fn(() => [view("s1")]),
    attach: vi.fn(
      () =>
        new Promise<{ session: TerminalSessionView; replay: string; sequence: number }>((resolve) => {
          resolveAttach = resolve;
        }),
    ),
    write: vi.fn(async () => undefined),
    onEvent: (listener: (event: TerminalEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    projectName: vi.fn(async () => "Sample Project"),
    catalog: vi.fn(async () => ({
      projects: [{ id: "p1", name: "Sample Project" }],
      agents: [{ id: "claude", label: "Claude" }],
    })),
    create: vi.fn(async (input: { projectId: string; kind: string; cols: number; rows: number }) =>
      view("s-new", { kind: input.kind, status: "starting" }),
    ),
    resume: vi.fn(async (input: { sessionId: string; cols: number; rows: number }) =>
      view(input.sessionId, { status: "starting" }),
    ),
    stop: vi.fn(async (_sessionId: string) => undefined),
    remove: vi.fn(async (_sessionId: string) => undefined),
  };
  const devices = {
    verify: vi.fn(async (token: string) =>
      token === "good" ? { deviceId: "phone", name: "폰", tokenHash: "", createdAt: "", lastSeenAt: null, role: "control" as const } : null,
    ),
    touch: vi.fn(async () => undefined),
  };
  const resize = vi.fn(async () => undefined);
  const sizes = new TerminalSizeArbiter(resize);
  const hub = new RemoteSessionHub({ gateway, devices, sizes, attention, flow, assistants, hostId: async () => "host-1", hostName: "PC", helloTimeoutMs: 50, shellLatest: () => ({ versionCode: 2, versionName: "0.2.0", sha256: "c".repeat(64) }), ...extra });
  const sent: RemoteServerMessage[] = [];
  const close = vi.fn();
  const handle = hub.open({ send: (message) => sent.push(message), close });
  const emit = (event: TerminalEvent) => listeners.forEach((listener) => listener(event));
  const attachWith = (replay: string, sequence: number) => resolveAttach!({ session: view("s1"), replay, sequence });
  const hello = async (token = "good") => {
    handle.receive(JSON.stringify({ type: "hello", token, protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
    await flush();
    await flush();
  };
  return { hub, handle, sent, close, emit, gateway, devices, sizes, resize, hello, attachWith };
}

afterEach(() => vi.useRealTimers());

describe("RemoteSessionHub", () => {
  it("orders wait generations and validates seen against attachment, including stale acknowledgments", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-hub-seen-"));
    const attention = new MobileAttentionStore(path.join(dir, "attention.json"));
    const { hub, gateway, sent, hello, emit, handle, attachWith } = setup(attention);
    try {
      await hello();
      await vi.waitFor(() => expect(sent.some(message => message.type === "sessions")).toBe(true));
      expect(sent[0]).toMatchObject({ capabilities: ["session-seen-v1", "mark-seen-v1"] });
      emit({ type: "status", sessionId: "s1", status: "awaiting-input" });
      emit({ type: "status", sessionId: "s1", status: "working" });
      emit({ type: "status", sessionId: "s1", status: "awaiting-approval" });
      await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ attention: { generation: 2, seenThrough: 0 } }));
      handle.receive('{"type":"seen","sessionId":"s1","generation":2}');
      await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "error", code: "not-attached" }));
      handle.receive('{"type":"attach","sessionId":"s1"}');
      await flush();
      attachWith("", 0);
      handle.receive('{"type":"seen","sessionId":"s1","generation":1}');
      await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "seen", attention: { generation: 2, seenThrough: 1 } }));
      await hub.desktopViewed("s1");
      expect(await attention.current("s1")).toEqual({ generation: 2, seenThrough: 1 });
      gateway.isSessionViewed.mockResolvedValue(true);
      await hub.desktopViewed("s1");
      expect(sent.at(-1)).toMatchObject({ type: "seen", attention: { generation: 2, seenThrough: 2 } });
      emit({ type: "status", sessionId: "s1", status: "working" });
      emit({ type: "status", sessionId: "s1", status: "awaiting-input" });
      await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "status", attention: { generation: 3, seenThrough: 3 } }));
    } finally { hub.dispose(); await fs.rm(dir, { recursive: true, force: true }); }
  });

  it("welcomes a valid token and sends the session list", async () => {
    const { sent, hello, devices } = setup();
    await hello();
    expect(sent[0]).toEqual({
      type: "welcome",
      hostId: "host-1",
      hostName: "PC",
      deviceId: "phone",
      protocolVersion: 1,
      shellLatest: { versionCode: 2, versionName: "0.2.0", sha256: "c".repeat(64) },
    });
    expect(sent[1]).toEqual({
      type: "sessions",
      sessions: [
        {
          id: "s1",
          projectId: "p1",
          projectName: "Sample Project",
          cwd: "C:/work",
          kind: "claude",
          label: "제목",
          status: "working",
          updatedAt: "2026-09-30T00:00:00.000Z",
        },
      ],
    });
    expect(devices.touch).toHaveBeenCalledWith("phone");
  });

  it("closes with 4401 on a bad token or when the first message is not hello", async () => {
    const bad = setup();
    await bad.hello("bad");
    expect(bad.close).toHaveBeenCalledWith(REMOTE_CLOSE.unauthorized, expect.any(String));

    const early = setup();
    early.handle.receive('{"type":"list"}');
    await flush();
    expect(early.close).toHaveBeenCalledWith(REMOTE_CLOSE.unauthorized, expect.any(String));
  });

  it("closes with 4400 on a protocol version outside the range it speaks", async () => {
    for (const protocolVersion of [0, 99]) {
      const { handle, close } = setup();
      handle.receive(JSON.stringify({ type: "hello", token: "good", protocolVersion, mode: "ui" }));
      await flush();
      expect(close).toHaveBeenCalledWith(REMOTE_CLOSE.protocol, expect.any(String));
    }
  });

  it("closes a connection that never says hello", async () => {
    const { close } = setup();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(close).toHaveBeenCalledWith(REMOTE_CLOSE.retry, "hello timeout");
    expect(close).not.toHaveBeenCalledWith(REMOTE_CLOSE.unauthorized, expect.anything());
  });

  it("carries each session's mark in the list", async () => {
    const { gateway, sent, hello } = setup();
    gateway.list.mockReturnValue([view("s1", { followUp: "continue" }), view("s2")]);
    await hello();
    const list = sent.find((message) => message.type === "sessions");
    const sessions = list?.type === "sessions" ? list.sessions : [];
    expect(sessions.find((session) => session.id === "s1")?.followUp).toBe("continue");
    expect("followUp" in sessions.find((session) => session.id === "s2")!).toBe(false);
  });

  it("names the branch of a session that runs in a worktree", async () => {
    const { gateway, sent, hello } = setup();
    gateway.list.mockReturnValue([view("s1"), view("s2", { worktreeId: "w1" })]);
    (gateway as typeof gateway & { worktreeBranch?: (id: string) => Promise<string | null> }).worktreeBranch = vi.fn(
      async (id: string) => (id === "w1" ? "feat/search" : null),
    );
    await hello();
    const list = sent.find((message) => message.type === "sessions");
    expect(list?.type === "sessions" && list.sessions.map((session) => session.worktreeBranch)).toEqual([undefined, "feat/search"]);
  });

  it("forwards actual cwd changes, project roots and configured scrollback", async () => {
    const { gateway, sent, hello, emit, handle, attachWith } = setup();
    Object.assign(gateway, { projectRootPath: async () => "C:/root", scrollback: () => 24000 });
    await hello();
    expect(sent[1]).toMatchObject({ sessions: [{ cwd: "C:/work", projectRootPath: "C:/root" }] });
    emit({ type: "workspace", sessionId: "s1", session: view("s1", { cwd: "C:/worktree/feature" }) });
    await flush();
    expect(sent.at(-1)).toMatchObject({ type: "workspace", session: { cwd: "C:/worktree/feature", projectRootPath: "C:/root" } });
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    attachWith("history", 2);
    await flush();
    expect(sent.at(-1)).toMatchObject({ type: "attached", scrollback: 24000 });
  });

  it("forwards data that arrives while attach is in flight, and only for attached sessions", async () => {
    const { handle, sent, emit, hello, attachWith } = setup();
    await hello();
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    emit({ type: "data", sessionId: "s1", data: "early", sequence: 6 });
    emit({ type: "data", sessionId: "other", data: "nope", sequence: 1 });
    attachWith("replay", 5);
    await flush();
    const types = sent.slice(2).map((message) => message.type);
    expect(types).toEqual(["data", "attached"]);
    expect(sent.at(-1)).toEqual({
      type: "attached",
      sessionId: "s1",
      replay: "replay",
      sequence: 5,
      cols: null,
      rows: null,
      sizeOwner: "desktop",
    });
  });

  it("attach alone never resizes the PTY", async () => {
    const { handle, hello, attachWith, resize } = setup();
    await hello();
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    attachWith("", 0);
    await flush();
    expect(resize).not.toHaveBeenCalled();
  });

  it("writes only to attached sessions", async () => {
    const { handle, sent, hello, attachWith, gateway } = setup();
    await hello();
    handle.receive('{"type":"write","sessionId":"s1","data":"x"}');
    await flush();
    expect(sent.at(-1)).toMatchObject({ type: "error", code: "not-attached" });
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    attachWith("", 0);
    await flush();
    handle.receive('{"type":"write","sessionId":"s1","data":"x"}');
    await flush();
    expect(gateway.write).toHaveBeenCalledWith("s1", "x");
  });

  it("broadcasts size changes to attached clients and releases the size on close", async () => {
    const { handle, sent, hello, attachWith, sizes } = setup();
    await hello();
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    attachWith("", 0);
    await flush();
    await sizes.desktopResize("s1", 120, 40);
    handle.receive('{"type":"resize","sessionId":"s1","cols":45,"rows":30}');
    await flush();
    expect(sent.at(-1)).toEqual({ type: "size", sessionId: "s1", cols: 45, rows: 30, sizeOwner: "phone" });
    handle.closed();
    await flush();
    expect(sizes.current("s1")).toEqual({ cols: 120, rows: 40, owner: "desktop" });
  });

  it("relays status, title, and exit to every authenticated client", async () => {
    const { sent, emit, hello } = setup();
    await hello();
    emit({ type: "status", sessionId: "s9", status: "awaiting-input" });
    emit({ type: "title", sessionId: "s9", title: "새 제목" });
    emit({ type: "exit", sessionId: "s9", exitCode: 0 });
    expect(sent.slice(-3)).toEqual([
      { type: "status", sessionId: "s9", status: "awaiting-input" },
      { type: "title", sessionId: "s9", title: "새 제목" },
      { type: "exit", sessionId: "s9", exitCode: 0 },
    ]);
  });

  it("tells clients whether someone is at the host PC along with each status change", async () => {
    const { gateway, sent, emit, hello } = setup();
    (gateway as typeof gateway & { presence?: () => string }).presence = vi.fn(() => "focused");
    await hello();
    emit({ type: "status", sessionId: "s9", status: "awaiting-input" });
    expect(sent.at(-1)).toEqual({ type: "status", sessionId: "s9", status: "awaiting-input", presence: "focused" });
  });

  it("disconnectDevice closes that device's connections with 4403", async () => {
    const { hub, close, hello } = setup();
    await hello();
    hub.disconnectDevice("phone");
    expect(close).toHaveBeenCalledWith(REMOTE_CLOSE.revoked, "revoked");
  });

  it("answers garbage with an error instead of throwing", async () => {
    const { handle, sent, hello } = setup();
    await hello();
    handle.receive("{{{");
    await flush();
    expect(sent.at(-1)).toMatchObject({ type: "error", code: "bad-message" });
  });

  it("a failing token check closes with a retryable code and no internal detail", async () => {
    const { handle, sent, close, devices } = setup();
    devices.verify.mockRejectedValueOnce(new Error("EBUSY: C:/Users/secret/remote-devices.json"));
    handle.receive(JSON.stringify({ type: "hello", token: "good", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
    await flush();
    await flush();
    expect(close).toHaveBeenCalledWith(REMOTE_CLOSE.retry, expect.any(String));
    expect(JSON.stringify(sent)).not.toContain("secret");
  });

  it("a revoked device cannot write even before its socket finishes closing", async () => {
    const { hub, handle, hello, attachWith, gateway } = setup();
    await hello();
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    attachWith("", 0);
    await flush();
    hub.disconnectDevice("phone");
    handle.receive('{"type":"write","sessionId":"s1","data":"rm -rf"}');
    await flush();
    expect(gateway.write).not.toHaveBeenCalled();
  });

  it("drops a client whose socket buffer is backed up instead of queueing without limit", async () => {
    const setupWith = setup();
    const { hub, emit } = setupWith;
    const sent: unknown[] = [];
    const close = vi.fn();
    const slow = hub.open({ send: (message) => sent.push(message), close, bufferedAmount: () => 5 * 1024 * 1024 });
    slow.receive(JSON.stringify({ type: "hello", token: "good", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
    await flush();
    await flush();
    slow.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    const before = sent.length;
    emit({ type: "data", sessionId: "s1", data: "flood", sequence: 1 });
    expect(close).toHaveBeenCalledWith(REMOTE_CLOSE.retry, "slow consumer");
    expect(sent.length).toBe(before);
  });
});

describe("RemoteSessionHub session management", () => {
  const finished = () => [view("s1", { status: "exited", pid: null, exitCode: 0 })];

  it("answers a catalog request", async () => {
    const { handle, sent, hello } = setup();
    await hello();
    handle.receive('{"type":"catalog"}');
    await flush();
    expect(sent.at(-1)).toEqual({
      type: "catalog",
      projects: [{ id: "p1", name: "Sample Project" }],
      agents: [{ id: "claude", label: "Claude" }],
    });
  });

  it("starts a session sized by the host and owned by the desktop, and tells only the requester", async () => {
    const { hub, handle, sent, hello, gateway, sizes, resize } = setup();
    await hello();
    const other: RemoteServerMessage[] = [];
    const second = hub.open({ send: (message) => other.push(message), close: vi.fn() });
    second.receive(JSON.stringify({ type: "hello", token: "good", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
    await flush();
    await flush();

    handle.receive('{"type":"create","projectId":"p1","kind":"codex"}');
    await flush();

    expect(gateway.create).toHaveBeenCalledWith({ projectId: "p1", kind: "codex", cols: 80, rows: 24 });
    expect(sent.at(-1)).toEqual({ type: "started", sessionId: "s-new" });
    expect(other.some((message) => message.type === "started")).toBe(false);
    // 만든 기기가 크기를 갖지 않는다 — 폰이 "폰 크기로"를 켠 적이 없는데 켜진 것처럼 보이면 안 된다.
    expect(sizes.current("s-new")).toEqual({ cols: 80, rows: 24, owner: "desktop" });
    expect(resize).not.toHaveBeenCalled();
  });

  it("starts a session at the size the requesting screen asked for, within bounds", async () => {
    const { handle, hello, gateway, sizes } = setup();
    await hello();

    handle.receive('{"type":"create","projectId":"p1","kind":"codex","cols":56,"rows":48}');
    await flush();
    expect(gateway.create).toHaveBeenLastCalledWith({ projectId: "p1", kind: "codex", cols: 56, rows: 48 });
    expect(sizes.current("s-new")).toEqual({ cols: 56, rows: 48, owner: "desktop" });

    handle.receive('{"type":"create","projectId":"p1","kind":"codex","cols":5,"rows":900}');
    await flush();
    expect(gateway.create).toHaveBeenLastCalledWith({ projectId: "p1", kind: "codex", cols: 20, rows: 200 });
  });

  it("passes on the host's refusal to start a session", async () => {
    const { handle, hello, gateway, sent } = setup();
    await hello();
    gateway.create.mockRejectedValueOnce(new Error("Unknown project: p9"));
    handle.receive('{"type":"create","projectId":"p9","kind":"codex"}');
    await flush();
    await flush();
    expect(sent.at(-1)).toEqual({ type: "error", code: "failed", message: "Unknown project: p9" });
  });

  it("stops a running session", async () => {
    const { handle, hello, gateway } = setup();
    await hello();
    handle.receive('{"type":"stop","sessionId":"s1"}');
    await flush();
    expect(gateway.stop).toHaveBeenCalledWith("s1");
  });

  it("refuses to restart a running session and to stop a finished one", async () => {
    const { handle, sent, hello, gateway } = setup();
    await hello();
    handle.receive('{"type":"resume","sessionId":"s1"}');
    await flush();
    expect(sent.at(-1)).toEqual({ type: "error", code: "failed", message: "이미 실행 중인 세션입니다" });
    expect(gateway.resume).not.toHaveBeenCalled();

    gateway.list.mockReturnValue(finished());
    handle.receive('{"type":"stop","sessionId":"s1"}');
    await flush();
    expect(sent.at(-1)).toEqual({ type: "error", code: "failed", message: "이미 끝난 세션입니다" });
    expect(gateway.stop).not.toHaveBeenCalled();

    handle.receive('{"type":"stop","sessionId":"gone"}');
    await flush();
    expect(sent.at(-1)).toEqual({ type: "error", code: "failed", message: "세션을 찾을 수 없습니다" });
  });

  it("restarts a finished session at its last size", async () => {
    const { handle, sent, hello, gateway, sizes } = setup();
    await hello();
    await sizes.desktopResize("s1", 120, 40);
    gateway.list.mockReturnValue(finished());
    handle.receive('{"type":"resume","sessionId":"s1"}');
    await flush();
    expect(gateway.resume).toHaveBeenCalledWith({ sessionId: "s1", cols: 120, rows: 40 });
    expect(sent.at(-1)).toEqual({ type: "started", sessionId: "s1" });
  });

  it("restarts a session nobody has sized yet at the default size", async () => {
    const { handle, hello, gateway, sizes } = setup();
    await hello();
    gateway.list.mockReturnValue(finished());
    handle.receive('{"type":"resume","sessionId":"s1"}');
    await flush();
    expect(gateway.resume).toHaveBeenCalledWith({ sessionId: "s1", cols: 80, rows: 24 });
    expect(sizes.current("s1")).toEqual({ cols: 80, rows: 24, owner: "desktop" });
  });

  it("says why a session could not be removed", async () => {
    const { handle, sent, hello, gateway } = setup();
    await hello();
    gateway.remove.mockRejectedValueOnce(new Error("진행 중인 PR 리뷰 세션은 '리뷰 완료' 흐름에서 정리하세요."));
    handle.receive('{"type":"remove","sessionId":"s1"}');
    await flush();
    expect(gateway.remove).toHaveBeenCalledWith("s1");
    expect(sent.at(-1)).toEqual({
      type: "error",
      code: "failed",
      message: "진행 중인 PR 리뷰 세션은 '리뷰 완료' 흐름에서 정리하세요.",
    });
  });

  it("broadcasts a removed session and stops forwarding it", async () => {
    const { handle, sent, emit, hello, attachWith } = setup();
    await hello();
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    attachWith("", 0);
    await flush();
    emit({ type: "removed", sessionId: "s1" });
    expect(sent.at(-1)).toEqual({ type: "removed", sessionId: "s1" });
    const before = sent.length;
    emit({ type: "data", sessionId: "s1", data: "late", sequence: 9 });
    expect(sent.length).toBe(before);
  });

  it("drops input and sizes that arrive for a removed session", async () => {
    const { handle, sent, emit, hello, attachWith, gateway, resize } = setup();
    await hello();
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    attachWith("", 0);
    await flush();
    gateway.list.mockReturnValue([]);
    emit({ type: "removed", sessionId: "s1" });
    const before = sent.length;

    // 지운 세션의 화면이 떠나며 보내는 포커스 보고·크기. 화면은 곧 다른 세션으로 옮겨 가니 거절할 것이 없다.
    handle.receive(JSON.stringify({ type: "write", sessionId: "s1", data: "\u001b[O" }));
    handle.receive('{"type":"resize","sessionId":"s1","cols":50,"rows":20}');
    await flush();
    expect(sent.slice(before)).toEqual([]);
    expect(gateway.write).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
  });

  it("answers an attach to a session the host no longer has with removed, not a refusal", async () => {
    const { handle, sent, hello, gateway } = setup();
    await hello();
    // 떨어져 있는 동안 지워진 세션 — 다시 붙은 화면이 welcome을 받자마자 attach를 다시 보낸다.
    gateway.list.mockReturnValue([]);
    // 진짜 코디네이터는 모르는 세션에 던진다(terminal-coordinator.ts attach).
    gateway.attach.mockRejectedValueOnce(new Error("Unknown terminal session: gone"));
    const before = sent.length;
    handle.receive('{"type":"attach","sessionId":"gone"}');
    await flush();
    expect(sent.slice(before)).toEqual([{ type: "removed", sessionId: "gone" }]);
    expect(gateway.attach).not.toHaveBeenCalled();
    // 붙지 않았으니 그 세션의 입력은 받지 않는다.
    handle.receive('{"type":"write","sessionId":"gone","data":"x"}');
    await flush();
    expect(gateway.write).not.toHaveBeenCalled();
    expect(sent.some((message) => message.type === "error")).toBe(false);
  });

  it("does not try to give a removed session's size back when its viewer leaves", async () => {
    const { handle, sent, emit, hello, attachWith, sizes, resize } = setup();
    await hello();
    await sizes.desktopResize("s1", 120, 40);
    handle.receive('{"type":"attach","sessionId":"s1"}');
    await flush();
    attachWith("", 0);
    await flush();
    handle.receive('{"type":"resize","sessionId":"s1","cols":50,"rows":20}');
    await flush();
    const resizes = resize.mock.calls.length;

    emit({ type: "removed", sessionId: "s1" });
    // 화면이 닫히며 보내는 detach. 지워진 세션을 호스트 크기로 되돌리려 하면 실패가 되어 돌아간다.
    handle.receive('{"type":"detach","sessionId":"s1"}');
    await flush();
    expect(resize.mock.calls.length).toBe(resizes);
    expect(sent.some((message) => message.type === "error")).toBe(false);
  });
});

describe("RemoteSessionHub shelves", () => {
  function withShelves() {
    const shelfListeners = new Set<() => void>();
    let hidden = new Set<string>(["s2"]);
    const base = setup();
    const gateway = {
      ...base.gateway,
      list: vi.fn(() => [view("s1"), view("s2")]),
      hiddenSessionIds: () => hidden,
      onShelvesChanged: (listener: () => void) => {
        shelfListeners.add(listener);
        return () => shelfListeners.delete(listener);
      },
      moveToShelf: vi.fn(async (_sessionId: string, _shelf: "active" | "hidden") => undefined),
    };
    const devices = base.devices;
    const hub = new RemoteSessionHub({
      gateway,
      devices,
      sizes: new TerminalSizeArbiter(vi.fn(async () => undefined)),
      hostId: async () => "host-1",
      hostName: "PC",
      shellLatest: () => null,
    });
    const sent: RemoteServerMessage[] = [];
    const handle = hub.open({ send: (message) => sent.push(message), close: vi.fn() });
    const hello = async () => {
      handle.receive(JSON.stringify({ type: "hello", token: "good", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
      await flush();
      await flush();
    };
    const setHidden = (ids: string[]) => {
      hidden = new Set(ids);
      shelfListeners.forEach((listener) => listener());
    };
    return { hub, handle, sent, gateway, hello, setHidden, shelfListeners };
  }

  const hiddenFlags = (message: RemoteServerMessage | undefined) =>
    message?.type === "sessions" ? message.sessions.map((session) => [session.id, session.hidden ?? false]) : null;

  it("marks the sessions on the host's hidden shelf in the list", async () => {
    const { sent, hello } = withShelves();
    await hello();
    expect(hiddenFlags(sent[1])).toEqual([["s1", false], ["s2", true]]);
    // Workspace sessions carry no field at all, so older readers see the summary they always did.
    expect(sent[1].type === "sessions" && "hidden" in sent[1].sessions[0]).toBe(false);
  });

  it("sends the list again when the hidden set changes", async () => {
    const { sent, hello, setHidden } = withShelves();
    await hello();
    setHidden(["s1"]);
    await flush();
    await flush();
    expect(hiddenFlags(sent.at(-1))).toEqual([["s1", true], ["s2", false]]);
  });

  it("passes a shelf request to the host window, and refuses one for a session it does not have", async () => {
    const { handle, sent, gateway, hello } = withShelves();
    await hello();
    handle.receive('{"type":"shelf","sessionId":"s1","shelf":"hidden"}');
    await flush();
    expect(gateway.moveToShelf).toHaveBeenCalledWith("s1", "hidden");

    handle.receive('{"type":"shelf","sessionId":"gone","shelf":"active"}');
    await flush();
    expect(gateway.moveToShelf).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)?.type).toBe("error");
  });

  it("says why when the host window is not there to move it", async () => {
    const { handle, sent, gateway, hello } = withShelves();
    await hello();
    gateway.moveToShelf.mockRejectedValueOnce(new Error("호스트 창이 열려 있지 않습니다"));
    handle.receive('{"type":"shelf","sessionId":"s1","shelf":"hidden"}');
    await flush();
    expect(sent.at(-1)).toEqual({ type: "error", code: "failed", message: "호스트 창이 열려 있지 않습니다" });
  });

  it("stops listening for shelf changes when disposed", async () => {
    const { hub, shelfListeners } = withShelves();
    expect(shelfListeners.size).toBe(1);
    hub.dispose();
    expect(shelfListeners.size).toBe(0);
  });
});

describe("RemoteSessionHub mirror", () => {
  const mirrorOf = (theme: "dark" | "light"): RemoteMirror => ({ theme, labels: { s1: "PowerShell" } });

  function withMirror() {
    const mirrorListeners = new Set<() => void>();
    let current: RemoteMirror | null = mirrorOf("dark");
    const base = setup();
    const gateway = {
      ...base.gateway,
      mirror: () => current,
      onMirrorChanged: (listener: () => void) => {
        mirrorListeners.add(listener);
        return () => mirrorListeners.delete(listener);
      },
      rename: vi.fn(async (_sessionId: string, _name: string) => undefined),
    };
    const hub = new RemoteSessionHub({
      gateway,
      devices: base.devices,
      sizes: new TerminalSizeArbiter(vi.fn(async () => undefined)),
      hostId: async () => "host-1",
      hostName: "PC",
      shellLatest: () => null,
    });
    const sent: RemoteServerMessage[] = [];
    const handle = hub.open({ send: (message) => sent.push(message), close: vi.fn() });
    const hello = async () => {
      handle.receive(JSON.stringify({ type: "hello", token: "good", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
      await flush();
      await flush();
    };
    const setMirror = (next: RemoteMirror | null) => {
      current = next;
      mirrorListeners.forEach((listener) => listener());
    };
    return { hub, handle, sent, gateway, hello, setMirror, mirrorListeners, emit: base.emit };
  }

  const mirrors = (sent: RemoteServerMessage[]) =>
    sent.flatMap((message) => (message.type === "mirror" ? [message.mirror] : []));

  it("sends the host's mirror on connect and again whenever it changes", async () => {
    const { sent, hello, setMirror } = withMirror();
    await hello();
    expect(mirrors(sent)).toEqual([mirrorOf("dark")]);

    setMirror(mirrorOf("light"));
    setMirror(null);
    expect(mirrors(sent)).toEqual([mirrorOf("dark"), mirrorOf("light"), null]);
  });

  it("does not send the mirror before the device is authenticated", async () => {
    const { sent, setMirror } = withMirror();
    setMirror(mirrorOf("light"));
    expect(mirrors(sent)).toEqual([]);
  });

  it("refuses a request to drive the host grid, which remote screens no longer follow", async () => {
    const { handle, sent, hello } = withMirror();
    await hello();
    handle.receive('{"type":"view","action":"layout","layoutId":"cols:1-1"}');
    await flush();
    expect(sent.at(-1)).toEqual({ type: "error", code: "bad-message", message: "알 수 없는 메시지입니다" });
  });

  it("renames a session it has, and refuses one it does not", async () => {
    const { handle, sent, gateway, hello } = withMirror();
    await hello();
    handle.receive('{"type":"rename","sessionId":"s1","name":"빌드"}');
    await flush();
    expect(gateway.rename).toHaveBeenCalledWith("s1", "빌드");

    handle.receive('{"type":"rename","sessionId":"gone","name":"x"}');
    await flush();
    expect(gateway.rename).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)?.type).toBe("error");
  });

  it("sends the list again when a session is renamed", async () => {
    const { sent, hello, emit, gateway } = withMirror();
    await hello();
    const before = sent.filter((message) => message.type === "sessions").length;
    gateway.list.mockReturnValue([view("s1", { name: "빌드" })]);
    emit({ type: "renamed", sessionId: "s1", session: view("s1", { name: "빌드" }) });
    await flush();
    await flush();
    expect(sent.filter((message) => message.type === "sessions").length).toBe(before + 1);
  });

  it("sends the list again when a mark changes", async () => {
    const { sent, hello, emit, gateway } = withMirror();
    await hello();
    const before = sent.filter((message) => message.type === "sessions").length;
    gateway.list.mockReturnValue([view("s1", { followUp: "done" })]);
    emit({ type: "follow-up", sessionId: "s1", session: view("s1", { followUp: "done" }) });
    await flush();
    await flush();
    const lists = sent.filter((message) => message.type === "sessions");
    expect(lists.length).toBe(before + 1);
    const last = lists.at(-1);
    expect(last?.type === "sessions" && last.sessions.find((session) => session.id === "s1")?.followUp).toBe("done");
  });

  it("stops listening for mirror changes when disposed", () => {
    const { hub, mirrorListeners } = withMirror();
    expect(mirrorListeners.size).toBe(1);
    hub.dispose();
    expect(mirrorListeners.size).toBe(0);
  });
});

describe("RemoteSessionHub size ownership across connections", () => {
  function twoClients() {
    const gateway = {
      isSessionViewed: vi.fn(async () => false),
      list: vi.fn(() => [view("s1")]),
      attach: vi.fn(async () => ({ session: view("s1"), replay: "", sequence: 0 })),
      write: vi.fn(async () => undefined),
      onEvent: () => () => undefined,
      projectName: vi.fn(async () => "Sample Project"),
    };
    const devices = {
      verify: vi.fn(async () => ({ deviceId: "phone", name: "폰", tokenHash: "", createdAt: "", lastSeenAt: null, role: "control" as const })),
      touch: vi.fn(async () => undefined),
    };
    const sizes = new TerminalSizeArbiter(vi.fn(async () => undefined));
    const hub = new RemoteSessionHub({ gateway: gateway as never, devices, sizes, hostId: async () => "host-1", hostName: "PC", helloTimeoutMs: 50 });
    const open = async () => {
      const handle = hub.open({ send: () => undefined, close: vi.fn() });
      handle.receive(JSON.stringify({ type: "hello", token: "good", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
      await flush();
      await flush();
      const send = async (message: object) => {
        handle.receive(JSON.stringify(message));
        await flush();
        await flush();
      };
      return { handle, send };
    };
    return { sizes, open };
  }

  it("keeps a device's size when an old connection of the same device closes after a new one took it", async () => {
    const { sizes, open } = twoClients();
    const a = await open();
    const b = await open();
    await a.send({ type: "attach", sessionId: "s1" });
    await b.send({ type: "attach", sessionId: "s1" });
    await b.send({ type: "resize", sessionId: "s1", cols: 90, rows: 30 });
    a.handle.closed();
    await flush();
    expect(sizes.current("s1").owner).toBe("phone");
    expect(sizes.current("s1")).toMatchObject({ cols: 90, rows: 30 });
  });

  it("keeps the size after detach with keepSize, and gives it back when that connection closes", async () => {
    const { sizes, open } = twoClients();
    const a = await open();
    await sizes.desktopResize("s1", 120, 40);
    await a.send({ type: "attach", sessionId: "s1" });
    await a.send({ type: "resize", sessionId: "s1", cols: 90, rows: 30 });
    await a.send({ type: "detach", sessionId: "s1", keepSize: true });
    expect(sizes.current("s1").owner).toBe("phone");
    a.handle.closed();
    await flush();
    expect(sizes.current("s1").owner).toBe("desktop");
  });

  it("still gives the size back on a plain detach", async () => {
    const { sizes, open } = twoClients();
    const a = await open();
    await a.send({ type: "attach", sessionId: "s1" });
    await a.send({ type: "resize", sessionId: "s1", cols: 90, rows: 30 });
    await a.send({ type: "detach", sessionId: "s1" });
    expect(sizes.current("s1").owner).toBe("desktop");
  });

  it("forgets a held session once the connection attaches to it again", async () => {
    const { sizes, open } = twoClients();
    const a = await open();
    await a.send({ type: "attach", sessionId: "s1" });
    await a.send({ type: "resize", sessionId: "s1", cols: 90, rows: 30 });
    await a.send({ type: "detach", sessionId: "s1", keepSize: true });
    await a.send({ type: "attach", sessionId: "s1" });
    await a.send({ type: "detach", sessionId: "s1" });
    expect(sizes.current("s1").owner).toBe("desktop");
  });

  it("announces flow-v1 and streams the flow only while subscribed", async () => {
    const listeners = new Set<RemoteFlowListener>();
    const unsubscribe = vi.fn();
    const flow: RemoteHubFlowSource = {
      subscribe: vi.fn((listener: RemoteFlowListener) => {
        listeners.add(listener);
        return () => {
          unsubscribe();
          listeners.delete(listener);
        };
      }),
    };
    const { sent, hello, handle } = setup(undefined, flow);
    await hello();
    await vi.waitFor(() => expect(sent.some((message) => message.type === "welcome")).toBe(true));
    expect(sent.find((message) => message.type === "welcome")).toMatchObject({ capabilities: ["flow-v1"] });
    handle.receive('{"type":"flow-subscribe"}');
    handle.receive('{"type":"flow-subscribe"}');
    await flush();
    expect(flow.subscribe).toHaveBeenCalledTimes(1);
    const snapshot = { generatedAt: "t" } as RemoteFlowSnapshot;
    listeners.forEach((listener) => listener.snapshot(snapshot));
    listeners.forEach((listener) => listener.signals([{ from: "session:s1", to: "mcw", tone: "message" }]));
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "flow-signal" }));
    expect(sent.at(-2)).toEqual({ type: "flow", flow: snapshot });
    handle.receive('{"type":"flow-unsubscribe"}');
    await flush();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    handle.receive('{"type":"flow-subscribe"}');
    await flush();
    expect(flow.subscribe).toHaveBeenCalledTimes(2);
    handle.closed();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(2));
    expect(listeners.size).toBe(0);
  });

  it("refuses a flow subscription when the host has no flow source", async () => {
    const { sent, hello, handle } = setup();
    await hello();
    await vi.waitFor(() => expect(sent.some((message) => message.type === "welcome")).toBe(true));
    expect(sent.find((message) => message.type === "welcome")).not.toHaveProperty("capabilities");
    handle.receive('{"type":"flow-subscribe"}');
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "error" }));
  });
});

describe("비서 보기", () => {
  const ID = "request-0001";
  const mail = { to: ["duet"], title: "제목", message: "할 말", urgent: false };
  const outcome = { group: "20261217-090000", results: [{ to: "duet" as const, file: "a.md", error: null }] };
  const list = (run = "r1") =>
    ({ state: "ready", writable: true, checkedAt: null, mails: [], broken: 0, run }) as RemoteAssistantSnapshot;

  function source(enabled = true) {
    const listeners = new Set<(snapshot: RemoteAssistantSnapshot) => void>();
    const unsubscribe = vi.fn();
    const assistants = {
      enabled: vi.fn(() => enabled),
      subscribe: vi.fn((listener: (snapshot: RemoteAssistantSnapshot) => void) => {
        listeners.add(listener);
        listener(list());
        return () => {
          unsubscribe();
          listeners.delete(listener);
        };
      }),
      send: vi.fn(async (): Promise<RemoteSendResult> => ({ ok: true, outcome })),
    };
    return { assistants, unsubscribe, publish: (snapshot: RemoteAssistantSnapshot) => listeners.forEach((listener) => listener(snapshot)) };
  }

  async function connected(assistants?: ReturnType<typeof source>["assistants"]) {
    const context = setup(undefined, undefined, assistants);
    await context.hello();
    await vi.waitFor(() => expect(context.sent.some((message) => message.type === "sessions")).toBe(true));
    return context;
  }

  it("announces assistants-v1 only while the mailbox is on", async () => {
    const on = await connected(source().assistants);
    expect(on.sent.find((message) => message.type === "welcome")).toMatchObject({ capabilities: ["assistants-v1"] });
    const off = await connected(source(false).assistants);
    expect(off.sent.find((message) => message.type === "welcome")).not.toHaveProperty("capabilities");
  });

  it("tells a phone that asks after the mailbox went off that it is off", async () => {
    const { assistants } = source();
    const { sent, handle } = await connected(assistants);
    assistants.enabled.mockReturnValue(false);
    assistants.subscribe.mockImplementationOnce((listener) => {
      listener({ ...list(), state: "off" });
      return () => undefined;
    });
    handle.receive('{"type":"assistants-subscribe"}');
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ type: "assistants", assistants: { ...list(), state: "off" } }));
  });

  it("refuses the assistants on a host that has none", async () => {
    const { sent, handle } = await connected();
    handle.receive('{"type":"assistants-subscribe"}');
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "error", message: "이 호스트는 비서 보기를 지원하지 않습니다" }));
  });

  it("streams the assistants only while subscribed", async () => {
    const { assistants, unsubscribe, publish } = source();
    const { sent, handle } = await connected(assistants);
    handle.receive('{"type":"assistants-subscribe"}');
    handle.receive('{"type":"assistants-subscribe"}');
    await flush();
    expect(assistants.subscribe).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)).toEqual({ type: "assistants", assistants: list() });
    publish(list("r2"));
    expect(sent.at(-1)).toEqual({ type: "assistants", assistants: list("r2") });
    handle.receive('{"type":"assistants-unsubscribe"}');
    await flush();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    const before = sent.length;
    publish(list("r3"));
    expect(sent).toHaveLength(before);
  });

  it("stops the assistant stream on close, device removal and dispose", async () => {
    const endings: Array<(context: Awaited<ReturnType<typeof connected>>) => void> = [
      ({ handle }) => handle.closed(),
      ({ hub }) => hub.disconnectDevice("phone"),
      ({ hub }) => hub.dispose(),
    ];
    for (const end of endings) {
      const { assistants, unsubscribe } = source();
      const context = await connected(assistants);
      context.handle.receive('{"type":"assistants-subscribe"}');
      await vi.waitFor(() => expect(assistants.subscribe).toHaveBeenCalledTimes(1));
      end(context);
      await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
    }
  });

  const sendMessage = JSON.stringify({ type: "assistants-send", requestId: ID, run: "r1", mail });

  it("answers a send with its request id", async () => {
    const { assistants } = source();
    const { sent, handle } = await connected(assistants);
    handle.receive(sendMessage);
    await vi.waitFor(() =>
      expect(sent.at(-1)).toEqual({ type: "assistants-sent", requestId: ID, result: { ok: true, outcome } }),
    );
    expect(assistants.send).toHaveBeenCalledWith("phone", ID, "r1", mail);
  });

  it("handles later messages while a send is running", async () => {
    const { assistants } = source();
    assistants.send.mockReturnValueOnce(new Promise(() => undefined));
    const { sent, handle } = await connected(assistants);
    const lists = () => sent.filter((message) => message.type === "sessions").length;
    const before = lists();
    handle.receive(sendMessage);
    handle.receive('{"type":"list"}');
    await vi.waitFor(() => expect(lists()).toBe(before + 1));
  });

  it("drops the answer of a closed connection", async () => {
    const { assistants } = source();
    let finish = (_result: RemoteSendResult): void => undefined;
    assistants.send.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { sent, handle } = await connected(assistants);
    handle.receive(sendMessage);
    await vi.waitFor(() => expect(assistants.send).toHaveBeenCalledTimes(1));
    handle.closed();
    await flush();
    const before = sent.length;
    finish({ ok: true, outcome });
    await flush();
    expect(sent).toHaveLength(before);
  });

  it("fails a send when the host has no assistants", async () => {
    for (const assistants of [undefined, source(false).assistants]) {
      const { sent, handle } = await connected(assistants);
      handle.receive(sendMessage);
      await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
          type: "assistants-sent",
          requestId: ID,
          result: { ok: false, message: "이 PC에서는 우편을 넣을 수 없습니다." },
        }),
      );
      if (assistants) expect(assistants.send).not.toHaveBeenCalled();
    }
  });
});

describe("RemoteSessionHub turns and pending", () => {
  const turnOf = (prompt: string | null, reply: string | null): RemoteTurn => ({
    prompt: prompt === null ? null : { text: prompt, at: "2026-12-19T01:00:00.000Z", truncated: false },
    reply: reply === null ? null : { text: reply, at: "2026-12-19T01:01:00.000Z", truncated: false },
    replyMatchesPrompt: prompt !== null && reply !== null,
  });
  const BASH: RemotePending = { tool: "Bash", summary: "npm test", answerable: true };
  const listed = (sent: RemoteServerMessage[]): RemoteSessionSummary[] => {
    const message = sent.filter((m) => m.type === "sessions").at(-1);
    if (message?.type !== "sessions") throw new Error("no session list");
    return message.sessions;
  };
  const statuses = (sent: RemoteServerMessage[]) => sent.filter((m) => m.type === "status");

  it("advertises turns and pending only when the gateway provides them", async () => {
    const plain = setup();
    await plain.hello();
    expect(plain.sent[0]).not.toHaveProperty("capabilities");
    const rich = setup();
    Object.assign(rich.gateway, { turn: vi.fn(() => null), pending: vi.fn(() => null) });
    await rich.hello();
    expect(rich.sent[0]).toMatchObject({ capabilities: ["turns-v1", "pending-v1"] });
  });

  it("puts a clipped turn preview and the pending request on the session list", async () => {
    const t = setup();
    t.gateway.list.mockReturnValue([view("s1", { status: "awaiting-approval" })]);
    const pending = vi.fn((_id: string, _kind: string) => BASH);
    Object.assign(t.gateway, { turn: vi.fn(() => turnOf("가".repeat(400), "답")), pending });
    await t.hello();
    const [session] = listed(t.sent);
    expect(session.turn).toEqual({
      prompt: "가".repeat(300), promptAt: "2026-12-19T01:00:00.000Z",
      reply: "답", replyAt: "2026-12-19T01:01:00.000Z", replyMatchesPrompt: true,
    });
    expect(session.pending).toEqual(BASH);
    expect(pending).toHaveBeenCalledWith("s1", "claude");
  });

  it("sends an unanswerable pending when nothing was recorded, and none when not waiting", async () => {
    const t = setup();
    t.gateway.list.mockReturnValue([view("s1", { status: "awaiting-approval" }), view("s2", { status: "working" })]);
    Object.assign(t.gateway, { pending: vi.fn(() => null) });
    await t.hello();
    const [waiting, working] = listed(t.sent);
    expect(waiting.pending).toEqual({ tool: null, summary: null, answerable: false });
    expect(working).not.toHaveProperty("pending");
  });

  it("omits turn for a session without a record", async () => {
    const t = setup();
    t.gateway.list.mockReturnValue([view("s1"), view("s2")]);
    Object.assign(t.gateway, { turn: vi.fn((id: string) => (id === "s1" ? null : turnOf(null, null))) });
    await t.hello();
    for (const session of listed(t.sent)) expect(session).not.toHaveProperty("turn");
  });

  it("sends pending on entering the approval wait and null on leaving it", async () => {
    const t = setup();
    Object.assign(t.gateway, { pending: vi.fn(() => BASH) });
    await t.hello();
    t.emit({ type: "status", sessionId: "s1", status: "awaiting-approval" });
    t.emit({ type: "status", sessionId: "s1", status: "working" });
    t.emit({ type: "status", sessionId: "s1", status: "awaiting-input" });
    await vi.waitFor(() => expect(statuses(t.sent)).toHaveLength(3));
    const [entering, leaving, other] = statuses(t.sent);
    expect(entering).toMatchObject({ status: "awaiting-approval", pending: BASH });
    expect(leaving).toMatchObject({ status: "working", pending: null });
    expect(other).not.toHaveProperty("pending");
  });

  it("puts turn and pending on a created session", async () => {
    const t = setup();
    Object.assign(t.gateway, { turn: vi.fn(() => turnOf("시작", null)), pending: vi.fn(() => BASH) });
    await t.hello();
    t.emit({ type: "created", sessionId: "s9", session: view("s9", { status: "awaiting-approval" }) });
    await vi.waitFor(() => expect(t.sent.some((m) => m.type === "created")).toBe(true));
    const created = t.sent.find((m) => m.type === "created");
    expect(created).toMatchObject({ session: { id: "s9", pending: BASH, turn: { prompt: "시작" } } });
  });

  it("answers a turn request with the full text, attached or not", async () => {
    const t = setup();
    const reply = "b".repeat(12000);
    Object.assign(t.gateway, { turn: vi.fn(() => turnOf("요청", reply)) });
    await t.hello();
    t.handle.receive('{"type":"turn","sessionId":"s1"}');
    await vi.waitFor(() => expect(t.sent.at(-1)).toMatchObject({ type: "turn", sessionId: "s1" }));
    expect(t.sent.at(-1)).toEqual({ type: "turn", sessionId: "s1", turn: turnOf("요청", reply) });
  });

  it("answers a turn request without a record with empty content, and refuses an unknown session", async () => {
    const t = setup();
    Object.assign(t.gateway, { turn: vi.fn(() => null) });
    await t.hello();
    t.handle.receive('{"type":"turn","sessionId":"s1"}');
    await vi.waitFor(() => expect(t.sent.at(-1)).toEqual({ type: "turn", sessionId: "s1", turn: { prompt: null, reply: null, replyMatchesPrompt: false } }));
    t.handle.receive('{"type":"turn","sessionId":"nope"}');
    await vi.waitFor(() => expect(t.sent.at(-1)).toMatchObject({ type: "error", code: "failed" }));
  });

  it("coalesces turnsChanged into one list a second", async () => {
    const t = setup();
    Object.assign(t.gateway, { turn: vi.fn(() => null) });
    await t.hello();
    vi.useFakeTimers();
    const before = t.sent.filter((m) => m.type === "sessions").length;
    t.hub.turnsChanged();
    t.hub.turnsChanged();
    t.hub.turnsChanged();
    await vi.advanceTimersByTimeAsync(999);
    expect(t.sent.filter((m) => m.type === "sessions").length).toBe(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.sent.filter((m) => m.type === "sessions").length).toBe(before + 1);
    t.hub.dispose();
  });
});

describe("toRemoteTurn", () => {
  it("maps a turn record and drops a reply that has no text", () => {
    expect(toRemoteTurn(null)).toBeNull();
    const record = {
      lastPrompt: { text: "요청", at: "2026-12-19T01:00:00.000Z", turnKey: "p1", truncated: true },
      lastReply: { text: null, at: "2026-12-19T01:01:00.000Z", event: "interrupt", turnKey: "p1", truncated: false },
      replyMatchesPrompt: true,
    };
    expect(toRemoteTurn(record)).toEqual({
      prompt: { text: "요청", at: "2026-12-19T01:00:00.000Z", truncated: true },
      reply: null,
      replyMatchesPrompt: true,
    });
    expect(toRemoteTurn({ ...record, lastReply: { ...record.lastReply, text: "답" } })?.reply).toEqual({ text: "답", at: "2026-12-19T01:01:00.000Z", truncated: false });
  });
});

describe("RemoteSessionHub card answers", () => {
  const BASH: RemotePending = { id: 1, tool: "Bash", summary: "npm test", answerable: true };
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  async function answering(status: TerminalSessionView["status"], initial: RemotePending | null = BASH, promptOpen = true) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-hub-answer-"));
    dirs.push(dir);
    const attention = new MobileAttentionStore(path.join(dir, "attention.json"));
    const sleep = vi.fn(async (_ms: number) => undefined);
    const t = setup(attention, undefined, undefined, { answers: { sleep } });
    t.gateway.list.mockReturnValue([view("s1", { status })]);
    const settle = vi.fn((_id: string, _status: string) => undefined);
    let current = initial;
    const pending = vi.fn(() => current);
    const setPending = (next: RemotePending | null) => { current = next; };
    Object.assign(t.gateway, { pending, settle, promptOpen: vi.fn(() => promptOpen) });
    await t.hello();
    await vi.waitFor(() => expect(t.sent.some((m) => m.type === "sessions")).toBe(true));
    const writes = () => t.gateway.write.mock.calls.map((call) => (call as unknown[])[1]);
    const answers = () => t.sent.filter((m) => m.type === "answered");
    const send = (body: Record<string, unknown>, handle = t.handle) =>
      handle.receive(JSON.stringify({
        type: "answer", sessionId: "s1", generation: 1, action: "approve", requestId: "req-00001",
        ...(body.action === "text" ? {} : { pendingId: 1 }), ...body,
      }));
    return { ...t, attention, settle, writes, answers, send, setPending, sleep };
  }

  it("advertises answer-v1 only with the attention store and the answers option", async () => {
    const t = await answering("awaiting-approval");
    expect(t.sent[0]).toMatchObject({ capabilities: expect.arrayContaining(["answer-v1"]) });
    const bare = setup(undefined, undefined, undefined, { answers: {} });
    await bare.hello();
    expect(bare.sent[0]).not.toHaveProperty("capabilities");
    t.hub.dispose();
  });

  it("writes 1 for approve and marks the session working", async () => {
    const t = await answering("awaiting-approval");
    t.send({});
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.writes()).toEqual(["1"]);
    expect(t.settle).toHaveBeenCalledWith("s1", "working");
    expect(t.answers()[0]).toEqual({ type: "answered", requestId: "req-00001", sessionId: "s1", result: "sent" });
    t.hub.dispose();
  });

  it("writes Esc for deny and marks the session waiting for input", async () => {
    const t = await answering("awaiting-approval");
    t.send({ action: "deny" });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.writes()).toEqual(["\x1b"]);
    expect(t.settle).toHaveBeenCalledWith("s1", "awaiting-input");
    t.hub.dispose();
  });

  it("does not write for an older wait", async () => {
    const t = await answering("awaiting-approval");
    t.send({ generation: 0 });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.answers()[0]).toMatchObject({ result: "stale" });
    expect(t.writes()).toEqual([]);
    t.hub.dispose();
  });

  it("does not write when the session is no longer waiting for approval", async () => {
    const t = await answering("working");
    t.send({ generation: 0 });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.answers()[0]).toMatchObject({ result: "stale" });
    expect(t.writes()).toEqual([]);
    t.hub.dispose();
  });

  it("refuses approve when the request cannot be answered from a card", async () => {
    const t = await answering("awaiting-approval", { id: 1, tool: "AskUserQuestion", summary: null, answerable: false });
    t.send({});
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.answers()[0]).toMatchObject({ result: "unsupported" });
    expect(t.writes()).toEqual([]);
    t.hub.dispose();
  });

  it("does not type into a request the card did not show (same wait, new prompt)", async () => {
    const t = await answering("awaiting-approval");
    t.setPending({ id: 2, tool: "Bash", summary: "rm -rf build", answerable: true });
    t.send({ pendingId: 1 });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.answers()[0]).toMatchObject({ result: "stale" });
    expect(t.writes()).toEqual([]);
  });

  it("does not type after the request was answered at a terminal", async () => {
    // A person pressed 1 at the PC: no hook comes, the status stays awaiting-approval, the request is gone.
    const t = await answering("awaiting-approval");
    t.setPending(null);
    t.send({ action: "deny" });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.answers()[0]).toMatchObject({ result: "stale" });
    expect(t.writes()).toEqual([]);
    t.hub.dispose();
  });

  it("refuses text when the session waits in a dialog rather than at the prompt", async () => {
    const t = await answering("awaiting-input", null, false);
    t.send({ action: "text", text: "A로" });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.answers()[0]).toMatchObject({ result: "stale" });
    expect(t.writes()).toEqual([]);
    t.hub.dispose();
  });

  it("writes once when a reconnected phone resends the same request", async () => {
    const t = await answering("awaiting-approval");
    // The phone's new connection is up before the old one is noticed as gone.
    const again: RemoteServerMessage[] = [];
    const next = t.hub.open({ send: (message) => again.push(message), close: vi.fn() });
    next.receive(JSON.stringify({ type: "hello", token: "good", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
    await vi.waitFor(() => expect(again.some((m) => m.type === "sessions")).toBe(true));
    let release: () => void = () => undefined;
    t.gateway.write.mockImplementationOnce(() => new Promise<undefined>((resolve) => { release = () => resolve(undefined); }));
    t.send({});
    await vi.waitFor(() => expect(t.writes()).toEqual(["1"]));
    t.handle.closed();
    t.send({}, next);
    await flush();
    release();
    await vi.waitFor(() => expect(again.filter((m) => m.type === "answered")).toHaveLength(1));
    expect(again.find((m) => m.type === "answered")).toMatchObject({ requestId: "req-00001", result: "sent" });
    expect(t.writes()).toEqual(["1"]);
    t.hub.dispose();
  });

  it("writes a text answer in two writes with the Enter last", async () => {
    const t = await answering("awaiting-input");
    t.send({ action: "text", text: "A로" });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.writes()).toEqual(["A로", "\r"]);
    expect(t.answers()[0]).toMatchObject({ result: "sent" });
    expect(t.settle).not.toHaveBeenCalled();
    t.hub.dispose();
  });

  it("refuses text while waiting for approval", async () => {
    const t = await answering("awaiting-approval");
    t.send({ action: "text", text: "A로" });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.answers()[0]).toMatchObject({ result: "stale" });
    expect(t.writes()).toEqual([]);
    t.hub.dispose();
  });

  it("handles a repeated requestId once and repeats its result", async () => {
    const t = await answering("awaiting-approval");
    t.send({});
    t.send({});
    await vi.waitFor(() => expect(t.answers()).toHaveLength(2));
    expect(t.writes()).toEqual(["1"]);
    expect(t.answers().map((m) => (m.type === "answered" ? m.result : null))).toEqual(["sent", "sent"]);
    t.hub.dispose();
  });

  it("takes one answer per wait: a second request for the same wait is stale", async () => {
    const t = await answering("awaiting-approval");
    t.send({});
    t.send({ action: "deny", requestId: "req-00002" });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(2));
    expect(t.writes()).toEqual(["1"]);
    expect(t.answers()[1]).toMatchObject({ requestId: "req-00002", result: "stale" });
    t.hub.dispose();
  });

  it("treats the same requestId from another device as its own request", async () => {
    const t = await answering("awaiting-approval");
    t.devices.verify.mockImplementation(async (token: string) =>
      token === "good" || token === "other"
        ? { deviceId: token === "good" ? "phone" : "tablet", name: token, tokenHash: "", createdAt: "", lastSeenAt: null, role: "control" as const }
        : null,
    );
    const otherSent: RemoteServerMessage[] = [];
    const other = t.hub.open({ send: (message) => otherSent.push(message), close: vi.fn() });
    other.receive(JSON.stringify({ type: "hello", token: "other", protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }));
    await vi.waitFor(() => expect(otherSent.some((m) => m.type === "sessions")).toBe(true));
    t.send({});
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    t.send({}, other);
    await vi.waitFor(() => expect(otherSent.filter((m) => m.type === "answered")).toHaveLength(1));
    expect(otherSent.find((m) => m.type === "answered")).toMatchObject({ result: "stale" });
    expect(t.writes()).toEqual(["1"]);
    t.hub.dispose();
  });

  it("reports a write failure and lets a new request try again", async () => {
    const t = await answering("awaiting-approval");
    t.gateway.write.mockRejectedValueOnce(new Error("pty gone"));
    t.send({});
    await vi.waitFor(() => expect(t.answers()).toHaveLength(1));
    expect(t.answers()[0]).toMatchObject({ result: "failed", message: "pty gone" });
    expect(t.settle).not.toHaveBeenCalled();
    t.send({ requestId: "req-00002" });
    await vi.waitFor(() => expect(t.answers()).toHaveLength(2));
    expect(t.answers()[1]).toMatchObject({ result: "sent" });
    t.hub.dispose();
  });

  it("answers without being attached and stays quiet after the connection closed", async () => {
    const t = await answering("awaiting-approval");
    t.handle.closed();
    await flush();
    const before = t.sent.length;
    t.send({});
    await flush();
    await flush();
    expect(t.sent.length).toBe(before);
    t.hub.dispose();
  });
});

describe("RemoteSessionHub choice and plan cards", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });
  const question = (count: number, multiSelect = false) => ({
    question: "Q", header: "H", multiSelect,
    options: Array.from({ length: count }, (_, index) => ({ label: `o${index + 1}`, description: "" })),
  });
  const QUESTION: RemotePending = { id: 1, kind: "question", tool: "AskUserQuestion", summary: null, questions: [question(3)], answerable: true };
  const PLAN: RemotePending = { id: 1, kind: "plan", tool: "ExitPlanMode", summary: null, plan: "# 계획", answerable: true };

  async function card(pending: RemotePending) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-hub-choice-"));
    dirs.push(dir);
    const attention = new MobileAttentionStore(path.join(dir, "attention.json"));
    const sleep = vi.fn(async (_ms: number) => undefined);
    const t = setup(attention, undefined, undefined, { answers: { sleep } });
    t.gateway.list.mockReturnValue([view("s1", { status: "awaiting-approval" })]);
    const settle = vi.fn((_id: string, _status: string) => undefined);
    Object.assign(t.gateway, { pending: vi.fn(() => pending), settle });
    await t.hello();
    await vi.waitFor(() => expect(t.sent.some((m) => m.type === "sessions")).toBe(true));
    const writes = () => t.gateway.write.mock.calls.map((call) => (call as unknown[])[1]);
    const answers = () => t.sent.filter((m) => m.type === "answered");
    const send = (body: Record<string, unknown>) =>
      t.handle.receive(JSON.stringify({ type: "answer", sessionId: "s1", generation: 1, pendingId: 1, requestId: "req-00001", ...body }));
    const answered = async (count = 1) => {
      await vi.waitFor(() => expect(answers()).toHaveLength(count));
      return answers()[count - 1];
    };
    return { ...t, settle, sleep, writes, send, answered, attention };
  }

  it("picks one option, pausing between keys, and marks the session working", async () => {
    const t = await card(QUESTION);
    t.send({ action: "choose", choices: [{ picks: [2] }] });
    expect(await t.answered()).toMatchObject({ result: "sent" });
    expect(t.writes()).toEqual(["2"]);
    expect(t.settle).toHaveBeenCalledWith("s1", "working");
    t.hub.dispose();
  });

  it("answers two questions with the keys the dialog expects", async () => {
    const t = await card({ ...QUESTION, questions: [question(2, true), question(2)] });
    t.send({ action: "choose", choices: [{ picks: [2] }, { text: "teal" }] });
    expect(await t.answered()).toMatchObject({ result: "sent" });
    expect(t.writes()).toEqual(["2", "\x1b[B", "\x1b[B", "\x1b[B", "\r", "3", "teal", "\r", "\r"]);
    expect(t.sleep).toHaveBeenCalledTimes(t.writes().length - 1);
    expect(t.sleep).toHaveBeenCalledWith(300);
    t.hub.dispose();
  });

  it("approves a plan or types what to change", async () => {
    const approve = await card(PLAN);
    approve.send({ action: "plan", choice: 2 });
    expect(await approve.answered()).toMatchObject({ result: "sent" });
    expect(approve.writes()).toEqual(["2"]);
    approve.hub.dispose();
    const change = await card(PLAN);
    change.send({ action: "plan", choice: 3, text: "짧게" });
    expect(await change.answered()).toMatchObject({ result: "sent" });
    expect(change.writes()).toEqual(["3", "짧게", "\r"]);
    change.hub.dispose();
  });

  it("never sends approve or deny keys into a question or plan dialog", async () => {
    for (const pending of [QUESTION, PLAN]) {
      const t = await card(pending);
      t.send({ action: "approve" });
      expect(await t.answered()).toMatchObject({ result: "unsupported" });
      expect(t.writes()).toEqual([]);
      t.hub.dispose();
    }
  });

  it("refuses an answer of the wrong kind, a wrong count, a cut dialog or another request", async () => {
    const cases: Array<[RemotePending, Record<string, unknown>, string]> = [
      [QUESTION, { action: "plan", choice: 1 }, "unsupported"],
      [PLAN, { action: "choose", choices: [{ picks: [1] }] }, "unsupported"],
      [QUESTION, { action: "choose", choices: [{ picks: [1] }, { picks: [1] }] }, "unsupported"],
      [{ ...QUESTION, answerable: false, truncated: true }, { action: "choose", choices: [{ picks: [1] }] }, "unsupported"],
      [QUESTION, { action: "choose", choices: [{ picks: [1] }], pendingId: 2 }, "stale"],
    ];
    for (const [pending, body, result] of cases) {
      const t = await card(pending);
      t.send(body);
      expect(await t.answered()).toMatchObject({ result });
      expect(t.writes()).toEqual([]);
      t.hub.dispose();
    }
  });

  it("does not answer the same wait again after a key went in and a later one failed", async () => {
    const t = await card({ ...QUESTION, questions: [question(2), question(2)] });
    t.gateway.write.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("pty gone"));
    t.send({ action: "choose", choices: [{ picks: [1] }, { picks: [2] }] });
    expect(await t.answered()).toMatchObject({ result: "failed", message: expect.stringContaining("일부만") });
    t.send({ action: "choose", choices: [{ picks: [1] }, { picks: [2] }], requestId: "req-00002" });
    expect(await t.answered(2)).toMatchObject({ result: "stale" });
    expect(t.settle).not.toHaveBeenCalled();
    t.hub.dispose();
  });

  it("stops typing when someone else types into the session between keys", async () => {
    const t = await card({ ...QUESTION, questions: [question(2), question(2)] });
    let typed = 0;
    Object.assign(t.gateway, { inputCount: vi.fn(() => typed) });
    t.gateway.write.mockImplementation(async () => { typed += 1; });
    // A person presses a key at the PC while the hub waits between its own keys.
    t.sleep.mockImplementationOnce(async () => { typed += 1; });
    t.send({ action: "choose", choices: [{ picks: [1] }, { picks: [2] }] });
    expect(await t.answered()).toMatchObject({ result: "failed", message: expect.stringContaining("일부만") });
    expect(t.writes()).toEqual(["1"]);
    expect(t.settle).not.toHaveBeenCalled();
    t.hub.dispose();
  });

  it("stops typing when the dialog moved on between keys", async () => {
    const t = await card({ ...QUESTION, questions: [question(2), question(2)] });
    t.sleep.mockImplementationOnce(async () => {
      // Claude finished the dialog some other way: its turn ended.
      t.emit({ type: "status", sessionId: "s1", status: "awaiting-input" });
      await vi.waitFor(async () => expect((await t.attention.current("s1")).generation).toBe(2));
    });
    t.send({ action: "choose", choices: [{ picks: [1] }, { picks: [2] }] });
    expect(await t.answered()).toMatchObject({ result: "failed", message: expect.stringContaining("일부만") });
    expect(t.writes()).toEqual(["1"]);
    t.hub.dispose();
  });

  it("lets a new request try again when the first key failed", async () => {
    const t = await card(QUESTION);
    t.gateway.write.mockRejectedValueOnce(new Error("pty gone"));
    t.send({ action: "choose", choices: [{ picks: [1] }] });
    expect(await t.answered()).toMatchObject({ result: "failed" });
    t.send({ action: "choose", choices: [{ picks: [1] }], requestId: "req-00002" });
    expect(await t.answered(2)).toMatchObject({ result: "sent" });
    t.hub.dispose();
  });
});

describe("RemoteSessionHub mark-seen", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  it("advertises mark-seen-v1 and marks a session seen without attaching, syncing desktop markSeen", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-hub-mark-seen-"));
    dirs.push(dir);
    const attention = new MobileAttentionStore(path.join(dir, "attention.json"));
    const t = setup(attention);
    const markSeen = vi.fn();
    Object.assign(t.gateway, { markSeen });
    await t.hello();
    expect(t.sent[0]).toMatchObject({ capabilities: expect.arrayContaining(["mark-seen-v1"]) });

    t.emit({ type: "status", sessionId: "s1", status: "awaiting-input" });
    await vi.waitFor(async () => expect((await attention.current("s1")).generation).toBe(1));

    // Not attached, no explicit generation: hub resolves current generation and calls desktop markSeen.
    t.handle.receive(JSON.stringify({ type: "mark-seen", sessionId: "s1" }));
    await vi.waitFor(() => expect(t.sent.some((m) => m.type === "seen" && m.sessionId === "s1")).toBe(true));
    expect(await attention.current("s1")).toEqual({ generation: 1, seenThrough: 1 });
    expect(markSeen).toHaveBeenCalledWith("s1");
    t.hub.dispose();
  });
});

describe("RemoteSessionHub control", () => {
  const controls: SessionControl[] = [];
  const dirs: string[] = [];
  afterEach(async () => {
    for (const control of controls.splice(0)) control.dispose();
    await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  async function controlled(role: "control" | "view" = "control", attention?: MobileAttentionStore) {
    const control = new SessionControl();
    controls.push(control);
    const assistants = { enabled: () => true, subscribe: vi.fn(() => () => undefined), send: vi.fn(async (): Promise<RemoteSendResult> => ({ ok: false, message: "x" })) };
    const t = setup(attention, undefined, assistants, {
      control,
      deviceName: async (id) => (id === "phone" ? "폰" : null),
      ...(attention ? { answers: { sleep: async () => undefined } } : {}),
    });
    const extra = { rename: vi.fn(async () => undefined), moveToShelf: vi.fn(async () => undefined) };
    Object.assign(t.gateway, extra);
    t.devices.verify.mockImplementation(async (token: string) =>
      ({ deviceId: token === "good" ? "phone" : token, name: "폰", tokenHash: "", createdAt: "", lastSeenAt: null, role } as never));
    t.gateway.attach.mockImplementation(async () => ({ session: view("s1"), replay: "", sequence: 0 }));
    await t.hello();
    await vi.waitFor(() => expect(t.sent.some((m) => m.type === "sessions")).toBe(true));
    const send = async (message: object, handle = t.handle) => {
      handle.receive(JSON.stringify(message));
      await flush();
      await flush();
    };
    const connect = async (token = "good") => {
      const received: RemoteServerMessage[] = [];
      const handle = t.hub.open({ send: (message) => received.push(message), close: vi.fn() });
      await send({ type: "hello", token, protocolVersion: REMOTE_PROTOCOL_VERSION, mode: "ui" }, handle);
      return { handle, received };
    };
    await send({ type: "attach", sessionId: "s1" });
    return { ...t, ...extra, control, assistants, send, connect };
  }

  it("announces control-v1, the role, and who controls each session", async () => {
    const t = await controlled();
    expect(t.sent[0]).toMatchObject({ type: "welcome", role: "control", capabilities: expect.arrayContaining(["control-v1"]) });
    expect(t.sent.find((m) => m.type === "sessions")).toMatchObject({ sessions: [{ id: "s1", control: null }] });
    t.control.input("s1", { kind: "local" });
    await t.send({ type: "list" });
    expect(t.sent.filter((m) => m.type === "sessions").at(-1)).toMatchObject({ sessions: [{ control: { kind: "local" } }] });
  });

  it("says nothing about control without the control option", async () => {
    const t = setup();
    await t.hello();
    expect(t.sent[0]).not.toHaveProperty("role");
    expect(t.sent[0]).not.toHaveProperty("capabilities");
    const list = t.sent.find((m) => m.type === "sessions") as { sessions: RemoteSessionSummary[] };
    expect(list.sessions[0]).not.toHaveProperty("control");
    t.hub.setDeviceRole("phone", "view");
    expect(t.sent.some((m) => m.type === "role")).toBe(false);
  });

  it.each([
    { type: "write", sessionId: "s1", data: "a" },
    { type: "stop", sessionId: "s1" },
    { type: "resume", sessionId: "s1" },
    { type: "remove", sessionId: "s1" },
    { type: "rename", sessionId: "s1", name: "이름" },
    { type: "create", projectId: "p1", kind: "claude" },
    { type: "shelf", sessionId: "s1", shelf: "hidden" },
    { type: "claim-control", sessionId: "s1" },
    { type: "assistants-send", requestId: "req-00001", run: "r", mail: {} },
    { type: "answer", sessionId: "s1", generation: 1, action: "approve", pendingId: 1, requestId: "req-00001" },
    { type: "answer", sessionId: "s1", generation: 1, action: "text", text: "a", requestId: "req-00001" },
  ])("refuses $type from a view-only device", async (message) => {
    const t = await controlled("view");
    await t.send(message);
    expect(t.sent.at(-1)).toEqual({ type: "error", code: "failed", message: VIEW_ONLY_REFUSED });
    for (const change of [t.gateway.write, t.gateway.stop, t.gateway.resume, t.gateway.remove, t.gateway.create, t.rename, t.moveToShelf, t.assistants.send]) {
      expect(change).not.toHaveBeenCalled();
    }
    expect(t.control.entries()).toEqual([]);
  });

  it.each([
    { type: "write", sessionId: "s1", data: "\x1b[I" },
    { type: "resize", sessionId: "s1", cols: 40, rows: 20 },
    { type: "releaseSize", sessionId: "s1" },
  ])("quietly drops automatic $type from a view-only device", async (message) => {
    const t = await controlled("view");
    const before = t.sent.length;
    await t.send(message);
    expect(t.sent).toHaveLength(before);
    expect(t.gateway.write).not.toHaveBeenCalled();
    expect(t.resize).not.toHaveBeenCalled();
  });

  it("lets a view-only device watch", async () => {
    const t = await controlled("view");
    expect(t.sent[0]).toMatchObject({ role: "view" });
    expect(t.sent.some((m) => m.type === "attached")).toBe(true);
    await t.send({ type: "catalog" });
    expect(t.sent.at(-1)).toMatchObject({ type: "catalog" });
  });

  it("applies a role change to an open connection", async () => {
    const t = await controlled();
    await t.send({ type: "write", sessionId: "s1", data: "a" });
    t.hub.setDeviceRole("phone", "view");
    expect(t.sent.at(-1)).toEqual({ type: "role", role: "view" });
    await t.send({ type: "write", sessionId: "s1", data: "b" });
    expect(t.gateway.write).toHaveBeenCalledTimes(1);
    expect(t.sent.at(-1)).toMatchObject({ type: "error", code: "failed" });
  });

  it("gives the sizes back when a device becomes view-only", async () => {
    const t = await controlled();
    t.gateway.list.mockReturnValue([view("s1"), view("s2")]);
    await t.sizes.desktopResize("s1", 120, 40);
    await t.sizes.desktopResize("s2", 100, 30);
    await t.send({ type: "resize", sessionId: "s1", cols: 40, rows: 20 });
    await t.send({ type: "attach", sessionId: "s2" });
    await t.send({ type: "resize", sessionId: "s2", cols: 40, rows: 20 });
    await t.send({ type: "detach", sessionId: "s2", keepSize: true });
    expect(t.sizes.deviceOwned()).toHaveLength(2);
    t.hub.setDeviceRole("tablet", "view");
    await flush();
    expect(t.sizes.deviceOwned()).toHaveLength(2);
    t.hub.setDeviceRole("phone", "view");
    await flush();
    expect(t.sizes.deviceOwned()).toEqual([]);
    expect(t.resize).toHaveBeenCalledWith("s1", 120, 40);
    expect(t.resize).toHaveBeenCalledWith("s2", 100, 30);
  });

  it("refuses typing while the PC controls, until the phone claims it", async () => {
    const t = await controlled();
    const other = await t.connect("tablet");
    t.control.input("s1", { kind: "local" });
    await flush();
    await t.send({ type: "write", sessionId: "s1", data: "a" });
    expect(t.sent.at(-1)).toEqual({ type: "error", code: "controlled", message: CONTROL_REFUSED });
    expect(t.gateway.write).not.toHaveBeenCalled();
    await t.send({ type: "claim-control", sessionId: "s1" });
    await t.send({ type: "write", sessionId: "s1", data: "a" });
    expect(t.gateway.write).toHaveBeenCalledWith("s1", "a");
    const news = { type: "control", sessionId: "s1", holder: { kind: "remote", deviceId: "phone", name: "폰" } };
    expect(t.sent).toContainEqual(news);
    expect(other.received).toContainEqual(news);
  });

  it("lets automatic replies and sizes through while the PC controls", async () => {
    const t = await controlled();
    t.control.input("s1", { kind: "local" });
    await t.send({ type: "write", sessionId: "s1", data: "\x1b[I" });
    await t.send({ type: "resize", sessionId: "s1", cols: 40, rows: 20 });
    expect(t.gateway.write).toHaveBeenCalledWith("s1", "\x1b[I");
    expect(t.resize).toHaveBeenCalled();
    expect(t.control.holder("s1")).toEqual({ kind: "local" });
  });

  it.each([
    { type: "stop", sessionId: "s1" },
    { type: "resume", sessionId: "s1" },
    { type: "remove", sessionId: "s1" },
    { type: "rename", sessionId: "s1", name: "이름" },
  ])("refuses $type while the PC controls and does not take control when free", async (message) => {
    const t = await controlled();
    if (message.type === "resume") t.gateway.list.mockReturnValue([view("s1", { status: "exited", pid: null })]);
    const change = message.type === "rename" ? t.rename : t.gateway[message.type as "stop" | "resume" | "remove"];
    t.control.input("s1", { kind: "local" });
    await flush();
    await t.send(message);
    // Not "controlled": the client keeps that one quiet, and a menu action must say why it did nothing.
    expect(t.sent.at(-1)).toEqual({ type: "error", code: "failed", message: CONTROL_REFUSED });
    expect(change).not.toHaveBeenCalled();
    t.control.forget("s1");
    await t.send(message);
    expect(change).toHaveBeenCalledTimes(1);
    expect(t.control.holder("s1")).toBeNull();
  });

  it("does not take control by typing into a session it is not attached to or that has ended", async () => {
    const t = await controlled();
    await t.send({ type: "detach", sessionId: "s1" });
    await t.send({ type: "write", sessionId: "s1", data: "a" });
    expect(t.sent.at(-1)).toMatchObject({ code: "not-attached" });
    await t.send({ type: "attach", sessionId: "s1" });
    t.gateway.list.mockReturnValue([view("s1", { status: "exited", pid: null })]);
    await t.send({ type: "write", sessionId: "s1", data: "a" });
    await t.send({ type: "claim-control", sessionId: "s1" });
    await t.send({ type: "claim-control", sessionId: "none" });
    expect(t.control.entries()).toEqual([]);
  });

  it("keeps the phone's control across a short disconnect", async () => {
    const t = await controlled();
    await t.send({ type: "write", sessionId: "s1", data: "a" });
    t.handle.closed();
    await flush();
    const again = await t.connect();
    expect(again.received.find((m) => m.type === "sessions")).toMatchObject({
      sessions: [{ control: { kind: "remote", deviceId: "phone", name: "폰" } }],
    });
  });

  it("answers cards without control but needs it for text", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-hub-control-"));
    dirs.push(dir);
    const attention = new MobileAttentionStore(path.join(dir, "attention.json"));
    const t = await controlled("control", attention);
    Object.assign(t.gateway, {
      pending: () => ({ id: 1, tool: "Bash", summary: "npm test", answerable: true }),
      settle: vi.fn(),
      promptOpen: () => true,
    });
    const status = async (next: TerminalSessionView["status"]) => {
      t.gateway.list.mockReturnValue([view("s1", { status: next })]);
      t.emit({ type: "status", sessionId: "s1", status: next });
      await vi.waitFor(() => expect(t.sent.at(-1)).toMatchObject({ type: "status", status: next }));
      return (await attention.current("s1")).generation;
    };
    const answer = async (requestId: string, body: object) => {
      await t.send({ type: "answer", sessionId: "s1", requestId, ...body });
      await vi.waitFor(() => expect(t.sent.some((m) => m.type === "answered" && m.requestId === requestId)).toBe(true));
      return t.sent.find((m) => m.type === "answered" && m.requestId === requestId);
    };
    t.control.input("s1", { kind: "local" });
    await flush();
    const approval = await status("awaiting-approval");
    expect(await answer("req-00001", { generation: approval, action: "approve", pendingId: 1 })).toMatchObject({ result: "sent" });
    expect(t.control.holder("s1")).toEqual({ kind: "local" });
    await status("working");
    const input = await status("awaiting-input");
    const text = { generation: input, action: "text", text: "안녕" };
    expect(await answer("req-00002", text)).toMatchObject({ result: "failed", message: CONTROL_REFUSED });
    await t.send({ type: "claim-control", sessionId: "s1" });
    expect(await answer("req-00003", text)).toMatchObject({ result: "sent" });
    t.hub.dispose();
  });
});
