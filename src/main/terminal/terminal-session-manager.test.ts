// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { sizeMarker, stripSizeMarkers } from "../../shared/terminal-replay";
import type { TerminalLaunchSpec } from "../../shared/terminal-types";
import {
  OutputRingBuffer,
  TerminalSessionManager,
  type ManagedPty,
  type ManagedPtyFactory,
} from "./terminal-session-manager";

class FakePty implements ManagedPty {
  readonly pid = 4123;
  readonly write = vi.fn();
  readonly resize = vi.fn();
  readonly kill = vi.fn();
  private dataListener: (data: string) => void = () => undefined;
  private exitListener: (event: { exitCode: number; signal?: number }) => void = () => undefined;

  onData(listener: (data: string) => void): { dispose(): void } {
    this.dataListener = listener;
    return { dispose: () => { this.dataListener = () => undefined; } };
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void } {
    this.exitListener = listener;
    return { dispose: () => { this.exitListener = () => undefined; } };
  }

  emitData(data: string): void {
    this.dataListener(data);
  }

  emitExit(exitCode: number): void {
    this.exitListener({ exitCode });
  }
}

function launchSpec(): TerminalLaunchSpec {
  return {
    sessionId: "session-1",
    projectId: "project-1",
    tool: null,
    kind: "powershell",
    statusAdapter: "signals",
    cwd: "C:\\Work\\Example",
    executable: "pwsh.exe",
    args: ["-NoLogo"],
    env: { SYSTEMROOT: "C:\\Windows" },
    cols: 100,
    rows: 32,
    createdAt: "2026-07-11T00:00:00.000Z",
  };
}

describe("TerminalSessionManager", () => {
  it("does not kill a PTY again when force release follows stop before its exit event", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create(launchSpec());
    manager.stop("session-1");
    manager.release("session-1", undefined, true);
    expect(pty.kill).toHaveBeenCalledTimes(1);
    expect(() => manager.attach("session-1")).toThrow(/Unknown terminal/);
  });

  it("retries a failed stop when an explicit release still needs to kill the PTY", () => {
    const pty = new FakePty();
    pty.kill.mockImplementationOnce(() => { throw new Error("kill failed"); });
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create(launchSpec());
    expect(() => manager.stop("session-1")).toThrow("kill failed");
    manager.release("session-1", undefined, true);
    expect(pty.kill).toHaveBeenCalledTimes(2);
    expect(() => manager.attach("session-1")).toThrow(/Unknown terminal/);
  });
  it("releases repeated exited sessions, replay buffers and PTY subscriptions", () => {
    const events = vi.fn();
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, events);
    for (let index = 0; index < 4; index++) {
      const sessionId = `released-${index}`;
      manager.create({ ...launchSpec(), sessionId });
      pty.emitData("x".repeat(5 * 1024 * 1024));
      pty.emitExit(0);
      manager.release(sessionId);
      expect(() => manager.attach(sessionId)).toThrow(/Unknown terminal/);
      events.mockClear();
      pty.emitData("late");
      pty.emitExit(1);
      expect(events).not.toHaveBeenCalled();
    }
    expect((manager as unknown as { sessions: Map<string, unknown> }).sessions.size).toBe(0);
  });

  it("disposes replaced listeners and ignores release for an old generation", () => {
    const first = new FakePty();
    const second = new FakePty();
    const factory = { spawn: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second) };
    const events = vi.fn();
    const manager = new TerminalSessionManager(factory, events);
    manager.create({ ...launchSpec(), generation: "old" });
    first.emitExit(0);
    manager.create({ ...launchSpec(), generation: "new" });
    manager.release("session-1", "old", true);
    events.mockClear();
    first.emitExit(2);
    first.emitData("stale");
    expect(events).not.toHaveBeenCalled();
    expect(stripSizeMarkers(manager.attach("session-1").replay)).toBe("");
    expect(second.kill).not.toHaveBeenCalled();
    manager.release("session-1", "new");
    expect(manager.attach("session-1").session.status).toBe("starting");
    manager.release("session-1", "new", true);
    expect(second.kill).toHaveBeenCalledOnce();
    expect(() => manager.attach("session-1")).toThrow(/Unknown terminal/);
  });
  it("seeds restored output into the bounded replay buffer", () => {
    const manager = new TerminalSessionManager({ spawn: () => new FakePty() }, () => undefined, 64);
    manager.create({ ...launchSpec(), initialReplay: "old history\n" });

    expect(stripSizeMarkers(manager.attach("session-1").replay)).toBe("old history\n");
  });
  it("creates a session and publishes output and lifecycle events", () => {
    const pty = new FakePty();
    const factory: ManagedPtyFactory = { spawn: vi.fn(() => pty) };
    const events = vi.fn();
    const manager = new TerminalSessionManager(factory, events);

    const session = manager.create(launchSpec());
    pty.emitData("PowerShell ready\r\n");
    pty.emitExit(0);

    expect(factory.spawn).toHaveBeenCalledWith("pwsh.exe", ["-NoLogo"], {
      cwd: "C:\\Work\\Example",
      env: { SYSTEMROOT: "C:\\Windows" },
      cols: 100,
      rows: 32,
    });
    expect(session).toMatchObject({ id: "session-1", pid: 4123, status: "starting" });
    expect(events).toHaveBeenCalledWith({
      type: "data",
      sessionId: "session-1",
      data: "PowerShell ready\r\n",
      sequence: 1,
    });
    expect(events).toHaveBeenCalledWith({ type: "status", sessionId: "session-1", status: "idle" });
    expect(events).toHaveBeenCalledWith({ type: "exit", sessionId: "session-1", exitCode: 0 });
  });

  it("forwards input and resize only to the addressed PTY", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create(launchSpec());

    manager.write("session-1", "Get-ChildItem\r");
    manager.resize("session-1", 140, 44);

    expect(pty.write).toHaveBeenCalledWith("Get-ChildItem\r");
    expect(pty.resize).toHaveBeenCalledWith(140, 44);
  });

  it("ignores a resize that lands after the PTY has exited", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create(launchSpec());

    // ConPTY closes before onExit is delivered; node-pty throws on a resize in that gap.
    pty.resize.mockImplementationOnce(() => { throw new Error("Cannot resize a pty that has already exited"); });
    expect(() => manager.resize("session-1", 120, 40)).not.toThrow();

    pty.emitExit(1);
    manager.resize("session-1", 120, 40);
    expect(pty.resize).toHaveBeenCalledTimes(1);

    pty.resize.mockImplementationOnce(() => { throw new Error("boom"); });
    const live = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    live.create(launchSpec());
    expect(() => live.resize("session-1", 120, 40)).toThrow("boom");
  });

  it("returns bounded replay output when a renderer attaches", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined, 10);
    manager.create(launchSpec());
    pty.emitData("123456");
    pty.emitData("7890AB");

    const attachment = manager.attach("session-1");
    const output = stripSizeMarkers(attachment.replay);

    expect(output).toBe("7890AB");
    expect(attachment.sequence).toBe(2);
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(10);
  });

  it("records the width output was written at, in order with that output", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create({ ...launchSpec(), initialReplay: "history" });

    pty.emitData("wide");
    manager.resize("session-1", 120, 40);
    pty.emitData("narrow");

    expect(manager.attach("session-1").replay).toBe(
      `history${sizeMarker(100, 32)}wide${sizeMarker(120, 40)}narrow`,
    );
  });

  it("still reaches the PTY on a same-size resize, but records nothing for it", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create(launchSpec());

    // ConPTY repaints on this call, which is what repairs a damaged full-screen frame.
    manager.resize("session-1", 100, 32);

    expect(pty.resize).toHaveBeenCalledWith(100, 32);
    expect(manager.attach("session-1").replay).toBe(sizeMarker(100, 32));
  });

  it("records nothing for a resize the PTY did not take", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create(launchSpec());

    pty.resize.mockImplementationOnce(() => { throw new Error("Cannot resize a pty that has already exited"); });
    manager.resize("session-1", 120, 40);
    expect(manager.attach("session-1").replay).toBe(sizeMarker(100, 32));

    pty.emitExit(1);
    manager.resize("session-1", 90, 20);
    expect(manager.attach("session-1").replay).toBe(sizeMarker(100, 32));
  });

  it("tells the coordinator about each size, so the log can record it too", () => {
    const pty = new FakePty();
    const events = vi.fn();
    const manager = new TerminalSessionManager({ spawn: () => pty }, events);

    manager.create({ ...launchSpec(), generation: "generation-1" });
    manager.resize("session-1", 100, 32);
    manager.resize("session-1", 120, 40);

    const sizes = events.mock.calls.flatMap(([event]) => (event.type === "size" ? [event] : []));
    expect(sizes).toEqual([
      { type: "size", sessionId: "session-1", cols: 100, rows: 32, generation: "generation-1" },
      { type: "size", sessionId: "session-1", cols: 120, rows: 40, generation: "generation-1" },
    ]);
  });

  it("does not count a size record as output a renderer could have missed", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create(launchSpec());

    pty.emitData("one");
    manager.resize("session-1", 120, 40);

    expect(manager.attach("session-1").sequence).toBe(1);
  });

  it("still knows the last size after the output around it was dropped", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined, 40);
    manager.create(launchSpec());
    manager.resize("session-1", 120, 40);

    pty.emitData("x".repeat(40));

    expect(manager.attach("session-1").replay).toBe(`${sizeMarker(120, 40)}${"x".repeat(40)}`);
  });

  it("kills a running session and rejects unknown session ids", () => {
    const pty = new FakePty();
    const manager = new TerminalSessionManager({ spawn: () => pty }, () => undefined);
    manager.create(launchSpec());

    manager.stop("session-1");

    expect(pty.kill).toHaveBeenCalledTimes(1);
    expect(() => manager.write("missing", "x")).toThrow(/unknown terminal session/i);
  });

  it("maps Codex OSC notifications and submitted input to unified states", () => {
    const pty = new FakePty();
    const events = vi.fn();
    const manager = new TerminalSessionManager({ spawn: () => pty }, events);
    manager.create({ ...launchSpec(), kind: "codex", statusAdapter: "osc9" });
    pty.emitData("\u001b]9;approval-requested\u0007");
    pty.emitData("\u001b]9;agent-turn-complete\u0007");
    manager.write("session-1", "continue\r");

    expect(events).toHaveBeenCalledWith({
      type: "status",
      sessionId: "session-1",
      status: "awaiting-approval",
    });
    expect(events).toHaveBeenCalledWith({
      type: "status",
      sessionId: "session-1",
      status: "awaiting-input",
    });
    expect(events).toHaveBeenLastCalledWith({ type: "status", sessionId: "session-1", status: "working" });
  });

  it("does not mark a session working for the Enter that answers a first-run dialog", () => {
    const pty = new FakePty();
    const events = vi.fn();
    const manager = new TerminalSessionManager({ spawn: () => pty }, events);
    manager.create({ ...launchSpec(), kind: "codex", statusAdapter: "osc9" });
    pty.emitData("› Ask Codex to do anything\r\n");
    pty.emitData("Hooks need review\r\n› 1. Review hooks\r\n  2. Trust all and continue\r\n");
    manager.write("session-1", "2");
    // Codex repaints the dialog for the moved selection, then takes the Enter.
    pty.emitData("  1. Review hooks\r\n› 2. Trust all and continue\r\n");
    manager.write("session-1", "\r");
    pty.emitData("Trusting hooks...  Review hooks  Trust all and continue");
    pty.emitData("› Ask Codex to do anything\r\n  ? for shortcuts");
    manager.write("session-1", "continue\r");

    const statuses = events.mock.calls.flatMap(([event]) => (event.type === "status" ? [event.status] : []));
    // idle on the first byte, and working only for the prompt submitted after the dialog.
    expect(statuses).toEqual(["starting", "idle", "working"]);
  });

  it("treats a completed Codex response carried in an OSC 9 payload as input wait", () => {
    const pty = new FakePty();
    const events = vi.fn();
    const manager = new TerminalSessionManager({ spawn: () => pty }, events);
    manager.create({ ...launchSpec(), kind: "codex", statusAdapter: "osc9" });

    manager.write("session-1", "continue\r");
    pty.emitData("\u001b]9;작업을 완료했습니다");
    pty.emitData("\u0007");

    expect(events).toHaveBeenLastCalledWith({ type: "status", sessionId: "session-1", status: "awaiting-input" });
  });

  it("does not read ConEmu OSC 9;N sequences such as progress as a Codex notification", () => {
    const pty = new FakePty();
    const events = vi.fn();
    const manager = new TerminalSessionManager({ spawn: () => pty }, events);
    manager.create({ ...launchSpec(), kind: "codex", statusAdapter: "osc9" });

    manager.write("session-1", "continue\r");
    pty.emitData("\u001b]9;4;3;\u0007");
    pty.emitData("\u001b]9;4;1;40\u001b\\");
    pty.emitData("\u001b]9;9;C:\\dev\u0007");
    pty.emitData("\u001b]9;4;0\u0007");

    const statuses = events.mock.calls.flatMap(([event]) => (event.type === "status" ? [event.status] : []));
    expect(statuses).toEqual(["starting", "working"]);
  });

  it("maps Antigravity OSC 7501 reports to unified states and reports the conversation title", () => {
    const pty = new FakePty();
    const events = vi.fn();
    const manager = new TerminalSessionManager({ spawn: () => pty }, events);
    manager.create({ ...launchSpec(), kind: "agy", statusAdapter: "osc7501" });
    const b64 = (text: string) => Buffer.from(text).toString("base64");
    const report = (fields: string) => `\u001b]7501;${fields}\u0007`;
    // Start-up: a sign-in check, then idle before any prompt.
    pty.emitData(report(`state=blocked:kind=auth:app=antigravity:msg=${b64("Sign in required")}`));
    pty.emitData(report("state=idle:app=antigravity"));
    manager.write("session-1", "hi\r");
    pty.emitData(report("state=working:app=antigravity"));
    pty.emitData(report(`state=working:app=antigravity:title=${b64("Greeting")}`));
    pty.emitData(report(`state=blocked:app=antigravity:title=${b64("Greeting")}`));
    pty.emitData(report(`state=working:app=antigravity:title=${b64("Greeting")}`));
    // A finished turn reports done, then idle: the session waits for input either way.
    pty.emitData(report(`state=done:app=antigravity:title=${b64("Greeting")}:msg=${b64("hello")}`));
    pty.emitData(report(`state=idle:app=antigravity:title=${b64("Greeting")}`));

    const statuses = events.mock.calls.flatMap(([event]) => (event.type === "status" ? [event.status] : []));
    // The sign-in check at start-up resolves on its own and is not a question for the user.
    expect(statuses).toEqual(["starting", "idle", "working", "awaiting-approval", "working", "awaiting-input"]);
    const titles = events.mock.calls.flatMap(([event]) => (event.type === "title" ? [event.title] : []));
    expect(titles).toEqual(["Greeting"]);
  });

  it("leaves OSC 7501 reports alone for an agent with another status adapter", () => {
    const pty = new FakePty();
    const events = vi.fn();
    const manager = new TerminalSessionManager({ spawn: () => pty }, events);
    manager.create({ ...launchSpec(), kind: "codex", statusAdapter: "osc9" });
    pty.emitData("\u001b]7501;state=working:app=antigravity\u0007");

    const statuses = events.mock.calls.flatMap(([event]) => (event.type === "status" ? [event.status] : []));
    expect(statuses).toEqual(["starting", "idle"]);
  });

  it("allows an exited tab to be relaunched with the same app session id", () => {
    const first = new FakePty();
    const second = new FakePty();
    const factory: ManagedPtyFactory = { spawn: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second) };
    const manager = new TerminalSessionManager(factory, () => undefined);
    manager.create(launchSpec());
    first.emitExit(0);

    expect(() => manager.create(launchSpec())).not.toThrow();
    expect(factory.spawn).toHaveBeenCalledTimes(2);
  });
});

describe("OutputRingBuffer", () => {
  it("trims multi-byte output on a UTF-8 character boundary instead of splitting it", () => {
    const buffer = new OutputRingBuffer(8);

    buffer.append("Hi가나다");

    expect(Buffer.byteLength(buffer.toString())).toBeLessThanOrEqual(8);
    expect(buffer.toString()).not.toContain("�");
    expect(buffer.toString()).toBe("나다");
  });

  it("keeps the newest part of a restored history when later output overflows the limit", () => {
    const buffer = new OutputRingBuffer(200 * 1024);
    const recentHistory = "b".repeat(50 * 1024);

    buffer.append(`${"a".repeat(150 * 1024)}${recentHistory}`);
    buffer.append("new output");

    expect(buffer.toString().endsWith(`${recentHistory}new output`)).toBe(true);
    expect(Buffer.byteLength(buffer.toString())).toBeLessThanOrEqual(200 * 1024);
  });

  it("does not leave half a surrogate pair behind when part of a large chunk is dropped", () => {
    const buffer = new OutputRingBuffer(100 * 1024);

    // The leading x puts the pairs off the even offsets a fixed-size split would land on.
    buffer.append(`x${"🙂".repeat(40 * 1024)}`);

    const replay = buffer.toString();
    expect(replay.length).toBeGreaterThan(0);
    // A lone surrogate does not survive the round trip. Compared as a boolean to keep failures readable.
    expect(Buffer.from(replay).toString("utf8") === replay).toBe(true);
  });

  it("still replays into the modes that output it dropped had switched on", () => {
    const buffer = new OutputRingBuffer(100);

    buffer.append("\u001b[?1049h\u001b[?2004h");
    buffer.append("a".repeat(60));
    buffer.append("b".repeat(60));

    expect(buffer.toString()).toBe(`\u001b[?1049h\u001b[?2004h${"b".repeat(60)}`);
  });

  it("keeps those modes when one chunk alone overflows the limit", () => {
    const buffer = new OutputRingBuffer(100);

    buffer.append(`\u001b[?1049h${"x".repeat(200)}`);

    expect(buffer.toString()).toBe(`\u001b[?1049h${"x".repeat(100)}`);
  });

  it("assembles a mode switch split across chunks it dropped one by one", () => {
    const buffer = new OutputRingBuffer(10);

    buffer.append("\u001b[?10");
    buffer.append("49h");
    buffer.append("abcdefgh");

    expect(buffer.toString()).toBe("\u001b[?1049habcdefgh");
  });

  it("does not start the replay in the middle of a sequence", () => {
    const buffer = new OutputRingBuffer(20);

    buffer.append(`${"a".repeat(10)}\u001b[3`);
    buffer.append(`1m${"k".repeat(18)}`);

    expect(buffer.toString()).toBe("k".repeat(18));
  });
});

describe("TerminalSessionManager shell OSC cwd", () => {
  it("emits cwd updates for shell sessions on OSC 9;9 but not for coding agent sessions", () => {
    const shellPty = new FakePty();
    const shellEvents = vi.fn();
    const shellManager = new TerminalSessionManager({ spawn: () => shellPty }, shellEvents);
    shellManager.create({ ...launchSpec(), kind: "powershell", tool: null, cwd: "C:\\dev\\repo" });
    shellPty.emitData("\u001b]9;9;C:\\dev\\repo\\packages\\app\u0007PS> ");
    expect(shellEvents).toHaveBeenCalledWith({
      type: "cwd",
      sessionId: "session-1",
      cwd: "C:\\dev\\repo\\packages\\app",
    });

    const claudePty = new FakePty();
    const claudeEvents = vi.fn();
    const claudeManager = new TerminalSessionManager({ spawn: () => claudePty }, claudeEvents);
    claudeManager.create({ ...launchSpec(), kind: "claude", tool: null, cwd: "C:\\dev\\repo" });
    claudePty.emitData("\u001b]9;9;C:\\dev\\repo\\packages\\app\u0007");
    expect(claudeEvents.mock.calls.some(([event]) => event.type === "cwd")).toBe(false);
  });
});
