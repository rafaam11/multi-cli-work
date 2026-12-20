import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteFlowSnapshot } from "@shared/remote-flow-types";
import { fakeClient } from "../core/test-fakes";
import { MOBILE_FLOW_ANIMATIONS_KEY, MobileFlowView, remotePcView } from "./MobileFlowView";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function snapshot(overrides: Partial<RemoteFlowSnapshot> = {}): RemoteFlowSnapshot {
  return {
    generatedAt: "2026-12-11T01:00:00.000Z",
    appVersion: "1.72.0",
    sessions: [
      { id: "s1", projectId: "p1", kind: "claude", status: "awaiting-approval", createdAt: "2026-12-11T00:00:00.000Z", name: null, title: null, tool: null },
      { id: "s2", projectId: "p1", kind: "codex", status: "working", createdAt: "2026-12-11T00:01:00.000Z", name: "리뷰어", title: null, tool: null },
    ],
    projects: [{ id: "p1", rootPath: "C:/work/multi-cli-work", displayName: "multi-cli-work" }],
    workProjects: [{ id: "wp", name: "바이브코딩" }],
    projectMembership: { p1: { workProjectId: "wp", role: "repo" } },
    agents: [
      { id: "claude", label: "Claude Code" },
      { id: "codex", label: "Codex" },
    ],
    excludedWorkProjects: ["wp"],
    pcs: [],
    hostLinks: {},
    linear: null,
    drive: { state: "ok", lastPublishedAt: "2026-12-11T00:59:00.000Z", lastError: null },
    records: {
      s1: {
        branch: "feat/flow",
        changedCount: 4,
        ahead: 1,
        behind: 0,
        lastPrompt: { text: "흐름 뷰를 폰에 붙여 줘", at: "2026-12-11T00:50:00.000Z" },
        lastReply: { text: "타입체크 통과", at: "2026-12-11T00:55:00.000Z" },
      },
    },
    latestJk: {
      s1: {
        id: "m1",
        author: { kind: "session", sessionId: "s1", name: "Claude" },
        to: [{ sessionId: "s2", name: "Codex" }],
        text: "리뷰 부탁해",
        createdAt: "2026-12-11T00:58:00.000Z",
      },
    },
    ...overrides,
  };
}

function setup() {
  const fake = fakeClient();
  const onClose = vi.fn();
  const onOpenSession = vi.fn();
  const view = render(<MobileFlowView client={fake.client} onClose={onClose} onOpenSession={onOpenSession} />);
  return { ...fake, onClose, onOpenSession, view };
}

describe("MobileFlowView", () => {
  it("subscribes while open, resubscribes after a reconnect and unsubscribes when closed", () => {
    const { sentOf, changeState, view } = setup();
    expect(sentOf("flow-subscribe")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("불러오는 중");
    act(() => changeState("reconnecting"));
    act(() => changeState("open"));
    expect(sentOf("flow-subscribe")).toHaveLength(2);
    view.unmount();
    expect(sentOf("flow-unsubscribe")).toHaveLength(1);
  });

  it("draws the host's flow with the shared graph and shows a session's detail", () => {
    const { deliver, onOpenSession } = setup();
    act(() => deliver({ type: "flow", flow: snapshot() }));
    const dialog = screen.getByRole("dialog", { name: "실시간 흐름" });
    expect(dialog.classList.contains("flow-view")).toBe(true);
    const node = screen.getByRole("button", { name: /^Claude Code, 승인 대기/ });
    expect(node.classList.contains("tone-awaiting-approval")).toBe(true);
    expect(screen.getByRole("button", { name: /^리뷰어,/ }).classList.contains("tone-working")).toBe(true);
    expect(screen.getByRole("button", { name: /^multi-cli-work,.*Drive 발행 제외$/ })).toBeTruthy();

    fireEvent.click(node);
    const detail = screen.getByRole("complementary", { name: "Claude Code 상세" });
    expect(detail.classList.contains("mf-detail-sheet")).toBe(true);
    expect(within(detail).getByText("feat/flow")).toBeTruthy();
    expect(within(detail).getByText("4개 · ↑1 ↓0")).toBeTruthy();
    expect(within(detail).getByText("흐름 뷰를 폰에 붙여 줘")).toBeTruthy();
    expect(within(detail).getByText("타입체크 통과")).toBeTruthy();
    expect(within(detail).getByText("Claude Code → 리뷰어")).toBeTruthy();
    expect(within(detail).getByText("리뷰 부탁해")).toBeTruthy();
    expect(within(detail).getByText("이 프로젝트 세션은 Drive에 발행하지 않습니다")).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "세션 열기" }));
    expect(onOpenSession).toHaveBeenCalledWith("s1");

    fireEvent.click(within(detail).getByRole("button", { name: "상세 닫기" }));
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("lists who is waiting on the user and the host summary", () => {
    const { deliver } = setup();
    act(() => deliver({ type: "flow", flow: snapshot() }));
    fireEvent.click(screen.getByRole("button", { name: /^나,/ }));
    const waiting = screen.getByRole("complementary", { name: /상세$/ });
    expect(within(waiting).getByText("Claude Code")).toBeTruthy();
    expect(within(waiting).queryByText("리뷰어")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^MCW,|^멀티/ }));
    const host = screen.getByRole("complementary", { name: /상세$/ });
    expect(within(host).getByText("v1.72.0")).toBeTruthy();
    expect(within(host).getByText(/^발행 중/)).toBeTruthy();
    expect(within(host).getByText("업무 프로젝트 1개")).toBeTruthy();
  });

  it("plays board signals once per key and pauses them with the toggle", () => {
    const { deliver, view } = setup();
    act(() => deliver({ type: "flow", flow: snapshot() }));
    const signal = { from: "session:s1", to: "session:s2", tone: "message" as const, key: "delivery:d1" };
    act(() => deliver({ type: "flow-signal", signals: [signal] }));
    act(() => deliver({ type: "flow-signal", signals: [signal] }));
    expect(view.container.querySelectorAll(".mf-signal.tone-message")).toHaveLength(1);

    const toggle = screen.getByRole("button", { name: "흐름 애니메이션 끄기" });
    fireEvent.click(toggle);
    expect(localStorage.getItem(MOBILE_FLOW_ANIMATIONS_KEY)).toBe("0");
    expect(view.container.querySelector(".mf-canvas")?.getAttribute("data-animate")).toBe("off");
    expect(view.container.querySelectorAll(".mf-signal")).toHaveLength(0);
    // 멈춘 동안에는 신호를 지난 노드에 테두리만 남긴다.
    expect(view.container.querySelectorAll(".mf-node.signal-hit")).toHaveLength(2);
  });

  it("raises arrive and publish signals by comparing snapshots", () => {
    const { deliver, view } = setup();
    const pc = {
      hostId: "pc-b",
      pcName: "노트북",
      appVersion: "1.71.0",
      online: true,
      writtenAt: new Date().toISOString(),
      sessions: [
        {
          sessionId: "r1",
          kind: "claude",
          provider: null,
          label: "Claude",
          status: "idle" as const,
          lastActivityAt: new Date().toISOString(),
          closedAt: null,
          project: { name: "mcw", path: "multi-cli-work", pathKind: "logical" as const },
          workProject: null,
          git: null,
          lastReplyAt: null,
        },
      ],
    };
    act(() => deliver({ type: "flow", flow: snapshot({ pcs: [pc] }) }));
    expect(view.container.querySelectorAll(".mf-signal")).toHaveLength(0);
    const later = new Date(Date.now() + 1000).toISOString();
    act(() =>
      deliver({
        type: "flow",
        flow: snapshot({
          pcs: [{ ...pc, writtenAt: later }],
          drive: { state: "ok", lastPublishedAt: "2026-12-11T01:00:30.000Z", lastError: null },
        }),
      }),
    );
    expect(view.container.querySelectorAll(".mf-signal.tone-arrive")).toHaveLength(1);
    expect(view.container.querySelectorAll(".mf-signal.tone-publish")).toHaveLength(1);
  });

  it("closes the detail first, then the screen, on Escape", () => {
    const { deliver, onClose } = setup();
    act(() => deliver({ type: "flow", flow: snapshot() }));
    fireEvent.click(screen.getByRole("button", { name: /^Claude Code,/ }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("hides the close button and keeps Escape scoped to detail when embedded", () => {
    const fake = fakeClient();
    const onClose = vi.fn();
    render(<MobileFlowView client={fake.client} embedded onClose={onClose} onOpenSession={vi.fn()} />);
    act(() => fake.deliver({ type: "flow", flow: snapshot() }));
    expect(screen.getByRole("region", { name: "실시간 흐름" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "흐름 닫기" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Claude Code,/ }));
    expect(screen.getByRole("complementary")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("remotePcView", () => {
  it("feeds the desktop cross-PC model without prompt text", () => {
    const now = Date.parse("2026-12-11T01:00:00.000Z");
    const [pc] = remotePcView(
      snapshot({
        hostLinks: { "pc-b": "open" },
        pcs: [
          {
            hostId: "pc-b",
            pcName: "노트북",
            appVersion: "1.71.0",
            online: false,
            writtenAt: "2026-12-10T01:00:00.000Z",
            sessions: [
              {
                sessionId: "r1",
                kind: "claude",
                provider: null,
                label: "Claude",
                status: "idle",
                lastActivityAt: "2026-12-10T01:00:00.000Z",
                closedAt: null,
                project: { name: "mcw", path: "multi-cli-work", pathKind: "logical" },
                workProject: null,
                git: null,
                lastReplyAt: null,
              },
            ],
          },
        ],
      }),
      now,
    );
    expect(pc).toMatchObject({ hostId: "pc-b", status: "on", remoteConnected: true });
    expect(pc!.projects[0]!.summary.lastPrompt).toBeNull();
  });
});
