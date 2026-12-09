import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteSessionSummary } from "@shared/remote-types";
import { SessionList, listOrder } from "./SessionList";

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

const NOW = Date.parse("2026-12-06T12:00:00Z");
const s = (id: string, overrides: Partial<RemoteSessionSummary> = {}): RemoteSessionSummary => ({
  id,
  projectId: "p",
  projectName: "multi-cli-work",
  kind: "claude",
  label: id,
  status: "working",
  updatedAt: new Date(NOW - 5 * 60_000).toISOString(),
  cwd: "C:\\dev\\multi-cli-work",
  ...overrides,
});

function renderList(sessions: RemoteSessionSummary[], props: Partial<Parameters<typeof SessionList>[0]> = {}) {
  return render(
    <SessionList
      variant="phone"
      hostId="h"
      sessions={sessions}
      activeId={null}
      waitingOnly={false}
      now={NOW}
      onSelect={vi.fn()}
      {...props}
    />,
  );
}
const list = () => screen.getByRole("list", { name: "세션 목록" });
const rows = () => list().querySelectorAll(".sl-row");

describe("SessionList", () => {
  it("groups by folder in the host's order and keeps waiting sessions in place", () => {
    renderList([s("a"), s("b", { status: "awaiting-approval" })]);
    const found = [...rows()];
    expect(found.map((row) => row.querySelector(".sl-name")?.textContent)).toEqual(["a", "b"]);
    expect(found[1]).toHaveClass("sl-waiting");
    expect(found[0]).not.toHaveClass("sl-waiting");
  });

  it("lifts 🔒 rows within their folder and Ctrl+Tab follows", () => {
    const sessions = [s("a"), s("b", { status: "awaiting-approval" }), s("c", { followUp: "continue" })];
    renderList(sessions);
    const found = [...rows()];
    expect(found.map((row) => row.querySelector(".sl-name")?.textContent)).toEqual(["c", "a", "b"]);
    expect(found[2]).toHaveClass("sl-waiting");
    expect(listOrder(sessions)).toEqual(["c", "a", "b"]);
  });

  it("shows 🔒 and ✓ on rows, including the 숨김 shelf", () => {
    renderList([s("a", { followUp: "continue" }), s("d", { hidden: true, followUp: "done" })]);
    expect(rows()[0].querySelector('[title="이어서 할 세션"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /숨김 1/ }));
    expect(rows()[1].querySelector('[title="끝낸 세션"]')).not.toBeNull();
  });

  it("shows the name, branch, short status and last activity on one row", () => {
    renderList([s("claude-2", { worktreeBranch: "feat/x", status: "awaiting-approval" })]);
    const row = rows()[0] as HTMLElement;
    for (const text of ["claude-2", "feat/x", "승인", "5분"]) expect(row).toHaveTextContent(text);
  });

  it("filters to waiting sessions", () => {
    renderList([s("a"), s("b", { status: "awaiting-input" })], { waitingOnly: true });
    expect([...rows()].map((row) => row.querySelector(".sl-name")?.textContent)).toEqual(["b"]);
  });

  it("collapses a folder and remembers it per host", () => {
    const first = renderList([s("a")]);
    fireEvent.click(screen.getByRole("button", { name: /multi-cli-work/ }));
    expect(rows()).toHaveLength(0);
    expect(Object.values(JSON.parse(window.localStorage.getItem("mcw.drawer.h") ?? "{}"))).toEqual([true]);
    first.unmount();
    renderList([s("a")]);
    expect(rows()).toHaveLength(0);
  });

  it("reads the collapsed folders again once the real host id arrives with welcome", () => {
    // 목록은 welcome 전에 페이지 출처를 호스트 id로 받아 그려진다. 지난번에 접은 것은 진짜 호스트 id 키에 있다.
    window.localStorage.setItem("mcw.drawer.h", JSON.stringify({ [JSON.stringify("p")]: true }));
    const props = { variant: "desk" as const, sessions: [s("a")], activeId: null, waitingOnly: false, now: NOW, onSelect: vi.fn() };
    const { rerender } = render(<SessionList {...props} hostId="http://100.64.0.9:47821" />);
    expect(rows()).toHaveLength(1);
    rerender(<SessionList {...props} hostId="h" />);
    expect(rows()).toHaveLength(0);
    expect(screen.getByRole("button", { name: /multi-cli-work/ })).toHaveAttribute("aria-expanded", "false");

    // 펼치면 진짜 호스트 id 키에 적는다. 출처 키에는 아무것도 남기지 않는다.
    fireEvent.click(screen.getByRole("button", { name: /multi-cli-work/ }));
    expect(rows()).toHaveLength(1);
    expect(JSON.parse(window.localStorage.getItem("mcw.drawer.h")!)).toEqual({ [JSON.stringify("p")]: false });
    expect(window.localStorage.getItem("mcw.drawer.http://100.64.0.9:47821")).toBeNull();
  });

  it("keeps hidden sessions in a closed shelf at the bottom", () => {
    renderList([s("a"), s("z", { hidden: true })]);
    const toggle = screen.getByRole("button", { name: "숨김 1" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(rows()).toHaveLength(1);
    const items = [...list().querySelectorAll(":scope > li")];
    expect(items[items.length - 1]).toContainElement(toggle);
    fireEvent.click(toggle);
    expect(rows()).toHaveLength(2);
  });

  it("marks the active row and labels the list for assistive tech", () => {
    renderList([s("a"), s("b")], { activeId: "b" });
    const buttons = within(list()).getAllByRole("button").filter((button) => button.classList.contains("sl-row"));
    expect(buttons[1]).toHaveAttribute("aria-current", "true");
    expect(buttons[0]).not.toHaveAttribute("aria-current");
  });

  it("calls onSelect with the session id", () => {
    const onSelect = vi.fn();
    renderList([s("a")], { onSelect });
    fireEvent.click(rows()[0]);
    expect(onSelect).toHaveBeenCalledWith("a");
  });

  it("keeps long names to one line with the full name as a tooltip", () => {
    const name = "n".repeat(200);
    renderList([s("a", { label: name })]);
    const el = list().querySelector(".sl-name") as HTMLElement;
    expect(el).toHaveAttribute("title", name);
    expect(el).toHaveClass("sl-name");
  });

  it("lists 50 sessions inside its own scroller", () => {
    const { container } = renderList(Array.from({ length: 50 }, (_, i) => s(`s${i}`)));
    const scroller = container.querySelector(".sl-scroll") as HTMLElement;
    expect(scroller.querySelectorAll(".sl-row")).toHaveLength(50);
  });

  it("offers a shelf move only when asked", () => {
    const onMoveShelf = vi.fn();
    renderList([s("a")], { onMoveShelf });
    fireEvent.click(screen.getByRole("button", { name: /작업공간에서 숨기기/ }));
    expect(onMoveShelf).toHaveBeenCalledWith("a", "hidden");
  });
});

describe("listOrder", () => {
  it("orders Ctrl+Tab like the list, without hidden sessions", () => {
    const order = listOrder([
      s("a"),
      s("x", { projectId: "q", projectName: "other", cwd: "C:\\dev\\other" }),
      s("b"),
      s("z", { hidden: true }),
    ]);
    expect(order).toEqual(["a", "b", "x"]);
  });

  it("skips sessions inside collapsed folders, so shortcuts reach only visible rows", () => {
    const other = { projectId: "q", projectName: "other", cwd: "C:\\dev\\other" };
    const sessions = [
      s("a"),
      s("x", other),
      s("w", { cwd: "C:\\dev\\multi-cli-work-wt" }),
      s("y", { ...other, cwd: "C:\\dev\\other-wt" }),
    ];
    expect(listOrder(sessions)).toEqual(["a", "w", "x", "y"]);
    // 폴더(프로젝트)를 접으면 그 안의 모든 경로가, 경로를 접으면 그 경로만 빠진다.
    const project = JSON.stringify("p");
    const otherPath = JSON.stringify([JSON.stringify("q"), "c:/dev/other-wt"]);
    expect(listOrder(sessions, { [project]: true })).toEqual(["x", "y"]);
    expect(listOrder(sessions, { [otherPath]: true })).toEqual(["a", "w", "x"]);
    expect(listOrder(sessions, { [project]: false })).toEqual(["a", "w", "x", "y"]);
  });

  it("does not hide the rows of a folder's only path, which has no head to open it again", () => {
    // 경로가 둘일 때 접어 둔 뒤 다른 경로의 세션이 모두 닫혔다.
    const pathKey = JSON.stringify([JSON.stringify("p"), "c:/dev/multi-cli-work"]);
    window.localStorage.setItem("mcw.drawer.h", JSON.stringify({ [pathKey]: true }));
    renderList([s("a")]);
    expect(rows()).toHaveLength(1);
    expect(listOrder([s("a")], { [pathKey]: true })).toEqual(["a"]);
  });
});
