import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { node, readyMap } from "./map-fixture";
import { SystemMapView } from "./SystemMapView";

const open = vi.fn(async (_id: string) => undefined);
beforeEach(() => {
  Object.defineProperty(window, "multiCliWork", { configurable: true, value: { systemMap: { open } } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const snapshot = readyMap([
  node("helper", {
    kind: "agent",
    title: "도우미",
    owner: "외부 서비스",
    updated: "2026-12-08",
    reads: ["shelf"],
    writes: ["shelf"],
    sections: [{ heading: "목표", body: "- <b>정리</b>한다" }, { heading: "열린 질문", body: "- 언제까지 둘지" }],
  }),
  node("shelf", { kind: "storage", title: "선반" }),
  node("old", { kind: "agent", title: "옛 봇", phase: "stopped", status: "중지" }),
]);
const show = (props: Partial<Parameters<typeof SystemMapView>[0]> = {}) =>
  render(<SystemMapView snapshot={snapshot} sessions={[]} assistantMailbox={false} toolbar={null} onReload={vi.fn()} {...props} />);

describe("SystemMapView", () => {
  it("shows a service's goal, where it reaches, and leads on to the other end", () => {
    show();
    const map = screen.getByRole("region", { name: "시스템 지도" });
    const helper = within(map).getByRole("button", { name: "도우미, 에이전트" });
    fireEvent.click(helper);
    expect(helper).toHaveAttribute("aria-pressed", "true");
    const detail = screen.getByRole("complementary", { name: "도우미" });
    expect(detail).toHaveTextContent("에이전트, 외부 서비스");
    expect(detail).toHaveTextContent("- <b>정리</b>한다");
    expect(detail).toHaveTextContent("언제까지 둘지");

    const link = within(detail).getByRole("button", { name: "선반, 읽기와 쓰기" });
    link.focus();
    fireEvent.click(link);
    expect(document.activeElement).toContainElement(screen.getByRole("complementary", { name: "선반" }));
    const shelf = screen.getByRole("complementary", { name: "선반" });
    expect(within(within(shelf).getByRole("region", { name: "이것에 닿는 것" })).getByRole("button", { name: "도우미, 읽기와 쓰기" })).toBeInTheDocument();
    fireEvent.keyDown(shelf, { key: "Escape" });
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("marks the lines of the node I point at", () => {
    const { container } = show();
    expect(container.querySelectorAll(".system-lanes .system-edge.on")).toHaveLength(0);
    fireEvent.mouseEnter(screen.getByRole("button", { name: "선반, 저장소" }));
    expect(container.querySelectorAll(".system-lanes .system-edge.on.write")).toHaveLength(1);
    fireEvent.mouseLeave(screen.getByRole("button", { name: "선반, 저장소" }));
    expect(container.querySelectorAll(".system-lanes .system-edge.on")).toHaveLength(0);
  });

  it("opens the note, and says why when it cannot", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "도우미, 에이전트" }));
    const button = screen.getByRole("button", { name: "노트 열기" });
    await act(async () => fireEvent.click(button));
    expect(open).toHaveBeenCalledWith("helper");
    open.mockRejectedValueOnce(new Error("연결된 앱이 없습니다"));
    await act(async () => fireEvent.click(button));
    expect(screen.getByRole("alert")).toHaveTextContent("연결된 앱이 없습니다");
  });

  it("keeps what stopped in its own row", () => {
    show();
    const stopped = screen.getByRole("region", { name: "멈춘 것" });
    expect(within(stopped).getByRole("button", { name: "옛 봇, 에이전트, 중지" })).toBeInTheDocument();
  });

  it("says when a node has no note of its own", () => {
    show({ assistantMailbox: true });
    fireEvent.click(screen.getByRole("button", { name: "Claude Duet, 에이전트, 노트 없음" }));
    expect(screen.getByRole("complementary", { name: "Claude Duet" })).toHaveTextContent("시스템 지도에 아직 노트가 없습니다");
    expect(screen.queryByRole("button", { name: "노트 열기" })).not.toBeInTheDocument();
  });

  it("reads the notes again when asked", () => {
    const onReload = vi.fn();
    show({ onReload });
    fireEvent.click(screen.getByRole("button", { name: "다시 읽기" }));
    expect(onReload).toHaveBeenCalled();
  });
});
