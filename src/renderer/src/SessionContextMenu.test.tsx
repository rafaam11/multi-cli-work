import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionContextMenu, type SessionContextMenuProps } from "./SessionContextMenu";

afterEach(cleanup);

function renderMenu(overrides: Partial<SessionContextMenuProps> = {}) {
  const props: SessionContextMenuProps = {
    sessionLabel: "Claude",
    x: 10,
    y: 20,
    canResetName: true,
    hidden: false,
    followUp: undefined,
    onSetFollowUp: vi.fn(),
    onToggleHidden: vi.fn(),
    onRefresh: vi.fn(),
    onRename: vi.fn(),
    onResetName: vi.fn(),
    onReveal: vi.fn(),
    onCopyPath: vi.fn(),
    onExportLog: vi.fn(),
    onHandoff: vi.fn(),
    onFork: vi.fn(),
    onRemove: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  render(<SessionContextMenu {...props} />);
  return props;
}

// `.context-menu button` is a grid whose first column is the 17px icon slot. A row without an icon
// drops its label into that slot, which breaks a Korean label into one character per line.
it("gives every item an icon so its label lands in the label column", () => {
  renderMenu();

  const items = screen.getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual(
    expect.arrayContaining(["다른 세션에 인계…", "대화 분기…", "파일 탐색기에서 열기"]),
  );
  for (const item of items) expect(item.firstElementChild?.tagName.toLowerCase()).toBe("svg");
});

it("offers the three marks and disables the one already set", () => {
  const continued = renderMenu({ followUp: "continue" });
  expect(screen.getByRole("menuitem", { name: "이어서 할 세션으로 표시" })).toBeDisabled();
  fireEvent.click(screen.getByRole("menuitem", { name: "끝냄으로 표시" }));
  expect(continued.onSetFollowUp).toHaveBeenCalledWith("done");
  expect(continued.onClose).toHaveBeenCalledTimes(1);
  cleanup();

  const unmarked = renderMenu();
  expect(screen.getByRole("menuitem", { name: "표시 지우기" })).toBeDisabled();
  fireEvent.click(screen.getByRole("menuitem", { name: "이어서 할 세션으로 표시" }));
  expect(unmarked.onSetFollowUp).toHaveBeenCalledWith("continue");
  cleanup();

  const done = renderMenu({ followUp: "done" });
  expect(screen.getByRole("menuitem", { name: "끝냄으로 표시" })).toBeDisabled();
  fireEvent.click(screen.getByRole("menuitem", { name: "표시 지우기" }));
  expect(done.onSetFollowUp).toHaveBeenCalledWith(null);
});

it("opens the session's folder and closes the menu", () => {
  const props = renderMenu();

  fireEvent.click(screen.getByRole("menuitem", { name: "파일 탐색기에서 열기" }));

  expect(props.onReveal).toHaveBeenCalledTimes(1);
  expect(props.onClose).toHaveBeenCalledTimes(1);
});
