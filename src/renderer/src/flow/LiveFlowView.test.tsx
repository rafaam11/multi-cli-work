import type { MultiCliWorkApi } from "@shared/api-types";
import type { BoardMessage } from "@shared/board-types";
import { emptyDriveStatus } from "@shared/cross-pc-types";
import { LOCAL_HANDOFF_FORMAT, LOCAL_HANDOFF_VERSION, type LocalSessionRecord } from "@shared/handoff-types";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FLOW_ANIMATIONS_KEY, LiveFlowView } from "./LiveFlowView";
import { agents, boardMessage, docsFolder, linearSummary, mcwRepo, membership, sessionFixture, workProject } from "./flow-test-fixtures";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const record: LocalSessionRecord = {
  sessionId: "s1",
  kind: "claude",
  provider: "claude",
  label: "Claude Code",
  status: "working",
  cwd: mcwRepo.rootPath,
  projectId: mcwRepo.id,
  providerConversationId: null,
  lastPrompt: { text: "흐름 뷰를 만들어 줘", at: "2026-12-06T01:00:00.000Z", turnKey: null, truncated: false },
  lastReply: { text: "타입체크 통과\n빌드 통과", at: "2026-12-06T01:05:00.000Z", event: "Stop", turnKey: null, truncated: false },
  replyMatchesPrompt: true,
  git: { branch: "feat/flow", head: "abc1234", changedFiles: [], changedCount: 4, ahead: 1, behind: 0, remote: "origin" },
  updatedAt: "2026-12-06T01:05:00.000Z",
  closedAt: null,
};

function installApi() {
  const boardListeners = new Set<(message: BoardMessage) => void>();
  const api = {
    handoff: {
      local: vi.fn().mockResolvedValue({
        format: LOCAL_HANDOFF_FORMAT,
        version: LOCAL_HANDOFF_VERSION,
        writtenAt: null,
        sessions: [record],
      }),
      onChanged: vi.fn(() => () => undefined),
      driveStatus: vi.fn().mockResolvedValue({ ...emptyDriveStatus(), state: "ok" }),
      onDriveStatusChanged: vi.fn(() => () => undefined),
      listPcs: vi.fn().mockResolvedValue([]),
      onPcsChanged: vi.fn(() => () => undefined),
    },
    board: {
      list: vi.fn(async (projectId: string) => (projectId === mcwRepo.id ? [boardMessage({ text: "리뷰 부탁해" })] : [])),
      onChange: vi.fn((listener: (message: BoardMessage) => void) => {
        boardListeners.add(listener);
        return () => boardListeners.delete(listener);
      }),
    },
    linear: { flowSummary: vi.fn().mockResolvedValue(linearSummary) },
    projects: {
      gitStatus: vi.fn(async (projectId: string) =>
        projectId === docsFolder.id
          ? { isRepo: false, branch: null, changedFileCount: 0 }
          : { isRepo: true, branch: "main", changedFileCount: 3 },
      ),
      reveal: vi.fn().mockResolvedValue(undefined),
    },
    shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
  };
  window.multiCliWork = api as unknown as MultiCliWorkApi;
  return {
    api,
    pushBoard(message: BoardMessage) {
      act(() => {
        for (const listener of boardListeners) listener(message);
      });
    },
  };
}

const sessions = [
  sessionFixture({ id: "s1", kind: "claude", status: "working" }),
  sessionFixture({ id: "s2", kind: "codex", status: "awaiting-input", createdAt: "2026-12-06T00:10:00.000Z" }),
];

function renderView(overrides: Partial<Parameters<typeof LiveFlowView>[0]> = {}) {
  const onSelectSession = vi.fn();
  const view = render(
    <LiveFlowView
      sessions={sessions}
      projects={[mcwRepo, docsFolder]}
      workProjects={[workProject]}
      projectMembership={membership}
      agents={agents}
      excludedWorkProjects={[]}
      reduceMotion={false}
      appVersion="1.66.0"
      onSelectSession={onSelectSession}
      {...overrides}
    />,
  );
  return { ...view, onSelectSession };
}

const canvas = (container: HTMLElement) => container.querySelector(".flow-canvas") as HTMLElement;

describe("LiveFlowView", () => {
  it("draws you, MCW, the sessions, their folder and Linear", async () => {
    installApi();
    renderView();
    expect(screen.getByRole("button", { name: /^나, 응답 대기 1/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^MCW, 세션 2 · 작업 1/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Claude Code, 작업 중" })).toHaveClass("tone-working");
    expect(screen.getByRole("button", { name: "Codex, 입력 대기" })).toHaveClass("tone-awaiting-input");
    expect(screen.getByRole("button", { name: /^multi-cli-work, Git 레포/ })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Linear, 열린 이슈 12" })).toBeInTheDocument();
  });

  it("opens a session's branch, changes, last prompt, output and jk message", async () => {
    installApi();
    const { onSelectSession } = renderView();
    // Let the handoff record and the board list arrive first.
    await screen.findByRole("button", { name: "Linear, 열린 이슈 12" });
    fireEvent.click(screen.getByRole("button", { name: "Claude Code, 작업 중" }));
    const panel = screen.getByRole("complementary", { name: "Claude Code 상세" });
    expect(await within(panel).findByText("feat/flow")).toBeInTheDocument();
    expect(within(panel).getByText("4개 · ↑1 ↓0")).toBeInTheDocument();
    expect(within(panel).getByText("흐름 뷰를 만들어 줘")).toBeInTheDocument();
    expect(within(panel).getByText(/타입체크 통과/)).toBeInTheDocument();
    expect(await within(panel).findByText("리뷰 부탁해")).toBeInTheDocument();
    expect(within(panel).getByText("Claude Code → Codex")).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: /세션으로 이동/ }));
    expect(onSelectSession).toHaveBeenCalledWith(sessions[0]);
    fireEvent.click(within(panel).getByRole("button", { name: "상세 닫기" }));
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("sends one signal per new jk message and ignores a delivery patch of the same message", async () => {
    const { pushBoard } = installApi();
    const { container } = renderView();
    await screen.findByRole("button", { name: "Linear, 열린 이슈 12" });
    const message = boardMessage({ id: "fresh", text: "끝났어" });
    pushBoard(message);
    expect(container.querySelectorAll(".flow-signal")).toHaveLength(1);
    pushBoard({ ...message, to: [{ ...message.to[0], delivery: "delivered" }] });
    expect(container.querySelectorAll(".flow-signal")).toHaveLength(1);
  });

  it("shows one signal for a jk send that crossed two folders' boards", async () => {
    const { pushBoard } = installApi();
    const { container } = renderView();
    await screen.findByRole("button", { name: "Linear, 열린 이슈 12" });
    const recipient = { sessionId: "s2", name: "codex-2", agent: "codex", deliveryId: "d-9" };
    pushBoard(boardMessage({ id: "copy-a", to: [recipient] }));
    pushBoard(boardMessage({ id: "copy-b", projectId: docsFolder.id, to: [recipient] }));
    expect(container.querySelectorAll(".flow-signal")).toHaveLength(1);
  });

  it("turns animation off from the toolbar, remembers it, and flashes nodes instead of moving dots", async () => {
    const { pushBoard } = installApi();
    const { container } = renderView();
    const toggle = screen.getByRole("button", { name: /애니메이션/ });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(canvas(container)).toHaveAttribute("data-animate", "on");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(canvas(container)).toHaveAttribute("data-animate", "off");
    expect(localStorage.getItem(FLOW_ANIMATIONS_KEY)).toBe("0");
    await screen.findByRole("button", { name: "Linear, 열린 이슈 12" });
    pushBoard(boardMessage({ id: "quiet" }));
    expect(container.querySelector(".flow-signal")).toBeNull();
    expect(screen.getByRole("button", { name: "Claude Code, 작업 중" })).toHaveClass("signal-hit");
  });

  it("stays still when the app asks for reduced motion", () => {
    installApi();
    const { container } = renderView({ reduceMotion: true });
    expect(screen.getByRole("button", { name: /애니메이션/ })).toHaveAttribute("aria-pressed", "true");
    expect(canvas(container)).toHaveAttribute("data-animate", "off");
  });

  it("shows Linear open issues per PRJ and opens the project in the browser", async () => {
    const { api } = installApi();
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "Linear, 열린 이슈 12" }));
    const panel = screen.getByRole("complementary", { name: "Linear 상세" });
    expect(within(panel).getByText("PRJ-0017")).toBeInTheDocument();
    expect(within(panel).getByText("12")).toBeInTheDocument();
    expect(within(panel).getByText("RAF-1")).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: /Linear에서 열기/ }));
    expect(api.shell.openExternal).toHaveBeenCalledWith("https://linear.app/ws/project/brain");
    expect(api.linear.flowSummary).toHaveBeenCalledWith([mcwRepo.id]);
  });

  it("reads a folder's git status when its node opens", async () => {
    const { api } = installApi();
    renderView();
    fireEvent.click(screen.getByRole("button", { name: /^multi-cli-work, Git 레포/ }));
    const panel = screen.getByRole("complementary", { name: "multi-cli-work 상세" });
    expect(await within(panel).findByText("main")).toBeInTheDocument();
    expect(within(panel).getByText("3개")).toBeInTheDocument();
    expect(api.projects.gitStatus).toHaveBeenCalledWith(mcwRepo.id);
  });

  it("says a session's folder is not a git repo instead of counting zero changes", async () => {
    installApi();
    renderView({ sessions: [sessionFixture({ id: "d1", projectId: docsFolder.id, kind: "codex" })] });
    fireEvent.click(screen.getByRole("button", { name: "Codex, 대기" }));
    const panel = screen.getByRole("complementary", { name: "Codex 상세" });
    expect(await within(panel).findByText("Git 저장소 아님")).toBeInTheDocument();
    expect(within(panel).queryByText("0개")).not.toBeInTheDocument();
  });

  it("marks sessions of a work project kept off Drive", () => {
    installApi();
    renderView({ excludedWorkProjects: [workProject.id] });
    expect(screen.getByRole("button", { name: "Claude Code, 작업 중, Drive 발행 제외" })).toBeInTheDocument();
  });

  it("still draws without any preload API", () => {
    window.multiCliWork = {} as unknown as MultiCliWorkApi;
    renderView({ sessions: [] });
    expect(screen.getByText("세션을 시작하면 여기에 흐름이 그려집니다")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Linear, 연결 안 됨" })).toBeInTheDocument();
  });
});
