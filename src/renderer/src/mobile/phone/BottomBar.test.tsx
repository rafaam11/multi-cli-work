import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteSessionSummary } from "@shared/remote-types";
import { phoneQuickKeys } from "../terminal-input";
import { BottomBar, type BottomBarProps } from "./BottomBar";

const SESSION: RemoteSessionSummary = {
  id: "s1",
  projectId: "p",
  projectName: "multi-cli-work",
  kind: "claude",
  label: "claude-2",
  status: "working",
  updatedAt: "",
  worktreeBranch: "ui-fix",
};

function props(overrides: Partial<BottomBarProps> = {}): BottomBarProps {
  return {
    session: SESSION,
    approval: false,
    showDrawerButton: true,
    waiting: 2,
    composerOpen: false,
    onDrawer: vi.fn(),
    onJumpWaiting: vi.fn(),
    onToggleComposer: vi.fn(),
    onMenu: vi.fn(),
    onKey: vi.fn(),
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("BottomBar", () => {
  it("shows the session and 대기 N, ⌨ and ⋯ normally", () => {
    const given = props();
    const { container, rerender } = render(<BottomBar {...given} />);
    const bar = container.querySelector<HTMLElement>(".p-bar")!;
    expect(bar).not.toHaveClass("p-bar-approval");
    expect(within(bar).getByText("claude-2")).toHaveAttribute("title", "claude-2");
    // 폴더·브랜치는 흐리게 말줄임 — 전체는 title로 본다.
    expect(within(bar).getByText("multi-cli-work · ui-fix")).toHaveClass("p-bar-place");
    expect(within(bar).getByRole("img", { name: "작업 중" })).toHaveClass("m-dot", "m-dot-working");
    expect(screen.queryByRole("group", { name: "승인 키" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "목록 열기" }));
    expect(given.onDrawer).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "대기 2" }));
    expect(given.onJumpWaiting).toHaveBeenCalledTimes(1);
    // ⌨의 이름 "입력"은 title에서 온다 — aria-label이면 입력 패널의 입력창과 getByLabel("입력")이 겹친다.
    const keyboard = screen.getByRole("button", { name: "입력" });
    expect(keyboard).not.toHaveAttribute("aria-label");
    expect(keyboard).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(keyboard);
    expect(given.onToggleComposer).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "세션 메뉴" }));
    expect(given.onMenu).toHaveBeenCalledTimes(1);

    // 기다리는 세션이 없으면 "대기"는 없고, 입력 패널이 열려 있으면 ⌨가 눌린 상태다.
    rerender(<BottomBar {...given} waiting={0} composerOpen />);
    expect(screen.queryByRole("button", { name: /^대기/ })).toBeNull();
    expect(screen.getByRole("button", { name: "입력" })).toHaveAttribute("aria-pressed", "true");
  });

  it("turns into 1 2 3 Esc ⏎ while awaiting approval, at the same height", () => {
    const given = props({ session: { ...SESSION, status: "awaiting-approval" } });
    const { container, rerender } = render(<BottomBar {...given} />);
    const bar = container.querySelector<HTMLElement>(".p-bar")!;
    rerender(<BottomBar {...given} approval />);

    // 같은 막대 요소가 모양만 바꾼다(높이는 .p-bar 하나가 정한다).
    expect(container.querySelector(".p-bar")).toBe(bar);
    expect(container.querySelectorAll(".p-bar")).toHaveLength(1);
    expect(bar).toHaveClass("p-bar", "p-bar-approval");
    const keys = within(screen.getByRole("group", { name: "승인 키" })).getAllByRole("button");
    const hot = phoneQuickKeys(true).filter((key) => key.hot);
    expect(keys.map((key) => key.getAttribute("aria-label"))).toEqual([...hot.map((key) => key.ariaLabel), "Enter"]);
    expect(keys.map((key) => key.textContent)).toEqual([...hot.map((key) => key.label), "⏎"]);
    for (const key of keys) fireEvent.click(key);
    expect(vi.mocked(given.onKey).mock.calls.map(([data]) => data)).toEqual([...hot.map((key) => key.data), "\r"]);

    // 이름·대기·⌨ 자리를 키가 쓴다. ☰와 ⋯는 그대로다.
    expect(within(bar).queryByText("claude-2")).toBeNull();
    expect(screen.queryByRole("button", { name: "대기 2" })).toBeNull();
    expect(screen.queryByRole("button", { name: "입력" })).toBeNull();
    expect(screen.getByRole("button", { name: "목록 열기" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "세션 메뉴" })).toBeInTheDocument();

    rerender(<BottomBar {...given} approval={false} />);
    expect(container.querySelector(".p-bar")).toBe(bar);
    expect(bar).not.toHaveClass("p-bar-approval");
  });

  it("hides ☰ beside a rail", () => {
    const given = props({ showDrawerButton: false });
    const { rerender } = render(<BottomBar {...given} />);
    expect(screen.queryByRole("button", { name: "목록 열기" })).toBeNull();
    expect(screen.getByRole("button", { name: "세션 메뉴" })).toBeInTheDocument();
    rerender(<BottomBar {...given} approval />);
    expect(screen.queryByRole("button", { name: "목록 열기" })).toBeNull();
  });

  it("shows the session's mark beside its name, not over the approval keys", () => {
    const given = props({ session: { ...SESSION, followUp: "done" } });
    const { container, rerender } = render(<BottomBar {...given} />);
    expect(container.querySelector(".p-bar [title='끝낸 세션']")).not.toBeNull();
    rerender(<BottomBar {...given} approval />);
    expect(container.querySelector("[title='끝낸 세션']")).toBeNull();
  });
});
