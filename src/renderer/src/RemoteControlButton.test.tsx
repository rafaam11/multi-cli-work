import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TerminalSessionView } from "@shared/api-types";
import type { RemoteControlStatus } from "@shared/remote-control-types";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pickRemoteControlSession, RemoteControlButton, remoteControlState } from "./RemoteControlButton";

function rc(id: string, overrides: Partial<TerminalSessionView> = {}): TerminalSessionView {
  return {
    id,
    projectId: "project-atlas",
    tool: null,
    title: null,
    name: null,
    kind: "claude-rc",
    cwd: "C:\\work\\atlas",
    providerConversationId: null,
    interruptedByShutdown: false,
    status: "idle",
    pid: 4100,
    exitCode: null,
    createdAt: "2026-12-13T01:00:00.000Z",
    updatedAt: "2026-12-13T01:00:00.000Z",
    ...overrides,
  };
}

function status(sessionId: string, overrides: Partial<RemoteControlStatus> = {}): RemoteControlStatus {
  return { sessionId, state: "on", url: "https://claude.ai/code?environment=env_1", message: null, updatedAt: "", ...overrides };
}

function renderButton(overrides: Partial<Parameters<typeof RemoteControlButton>[0]> = {}) {
  const props: Parameters<typeof RemoteControlButton>[0] = {
    session: null,
    status: null,
    available: true,
    disabledReason: null,
    onStart: vi.fn(),
    onRestart: vi.fn(),
    onReveal: vi.fn(),
    onStop: vi.fn(),
    onOpenUrl: vi.fn(),
    ...overrides,
  };
  render(<RemoteControlButton {...props} />);
  return props;
}

afterEach(cleanup);

describe("pickRemoteControlSession", () => {
  it("prefers the newest running server for the folder and its worktree, else the newest one", () => {
    const old = rc("old", { createdAt: "2026-12-13T00:00:00.000Z" });
    const ended = rc("ended", { createdAt: "2026-12-13T02:00:00.000Z", pid: null, status: "exited" });
    const other = rc("other", { projectId: "project-other" });
    const tree = rc("tree", { worktreeId: "wt-1" });
    const claude = rc("claude", { kind: "claude" });
    const sessions = [old, ended, other, tree, claude];
    expect(pickRemoteControlSession(sessions, "project-atlas", null)?.id).toBe("old");
    expect(pickRemoteControlSession([ended], "project-atlas", null)?.id).toBe("ended");
    expect(pickRemoteControlSession(sessions, "project-atlas", "wt-1")?.id).toBe("tree");
    expect(pickRemoteControlSession([claude], "project-atlas", null)).toBeNull();
  });
});

describe("remoteControlState", () => {
  it("reads a session with no process as off, whatever it last printed", () => {
    expect(remoteControlState(null, null)).toBe("stopped");
    expect(remoteControlState(rc("a", { pid: null, status: "exited" }), status("a"))).toBe("stopped");
    expect(remoteControlState(rc("a", { pid: null, status: "exited" }), status("a", { state: "error" }))).toBe("error");
    expect(remoteControlState(rc("a"), null)).toBe("starting");
    expect(remoteControlState(rc("a"), status("a"))).toBe("on");
  });
});

describe("RemoteControlButton", () => {
  it("starts a server with one press when the folder has none", () => {
    const props = renderButton();
    fireEvent.click(screen.getByRole("button", { name: "원격 제어: 꺼짐" }));
    expect(props.onStart).toHaveBeenCalledOnce();
  });

  it("cannot start when Claude Code is missing or the folder is busy", () => {
    renderButton({ available: false });
    expect((screen.getByRole("button", { name: "원격 제어: 꺼짐" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    renderButton({ disabledReason: "다른 작업이 끝난 뒤에 켤 수 있습니다" });
    expect(screen.getByRole("button", { name: "원격 제어: 꺼짐" }).getAttribute("title")).toBe("다른 작업이 끝난 뒤에 켤 수 있습니다");
  });

  it("offers the pane, the address and stopping for a running server", () => {
    const session = rc("live");
    const props = renderButton({ session, status: status("live") });
    fireEvent.click(screen.getByRole("button", { name: "원격 제어: 켜짐" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "claude.ai/code 열기" }));
    expect(props.onOpenUrl).toHaveBeenCalledWith("https://claude.ai/code?environment=env_1");

    fireEvent.click(screen.getByRole("button", { name: "원격 제어: 켜짐" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "원격 제어 끄기" }));
    expect(props.onStop).toHaveBeenCalledWith(session);

    fireEvent.click(screen.getByRole("button", { name: "원격 제어: 켜짐" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "패인으로 이동 (로그)" }));
    expect(props.onReveal).toHaveBeenCalledWith(session);
  });

  it("sends a waiting question to the pane, with the question shown", () => {
    renderButton({
      session: rc("ask"),
      status: status("ask", { state: "needs-input", url: null, message: "Trust C:\\work\\atlas? [y/N]" }),
    });
    fireEvent.click(screen.getByRole("button", { name: "원격 제어: 입력 필요" }));
    expect(screen.getByText("Trust C:\\work\\atlas? [y/N]")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "패인에서 답하기" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "claude.ai/code 열기" })).toBeNull();
  });

  it("starts an ended server again in its own pane", () => {
    const session = rc("ended", { pid: null, status: "exited" });
    const props = renderButton({ session, status: status("ended", { state: "stopped", url: null }) });
    fireEvent.click(screen.getByRole("button", { name: "원격 제어: 꺼짐" }));
    expect(screen.queryByRole("menuitem", { name: "원격 제어 끄기" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "다시 켜기" }));
    expect(props.onRestart).toHaveBeenCalledWith(session);
    expect(props.onStart).not.toHaveBeenCalled();
  });
});

describe("remote-control switch in a narrow folder header", () => {
  it("keeps the state dot when the header hides the button words", () => {
    const stylesheet = readFileSync(resolve("src/renderer/src/index.css"), "utf8");
    const hidden = [...stylesheet.matchAll(/([^{}]*\.workspace-header \.command-button[^{}]*\bspan\b[^{}]*)\{[^{}]*display:\s*none/g)].map(
      ([, selector]) => selector.trim(),
    );
    expect(hidden.length).toBeGreaterThan(0);
    for (const selector of hidden) expect(selector).toContain(":not(.remote-control-dot)");
  });
});
