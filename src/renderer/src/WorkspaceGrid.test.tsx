import type { TerminalSessionView } from "@shared/api-types";
import { DEFAULT_SETTINGS } from "@shared/settings-types";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutById } from "./grid-layouts";
import type { PaneContext } from "./pane-context";
import { paneContentId, type PaneContent } from "./pane-items";
import { SESSION_DRAG_TYPE } from "./session-drag";
import { WorkspaceGrid } from "./WorkspaceGrid";

vi.mock("./TerminalPane", () => ({
  TerminalPane: ({ session }: { session: TerminalSessionView }) => (
    <div data-testid={`terminal-${session.id}`} />
  ),
}));

function makeSession(id: string, overrides: Partial<TerminalSessionView> = {}): TerminalSessionView {
  return {
    id,
    projectId: "project-atlas",
    tool: null,
    title: null,
    name: id,
    kind: "powershell",
    cwd: "C:\\work\\atlas",
    providerConversationId: null,
    interruptedByShutdown: false,
    status: "idle",
    pid: 4100,
    exitCode: null,
    createdAt: "2026-07-11T01:00:00.000Z",
    updatedAt: "2026-07-11T01:00:00.000Z",
    ...overrides,
  };
}

function sessionSlot(session: TerminalSessionView): PaneContent {
  return { kind: "session", session };
}

function sessionsOf(slots: (PaneContent | null)[]): TerminalSessionView[] {
  return slots.flatMap((slot) => (slot?.kind === "session" ? [slot.session] : []));
}

function paneContext(overrides: Partial<PaneContext> = {}): PaneContext {
  return {
    folder: "atlas",
    branch: null,
    workProject: null,
    accentClass: null,
    title: "atlas",
    tool: false,
    ...overrides,
  };
}

/** Every pane on screen knows where it lives, the way App's map always answers for an open pane. */
function contextsFor(slots: (PaneContent | null)[]): Map<string, PaneContext> {
  const map = new Map<string, PaneContext>();
  for (const slot of slots) {
    if (slot) map.set(paneContentId(slot), paneContext());
  }
  return map;
}

function renderGrid(overrides: Partial<Parameters<typeof WorkspaceGrid>[0]> = {}) {
  const slots = overrides.slots ?? [sessionSlot(makeSession("session-1"))];
  const sessions = sessionsOf(slots);
  const props: Parameters<typeof WorkspaceGrid>[0] = {
    layout: layoutById("cols:1")!,
    slots,
    allSessions: sessions,
    paneContexts: contextsFor(slots),
    agents: [],
    terminalSettings: DEFAULT_SETTINGS.terminal,
    focusedPaneId: sessions[0]?.id ?? null,
    renamingSessionId: null,
    refreshRequests: {},
    pendingAction: false,
    clearAction: null,
    isProjectMissing: () => false,
    onAttached: vi.fn(),
    onRefreshComplete: vi.fn(),
    onError: vi.fn(),
    onRegisterCommands: vi.fn(),
    onTerminalFocused: vi.fn(),
    onFocusPane: vi.fn(),
    onResumeSession: vi.fn(),
    onStopSession: vi.fn(),
    onClearSlot: vi.fn(),
    onSplitColumn: vi.fn(),
    onMergeColumn: vi.fn(),
    onRemoveSession: vi.fn(),
    onRequestNewSession: vi.fn(),
    onDropPane: vi.fn(),
    onSnapPane: vi.fn(),
    onSessionContextMenu: vi.fn(),
    onStartRename: vi.fn(),
    onRenameSession: vi.fn(),
    onToggleFollowUp: vi.fn(),
    onCancelRename: vi.fn(),
    ...overrides,
  };
  return { ...render(<WorkspaceGrid {...props} />), props };
}

const basePullTarget = vi.fn();
const pullBase = vi.fn();
const graphAvailable = vi.fn();
const openGraph = vi.fn();

beforeEach(() => {
  basePullTarget.mockReset().mockResolvedValue(null);
  pullBase.mockReset().mockResolvedValue({ status: "up-to-date", target: null });
  graphAvailable.mockReset().mockResolvedValue(false);
  openGraph.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window, "multiCliWork", {
    configurable: true,
    value: { git: { basePullTarget, pullBase }, gitGraph: { available: graphAvailable, open: openGraph } },
  });
});

afterEach(cleanup);

describe("WorkspaceGrid", () => {
  it("offers the base pull for the folder or worktree each session runs in, and not for tools or missing folders", async () => {
    basePullTarget.mockResolvedValue({ branch: "main", base: "main", remote: "origin" });
    const slots = [
      sessionSlot(makeSession("in-folder")),
      sessionSlot(makeSession("in-worktree", { worktreeId: "worktree-1" })),
      sessionSlot(makeSession("tool", { projectId: null, tool: "claude-update" })),
      sessionSlot(makeSession("gone", { projectId: "project-gone" })),
    ];
    await act(async () => {
      renderGrid({ layout: layoutById("cols:1-1-1-1")!, slots, isProjectMissing: (projectId) => projectId === "project-gone" });
    });
    const pullButton = (id: string) =>
      within(screen.getByTestId(`terminal-${id}`).closest("section")!).queryByRole("button", { name: "최신 dev·main 받기" });

    await act(async () => fireEvent.click(pullButton("in-folder")!));
    await act(async () => fireEvent.click(pullButton("in-worktree")!));
    expect(pullBase.mock.calls).toEqual([
      [{ kind: "project", id: "project-atlas" }],
      [{ kind: "worktree", id: "worktree-1" }],
    ]);
    expect(pullButton("tool")).toBeNull();
    expect(pullButton("gone")).toBeNull();
  });

  it("opens the Git Graph window of the repository each session works in, and offers none outside one", async () => {
    graphAvailable.mockResolvedValue(true);
    const slots = [
      sessionSlot(makeSession("in-folder")),
      sessionSlot(makeSession("in-worktree", { worktreeId: "worktree-1" })),
      sessionSlot(makeSession("tool", { projectId: null, tool: "claude-update" })),
      sessionSlot(makeSession("gone", { projectId: "project-gone" })),
    ];
    await act(async () => {
      renderGrid({ layout: layoutById("cols:1-1-1-1")!, slots, isProjectMissing: (projectId) => projectId === "project-gone" });
    });
    const graphButton = (id: string) =>
      within(screen.getByTestId(`terminal-${id}`).closest("section")!).queryByRole("button", { name: "Git Graph 열기" });

    await act(async () => fireEvent.click(graphButton("in-folder")!));
    await act(async () => fireEvent.click(graphButton("in-worktree")!));
    expect(openGraph.mock.calls).toEqual([
      [{ kind: "project", id: "project-atlas" }],
      [{ kind: "worktree", id: "worktree-1" }],
    ]);
    expect(graphButton("tool")).toBeNull();
    expect(graphButton("gone")).toBeNull();
  });

  it("updates activity and progress independently without replacing the terminal or focus", () => {
    const session = makeSession("session-1", { status: "working" });
    const { container, props, rerender } = renderGrid({
      slots: [sessionSlot(session)],
      sessionIndicators: { [session.id]: { progress: { state: "normal", value: 40 }, chips: [] } },
    });
    const terminal = screen.getByTestId("terminal-session-1");
    expect(container.querySelector(".pane-activity")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("작업 중").closest(".pane-status-badge")).toHaveClass("pane-working-badge");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");

    for (const status of ["awaiting-input", "awaiting-approval", "error", "exited", "idle", "starting", "working"] as const) {
      const next = { ...session, status };
      rerender(<WorkspaceGrid {...props} slots={[sessionSlot(next)]} allSessions={[next]} />);
      expect(container.querySelector(".grid-pane")).toHaveClass(`status-${status}`, "pane-focused");
      expect(container.querySelector(".pane-activity") !== null).toBe(status === "working");
      expect(container.querySelector(".pane-working-badge") !== null).toBe(status === "working");
      expect(container.querySelector(".pane-status-badge") !== null).toBe(
        ["working", "awaiting-input", "awaiting-approval", "error"].includes(status),
      );
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
      expect(screen.getByTestId("terminal-session-1")).toBe(terminal);
    }
  });

  it("draws the layout it is given and puts each pane in its own area", () => {
    const layout = layoutById("cols:1-1-2")!;
    const sessions = [makeSession("session-1"), makeSession("session-2"), makeSession("session-3")];
    const { container } = renderGrid({ layout, slots: [...sessions.map(sessionSlot), null] });

    const grid = container.querySelector(".workspace-grid") as HTMLElement;
    expect(grid.style.gridTemplateAreas).toBe(layout.areas);
    expect(grid.style.gridTemplateColumns).toBe(layout.columns);
    expect(grid.getAttribute("data-slots")).toBe("4");
    expect([...container.querySelectorAll(".grid-pane")].map((pane) => (pane as HTMLElement).style.gridArea)).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
    for (const session of sessions) expect(screen.getByTestId(`terminal-${session.id}`)).toBeTruthy();
  });

  it("says when a remote device is sizing a session and takes the size back on request", () => {
    const onReclaimSize = vi.fn();
    renderGrid({ remoteSizeOwners: { "session-1": "내 폰" }, onReclaimSize });
    expect(screen.getByText("내 폰에서 크기 사용 중")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "크기 되찾기" }));
    expect(onReclaimSize).toHaveBeenCalledWith("session-1");
  });

  it("shows the control band only on the session a phone controls, in place of the size notice", () => {
    const onClaimControl = vi.fn();
    renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [sessionSlot(makeSession("session-1")), sessionSlot(makeSession("session-2"))],
      sessionControl: { "session-1": { kind: "remote", deviceId: "phone", name: "폰" }, "session-2": { kind: "local" } },
      onClaimControl,
      remoteSizeOwners: { "session-1": "폰" },
    });
    expect(screen.getAllByText("원격(폰)이 제어 중")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "크기 되찾기" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "가져오기" }));
    expect(onClaimControl).toHaveBeenCalledWith("session-1");
  });

  it("shows no remote size notice while the desktop owns the size", () => {
    renderGrid();
    expect(screen.queryByRole("button", { name: "크기 되찾기" })).not.toBeInTheDocument();
  });

  it("leaves an open slot as a labelled drop target instead of collapsing the layout", () => {
    const { container } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [null, sessionSlot(makeSession("session-2"))],
    });
    const empty = screen.getByLabelText("빈 슬롯 1 — 세션을 시작하거나 끌어다 놓기");
    expect((empty as HTMLElement).style.gridArea).toBe("s1");
    expect(container.querySelectorAll(".grid-pane")).toHaveLength(1);
  });

  /**
   * The empty slot offers both ways to fill itself. The anchor comes from the button's own box so a
   * keyboard press opens the list in the same place a click does.
   */
  it("asks for a new session in the slot the button belongs to, without giving up the drop hint", () => {
    const { props } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [sessionSlot(makeSession("session-1")), null],
    });
    const empty = screen.getByLabelText("빈 슬롯 2 — 세션을 시작하거나 끌어다 놓기");
    expect(empty.querySelector(".grid-slot-hint")!.textContent).toBe("세션 탭을 끌어다 놓기");

    const button = screen.getByRole("button", { name: "새 세션" });
    button.getBoundingClientRect = () =>
      ({ left: 120, top: 300, width: 90, height: 26, right: 210, bottom: 326, x: 120, y: 300, toJSON: () => ({}) }) as DOMRect;
    fireEvent.click(button);
    expect(props.onRequestNewSession).toHaveBeenCalledWith(1, { x: 120, y: 330 });
  });

  it("reports the slot a dropped pane landed on, ignoring drags that carry no pane", () => {
    const { props } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [sessionSlot(makeSession("session-1")), null],
    });
    const empty = screen.getByLabelText("빈 슬롯 2 — 세션을 시작하거나 끌어다 놓기");

    fireEvent.drop(empty, { dataTransfer: { types: ["text/plain"], getData: () => "project-atlas" } });
    expect(props.onDropPane).not.toHaveBeenCalled();

    fireEvent.drop(empty, {
      dataTransfer: { types: [SESSION_DRAG_TYPE], getData: () => "session-7" },
    });
    expect(props.onDropPane).toHaveBeenCalledWith(1, "session-7");
  });

  it("outlines the slot under the cursor while a pane drag is in flight", () => {
    const { container } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [sessionSlot(makeSession("session-1")), null],
    });
    const empty = screen.getByLabelText("빈 슬롯 2 — 세션을 시작하거나 끌어다 놓기");

    fireEvent.dragOver(empty, { dataTransfer: { types: [SESSION_DRAG_TYPE] } });
    expect(empty.classList.contains("drop-target")).toBe(true);
    // The panes themselves stay put — only the outline moves during the drag.
    expect(container.querySelectorAll(".grid-pane")).toHaveLength(1);

    fireEvent.dragLeave(empty, { dataTransfer: { types: [SESSION_DRAG_TYPE] } });
    expect(empty.classList.contains("drop-target")).toBe(false);
  });

  /**
   * jsdom lays nothing out, so the grid is told how big it is — the zone maths itself is covered in
   * snap-zones.test.ts; what matters here is that the grid reads the cursor against its own box.
   */
  function gridSized(container: HTMLElement, width = 1000, height = 600): HTMLElement {
    const grid = container.querySelector(".workspace-grid") as HTMLElement;
    grid.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    return grid;
  }

  /**
   * jsdom has no DragEvent, so fireEvent falls back to a plain Event and drops clientX/clientY with
   * it — and a snap is nothing but a cursor position. A MouseEvent under the drag's name carries
   * both, and the drag payload is attached the way the platform hands it over.
   */
  function dragAt(element: HTMLElement, type: "dragover" | "drop", x: number, y: number, paneId = "session-7") {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: [SESSION_DRAG_TYPE], dropEffect: "none", getData: () => paneId },
    });
    fireEvent(element, event);
  }

  it("previews the region an edge drop would fill, and snaps the pane into it", () => {
    const { container, props } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [sessionSlot(makeSession("session-1")), null],
    });
    const grid = gridSized(container);
    const empty = screen.getByLabelText("빈 슬롯 2 — 세션을 시작하거나 끌어다 놓기");

    dragAt(empty, "dragover", 4, 4);
    const preview = grid.querySelector(".snap-preview") as HTMLElement;
    expect(preview.getAttribute("data-zone")).toBe("top-left");
    expect(preview.style.width).toBe("50%");
    // The edge owns the cursor, so the slot under it stops offering itself.
    expect(empty.classList.contains("drop-target")).toBe(false);
    // And still nothing has moved: the drop is the one rearrangement.
    expect(container.querySelectorAll(".grid-pane")).toHaveLength(1);

    dragAt(empty, "drop", 4, 4);
    expect(props.onDropPane).not.toHaveBeenCalled();
    expect(props.onSnapPane).toHaveBeenCalledWith(
      expect.objectContaining({ id: "top-left", layoutId: "cols:2-2", slotIndex: 0 }),
      "session-7",
    );
  });

  it("leaves the middle of the grid to the ordinary slot-for-slot drop", () => {
    const { container, props } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [sessionSlot(makeSession("session-1")), null],
    });
    gridSized(container);
    const empty = screen.getByLabelText("빈 슬롯 2 — 세션을 시작하거나 끌어다 놓기");

    dragAt(empty, "dragover", 500, 300);
    expect(container.querySelector(".snap-preview")).toBeNull();
    expect(empty.classList.contains("drop-target")).toBe(true);

    dragAt(empty, "drop", 500, 300);
    expect(props.onSnapPane).not.toHaveBeenCalled();
    expect(props.onDropPane).toHaveBeenCalledWith(1, "session-7");
  });

  it("clears the snap preview when the drag leaves the grid", () => {
    const { container } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [sessionSlot(makeSession("session-1")), null],
    });
    const grid = gridSized(container);

    dragAt(grid, "dragover", 500, 4);
    expect(container.querySelector(".snap-preview")?.getAttribute("data-zone")).toBe("top");

    fireEvent.dragLeave(grid, { dataTransfer: { types: [SESSION_DRAG_TYPE] }, relatedTarget: document.body });
    expect(container.querySelector(".snap-preview")).toBeNull();
  });

  /** ✕ and 🗑 sit next to each other, so the test pins which one keeps the session alive. */
  it("tells emptying a slot apart from deleting the session behind it", () => {
    const target = makeSession("session-1");
    const { props } = renderGrid({ slots: [sessionSlot(target)] });

    fireEvent.click(screen.getByRole("button", { name: "슬롯 비우기" }));
    expect(props.onClearSlot).toHaveBeenCalledWith(0);
    expect(props.onRemoveSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "세션 제거" }));
    expect(props.onRemoveSession).toHaveBeenCalledWith(target);
  });

  it("hands the pane header over as a drag source so panes can trade slots", () => {
    renderGrid({ slots: [sessionSlot(makeSession("session-1"))] });
    const setData = vi.fn();
    fireEvent.dragStart(screen.getByTitle("session-1").closest("header")!, {
      dataTransfer: { setData, types: [] },
    });
    expect(setData).toHaveBeenCalledWith(SESSION_DRAG_TYPE, "session-1");
  });

  it("marks only the focused pane and moves focus when another pane is pressed", () => {
    const sessions = [makeSession("session-1"), makeSession("session-2")];
    const { container, props } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: sessions.map(sessionSlot),
      focusedPaneId: "session-1",
    });
    const panes = container.querySelectorAll(".grid-pane");
    expect(panes[0]?.classList.contains("pane-focused")).toBe(true);
    expect(panes[1]?.classList.contains("pane-focused")).toBe(false);

    fireEvent.mouseDown(panes[1]!);
    expect(props.onFocusPane).toHaveBeenCalledWith("session-2");

    // Pressing the already focused pane must not re-fire a selection round-trip.
    fireEvent.mouseDown(panes[0]!);
    expect(props.onFocusPane).toHaveBeenCalledTimes(1);
  });

  it("gives a document the same slot, header and close button a terminal gets", () => {
    const { props } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [
        sessionSlot(makeSession("session-1")),
        {
          kind: "document",
          document: {
            id: "file:project:atlas:README.md",
            kind: "file",
            label: "README.md",
            detail: "atlas",
            dirty: true,
            owner: { kind: "project", id: "project-atlas" },
          },
          content: <div data-testid="document-body" />,
        },
      ],
    });

    expect(screen.getByTestId("document-body")).toBeTruthy();
    expect(screen.getByLabelText("README.md")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "슬롯 비우기" })[1]!);
    expect(props.onClearSlot).toHaveBeenCalledWith(1);
  });

  it("empties the slot by index, renames inline, and offers resume for a finished session", () => {
    const sessions = [makeSession("session-1", { status: "exited" }), makeSession("session-2")];
    const { props, rerender } = renderGrid({ layout: layoutById("cols:1-1")!, slots: sessions.map(sessionSlot) });

    fireEvent.click(screen.getAllByRole("button", { name: "슬롯 비우기" })[0]!);
    expect(props.onClearSlot).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByRole("button", { name: "세션 재개" }));
    expect(props.onResumeSession).toHaveBeenCalledWith(sessions[0]);

    fireEvent.doubleClick(screen.getByTitle("session-2"));
    expect(props.onStartRename).toHaveBeenCalledWith("session-2");

    rerender(<WorkspaceGrid {...props} renamingSessionId="session-2" />);
    const input = screen.getByLabelText("세션 이름");
    fireEvent.change(input, { target: { value: "새 이름" } });
    fireEvent.submit(input.closest("form")!);
    expect(props.onRenameSession).toHaveBeenCalledWith("session-2", "새 이름");
  });

  it("splits the column a pane's own button names, and only that column", () => {
    const sessions = [makeSession("session-1"), makeSession("session-2"), makeSession("session-3")];
    const { props } = renderGrid({
      layout: layoutById("cols:1-1-1")!,
      slots: sessions.map(sessionSlot),
    });

    const buttons = screen.getAllByRole("button", { name: "열 세로분할" });
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons[1]!);
    expect(props.onSplitColumn).toHaveBeenCalledWith(1);
    expect(props.onMergeColumn).not.toHaveBeenCalled();
  });

  it("offers the merge instead once a column holds two rows, from either of its panes", () => {
    const sessions = [makeSession("session-1"), makeSession("session-2"), makeSession("session-3")];
    const { props } = renderGrid({
      layout: layoutById("cols:1-2-1")!,
      slots: [...sessions.map(sessionSlot), null],
    });

    // Only the middle column's pair is stacked, so only those two say 해제.
    expect(screen.getAllByRole("button", { name: "열 세로분할" })).toHaveLength(1);
    const merges = screen.getAllByRole("button", { name: "열 분할 해제" });
    expect(merges).toHaveLength(2);

    fireEvent.click(merges[1]!);
    expect(props.onMergeColumn).toHaveBeenCalledWith(2);
    expect(props.onSplitColumn).not.toHaveBeenCalled();
  });

  /** A column with nothing in it is not one anybody wants to split further. */
  it("leaves an empty slot without a split button", () => {
    renderGrid({ layout: layoutById("cols:1-1")!, slots: [sessionSlot(makeSession("session-1")), null] });
    expect(screen.getAllByRole("button", { name: "열 세로분할" })).toHaveLength(1);
  });

  it("gives a document pane the same button — splitting a column is not a terminal's privilege", () => {
    const { props } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [
        sessionSlot(makeSession("session-1")),
        {
          kind: "document",
          document: {
            id: "file:project:atlas:README.md",
            kind: "file",
            label: "README.md",
            detail: "atlas",
            dirty: false,
            owner: { kind: "project", id: "project-atlas" },
          },
          content: <div />,
        },
      ],
    });

    fireEvent.click(screen.getAllByRole("button", { name: "열 세로분할" })[1]!);
    expect(props.onSplitColumn).toHaveBeenCalledWith(1);
  });

  /**
   * Twelve is the cap, and with two rows per column it is reached exactly when every column is
   * already split — so a full page offers merges rather than a row of dead buttons. The disabled
   * state the button can render is the guard for a taller column, not for this arrangement.
   */
  it("offers no split at all on a full twelve-pane page", () => {
    const sessions = Array.from({ length: 12 }, (_, index) => makeSession(`session-${index}`));
    renderGrid({ layout: layoutById("cols:2-2-2-2-2-2")!, slots: sessions.map(sessionSlot) });

    expect(screen.queryAllByRole("button", { name: "열 세로분할" })).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "열 분할 해제" })).toHaveLength(12);
  });

  it("blocks resume while the session's folder is missing", () => {
    renderGrid({
      slots: [sessionSlot(makeSession("session-1", { status: "error" }))],
      isProjectMissing: (projectId) => projectId === "project-atlas",
    });
    expect((screen.getByRole("button", { name: "세션 재개" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens a session header with the folder, branch and work project the pane belongs to", () => {
    const { container } = renderGrid({
      paneContexts: new Map([
        [
          "session-1",
          paneContext({
            branch: "feature/fix",
            workProject: "지반 모니터링",
            accentClass: "category-government",
            title: "atlas · feature/fix · 지반 모니터링",
          }),
        ],
      ]),
    });

    const context = container.querySelector(".pane-context") as HTMLElement;
    expect(context.textContent).toBe("atlasfeature/fix지반 모니터링");
    expect(context.title).toBe("atlas · feature/fix · 지반 모니터링");
    // The colour rides on the header itself, so the stripe covers both of its rows.
    expect(container.querySelector(".pane-header")!.classList.contains("category-government")).toBe(true);
  });

  it("names the folder alone when the pane is not on a worktree or in a work project", () => {
    const { container } = renderGrid();

    expect((container.querySelector(".pane-context") as HTMLElement).textContent).toBe("atlas");
    expect(container.querySelector(".pane-context-branch")).toBeNull();
    expect(container.querySelector(".pane-context-project")).toBeNull();
    expect(container.querySelector(".pane-header")!.className).toBe("pane-header");
  });

  it("leaves the line out entirely for a pane whose folder can no longer be resolved", () => {
    const { container } = renderGrid({ paneContexts: new Map() });
    expect(container.querySelector(".pane-context")).toBeNull();
  });

  it("gives a document the same folder line, in place of the label it used to repeat", () => {
    const { container } = renderGrid({
      layout: layoutById("cols:1-1")!,
      slots: [
        sessionSlot(makeSession("session-1")),
        {
          kind: "document",
          document: {
            id: "file:project:atlas:README.md",
            kind: "file",
            label: "README.md",
            detail: "atlas",
            dirty: false,
            owner: { kind: "project", id: "project-atlas" },
          },
          content: <div />,
        },
      ],
      paneContexts: new Map([
        ["file:project:atlas:README.md", paneContext({ workProject: "지반 모니터링", accentClass: "category-government" })],
      ]),
    });

    const header = screen.getByLabelText("README.md").querySelector(".pane-header") as HTMLElement;
    expect(header.querySelector(".pane-context")!.textContent).toBe("atlas지반 모니터링");
    expect(header.classList.contains("category-government")).toBe(true);
    expect(container.querySelector(".pane-detail")).toBeNull();
  });
});

describe("WorkspaceGrid zoom", () => {
  it("fills the grid with the zoomed pane and parks the others without unmounting them", () => {
    const slots = [sessionSlot(makeSession("session-1")), sessionSlot(makeSession("session-2")), null];
    const { container } = renderGrid({
      layout: layoutById("cols:1-2")!,
      slots,
      zoomedPaneId: paneContentId(slots[1]!),
    });
    const grid = container.querySelector(".workspace-grid") as HTMLElement;
    expect(grid.dataset.zoomed).toBe("true");
    expect(grid.style.gridTemplateAreas).toBe('"z"');

    const zoomed = container.querySelector('[data-slot="1"]') as HTMLElement;
    expect(zoomed.style.gridArea).toBe("z");
    expect(zoomed.className).not.toContain("grid-pane-parked");
    expect(container.querySelector('[data-slot="0"]')!.className).toContain("grid-pane-parked");
    expect(container.querySelector('[data-slot="2"]')!.className).toContain("grid-pane-parked");
    // Parked, not torn down: both terminals keep their xterm and their PTY attach.
    expect(screen.getByTestId("terminal-session-1")).toBeTruthy();
    expect(screen.getByTestId("terminal-session-2")).toBeTruthy();
  });

  it("draws the normal layout when the zoomed pane is not on this page", () => {
    const slots = [sessionSlot(makeSession("session-1"))];
    const { container } = renderGrid({ slots, zoomedPaneId: "elsewhere" });
    const grid = container.querySelector(".workspace-grid") as HTMLElement;
    expect(grid.dataset.zoomed).toBeUndefined();
    expect(container.querySelector(".grid-pane-parked")).toBeNull();
  });

  it("toggles zoom from the pane header button", () => {
    const slots = [sessionSlot(makeSession("session-1"))];
    const onToggleZoom = vi.fn();
    renderGrid({ slots, onToggleZoom });
    fireEvent.click(screen.getByRole("button", { name: "패인 확대" }));
    expect(onToggleZoom).toHaveBeenCalledWith(paneContentId(slots[0]!));
  });
});
