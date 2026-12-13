// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { TerminalSessionView } from "../../shared/api-types";
import type { TerminalEvent, TerminalKind } from "../../shared/terminal-types";
import { REMOTE_CONTROL_CHIP_KEY, RemoteControlMonitor } from "./remote-control-monitor";

function session(id: string, kind: TerminalKind): TerminalSessionView {
  return {
    id,
    projectId: "project-atlas",
    tool: null,
    title: null,
    name: null,
    kind,
    cwd: "C:\\work\\atlas",
    providerConversationId: null,
    interruptedByShutdown: false,
    status: "starting",
    pid: 100,
    exitCode: null,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  };
}

function setup(kinds: Record<string, TerminalKind> = {}) {
  const setChip = vi.fn();
  const monitor = new RemoteControlMonitor({
    sessionKind: (id) => kinds[id] ?? null,
    setChip,
    now: () => "2026-12-13T00:00:01.000Z",
  });
  const changes = vi.fn();
  monitor.onChange(changes);
  return { monitor, setChip, changes };
}

const data = (sessionId: string, text: string): TerminalEvent => ({ type: "data", sessionId, data: text, sequence: 1 });

describe("RemoteControlMonitor", () => {
  it("follows a remote-control session from start to on, with a chip and a snapshot", () => {
    const { monitor, setChip, changes } = setup();
    monitor.handle({ type: "created", sessionId: "rc", session: session("rc", "claude-rc") } as TerminalEvent);
    expect(monitor.snapshot().servers).toMatchObject([{ sessionId: "rc", state: "starting" }]);
    expect(setChip).toHaveBeenLastCalledWith("rc", { key: REMOTE_CONTROL_CHIP_KEY, text: "원격 시작 중", color: "blue" });

    monitor.handle(data("rc", "Remote Control v2.1.346\r\nhttps://claude.ai/code?environment=env_1\r\n"));
    expect(monitor.snapshot().servers).toMatchObject([
      { sessionId: "rc", state: "on", url: "https://claude.ai/code?environment=env_1" },
    ]);
    expect(setChip).toHaveBeenLastCalledWith("rc", { key: REMOTE_CONTROL_CHIP_KEY, text: "원격 켜짐", color: "green" });
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("ignores every other kind of session", () => {
    const { monitor, setChip, changes } = setup({ other: "claude" });
    monitor.handle(data("other", "https://claude.ai/code?environment=env_1\r\n"));
    expect(monitor.snapshot().servers).toEqual([]);
    expect(setChip).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();
  });

  it("picks up a server whose start it missed by asking what kind the session is", () => {
    const { monitor } = setup({ rc: "claude-rc" });
    monitor.handle(data("rc", "Enable Remote Control? (y/n) "));
    expect(monitor.snapshot().servers).toMatchObject([{ state: "needs-input" }]);
  });

  it("reads a stop as off, keeps an error the CLI printed, and forgets a removed session", () => {
    const { monitor, setChip } = setup({ rc: "claude-rc", bad: "claude-rc" });
    monitor.handle(data("rc", "·✔︎· Connected · atlas · main\r\nhttps://claude.ai/code?environment=env_1\r\n"));
    setChip.mockClear();
    monitor.handle({ type: "exit", sessionId: "rc", exitCode: 1 });
    expect(monitor.snapshot().servers.find((server) => server.sessionId === "rc")).toMatchObject({
      state: "stopped",
      message: "종료 코드 1",
    });
    expect(setChip).not.toHaveBeenCalled();

    monitor.handle(data("bad", "Error: You must be logged in to use Remote Control.\r\n"));
    setChip.mockClear();
    monitor.handle({ type: "exit", sessionId: "bad", exitCode: 1 });
    expect(monitor.snapshot().servers.find((server) => server.sessionId === "bad")).toMatchObject({ state: "error" });
    // The indicator tracker cleared the pane's chips on exit; the error goes back on so the pane says why it ended.
    expect(setChip).toHaveBeenCalledExactlyOnceWith("bad", { key: REMOTE_CONTROL_CHIP_KEY, text: "원격 오류", color: "red" });

    monitor.handle({ type: "removed", sessionId: "rc" } as TerminalEvent);
    expect(monitor.snapshot().servers.map((server) => server.sessionId)).toEqual(["bad"]);
  });

  it("starts over when a stopped server is resumed", () => {
    const { monitor } = setup({ rc: "claude-rc" });
    monitor.handle(data("rc", "https://claude.ai/code?environment=env_1\r\n"));
    monitor.handle({ type: "exit", sessionId: "rc", exitCode: 0 });
    monitor.handle(data("rc", "Trust C:\\work\\atlas? [y/N] "));
    expect(monitor.snapshot().servers).toMatchObject([{ state: "needs-input", url: null }]);
  });
});
