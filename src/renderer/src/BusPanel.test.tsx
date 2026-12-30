import type { MultiCliWorkApi, TerminalSessionView } from "@shared/api-types";
import type { BusSessionView, BusSnapshot } from "@shared/bus-types";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BusPanel } from "./BusPanel";

afterEach(cleanup);

function view(overrides: Partial<BusSessionView>): BusSessionView {
  return {
    sessionId: "a", label: "빌더", kind: "claude", status: "working", scopeKey: "wp", scopeName: "P_바이브랩", folder: "multi-cli-work",
    doing: "설정 검색 고치기", since: new Date(Date.now() - 12 * 60_000).toISOString(), waitingOn: [], subscriptions: [], overlaps: [],
    ...overrides,
  };
}

function mount(snapshot: BusSnapshot, onFocusSession = vi.fn()) {
  const bus = {
    snapshot: vi.fn(async () => snapshot),
    cancelWait: vi.fn(async () => true),
    unsubscribe: vi.fn(async () => 1),
  };
  window.multiCliWork = { bus } as unknown as MultiCliWorkApi;
  const sessions = [{ id: "a", name: "빌더" }, { id: "b", name: "리뷰어" }] as unknown as TerminalSessionView[];
  render(<BusPanel hidden={false} sessions={sessions} onFocusSession={onFocusSession} />);
  return { bus, onFocusSession };
}

describe("BusPanel", () => {
  it("groups sessions by the scope they see each other in, and shows what each does", async () => {
    mount({
      enabled: true,
      sessions: [
        view({}),
        view({ sessionId: "b", label: "리뷰어", kind: "codex", status: "awaiting-input", doing: "PR 리뷰", since: null }),
        view({ sessionId: "c", label: "혼자", scopeKey: "folder:x", scopeName: null, folder: "nook", doing: null }),
      ],
      notes: [{ topic: "note/build", text: "통과", from: "빌더", at: new Date(Date.now() - 3 * 60_000).toISOString() }],
    });
    const group = await screen.findByRole("region", { name: "P_바이브랩" });
    expect(within(group).getByText("claude · 작업 중 12분")).toBeTruthy();
    expect(within(group).getByText("설정 검색 고치기")).toBeTruthy();
    expect(within(group).getByText("마지막: PR 리뷰")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "nook" })).getByText("혼자")).toBeTruthy();
    const notes = screen.getByRole("region", { name: "노트" });
    expect(within(notes).getByText("note/build")).toBeTruthy();
    expect(within(notes).getByText("빌더 · 3분 전")).toBeTruthy();
  });

  it("shows who waits for whom, shared files and subscriptions, and undoes a wait or a subscription", async () => {
    const { bus, onFocusSession } = mount({
      enabled: true,
      sessions: [
        view({
          waitingOn: [{ sessionId: "b", label: "리뷰어" }],
          overlaps: [{ path: "src/main/runtime.ts", with: "리뷰어" }],
          subscriptions: [{ id: "sub-1", pattern: "note/build", once: true }],
        }),
      ],
      notes: [],
    });
    expect(await screen.findByText("← 리뷰어의 답을 기다림")).toBeTruthy();
    expect(screen.getByText("같은 파일 수정 중: src/main/runtime.ts (리뷰어)")).toBeTruthy();
    expect(screen.getByText("구독 note/build (한 번)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "빌더이(가) 리뷰어을(를) 기다리는 것 취소" }));
    await waitFor(() => expect(bus.cancelWait).toHaveBeenCalledWith("a", "b"));
    fireEvent.click(screen.getByRole("button", { name: "빌더의 note/build 구독 끊기" }));
    await waitFor(() => expect(bus.unsubscribe).toHaveBeenCalledWith("a", "sub-1"));
    fireEvent.click(screen.getByRole("button", { name: "빌더" }));
    expect(onFocusSession).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
  });

  it("says so when the setting is off or no agent is running, and does not poll while hidden", async () => {
    mount({ enabled: false, sessions: [], notes: [] });
    expect(await screen.findByText(/꺼져 있습니다/)).toBeTruthy();
    cleanup();
    mount({ enabled: true, sessions: [], notes: [] });
    expect(await screen.findByText("실행 중인 에이전트 세션이 없습니다.")).toBeTruthy();
    cleanup();

    const snapshot = vi.fn(async () => ({ enabled: true, sessions: [], notes: [] }));
    window.multiCliWork = { bus: { snapshot } } as unknown as MultiCliWorkApi;
    render(<BusPanel hidden sessions={[]} onFocusSession={vi.fn()} />);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(snapshot).not.toHaveBeenCalled();
  });
});
