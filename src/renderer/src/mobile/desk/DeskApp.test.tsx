import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteSessionSummary } from "@shared/remote-types";
import { fitHarness, resetFakes, searchHarness, terminals } from "../core/test-fakes";
import DeskApp from "./DeskApp";

vi.mock("@xterm/xterm", () => import("../core/test-fakes").then((m) => m.xtermModule));
vi.mock("@xterm/addon-fit", () => import("../core/test-fakes").then((m) => m.fitModule));
vi.mock("@xterm/addon-search", () => import("../core/test-fakes").then((m) => m.searchModule));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("../color-scheme", () => ({ setHostTheme: vi.fn(), startColorScheme: vi.fn() }));

class FakeSocket {
  static last: FakeSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  sent: Array<{ type: string; [key: string]: unknown }> = [];
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { type: string });
  }
  close(): void {}
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

/** 목록 순서는 폴더별 묶음이라 [s1, s3, s2]다 — 호스트 순서(s1, s2, s3)와 다르다. */
const SESSIONS: RemoteSessionSummary[] = [
  { id: "s1", projectId: "p", projectName: "A", kind: "claude", label: "리팩터", status: "working", updatedAt: "", cwd: "C:\\dev\\a" },
  { id: "s2", projectId: "q", projectName: "B", kind: "codex", label: "테스트", status: "idle", updatedAt: "", cwd: "C:\\dev\\b" },
  { id: "s3", projectId: "p", projectName: "A", kind: "claude", label: "문서", status: "working", updatedAt: "", cwd: "C:\\dev\\a" },
];

const backToHosts = vi.fn();
const socket = () => FakeSocket.last!;
const receive = (message: unknown) => act(() => socket().receive(message));
const sentOf = (type: string) => socket().sent.filter((message) => message.type === type);
const attachedIds = () => sentOf("attach").map((message) => message.sessionId);
const openHash = () => window.location.hash;

function setHash(hash: string) {
  window.history.replaceState(null, "", `${window.location.pathname}${hash}`);
}

function connect(sessions = SESSIONS) {
  act(() => {
    socket().onopen?.();
    socket().receive({ type: "welcome", hostId: "h", hostName: "회사PC", deviceId: "d", protocolVersion: 1, shellLatest: null });
    socket().receive({ type: "sessions", sessions });
  });
}

function start(hash = "", sessions = SESSIONS) {
  setHash(hash);
  const view = render(<DeskApp />);
  connect(sessions);
  return view;
}

const list = () => screen.getByRole("list", { name: "세션 목록" });
const row = (name: string) =>
  [...list().querySelectorAll<HTMLElement>(".sl-row")].find((element) => element.querySelector(".sl-name")?.textContent === name)!;
/** 터미널이 받기 전에 창(capture)에서 잡히는지 보려고 문서 안쪽에서 누른다. 기본 동작이 막혔으면 false. */
const press = (init: { key: string; code: string; shiftKey?: boolean }) =>
  fireEvent.keyDown(document.body, { ctrlKey: true, ...init });
const paneMenu = () => {
  fireEvent.click(screen.getByRole("button", { name: "세션 메뉴" }));
  return screen.getByRole("menu", { name: "세션 메뉴" });
};
const attached = (sessionId: string, sizeOwner = "desktop") =>
  receive({ type: "attached", sessionId, replay: "", sequence: 1, cols: 160, rows: 50, sizeOwner });

beforeEach(() => {
  window.localStorage.clear();
  resetFakes();
  FakeSocket.last = null;
  backToHosts.mockClear();
  vi.stubGlobal("WebSocket", FakeSocket);
  (window as unknown as { McwShell: unknown }).McwShell = {
    bridgeVersion: () => 1,
    pairingJson: () => JSON.stringify({ token: "t", deviceId: "d", hostName: "회사PC" }),
    unpaired: vi.fn(),
    backToHosts,
    platform: () => "desktop",
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as { McwShell?: unknown }).McwShell;
  setHash("");
});

describe("DeskApp", () => {
  it("is a header, a list and one terminal with no input box or key row", () => {
    const { container } = start("#session=s1");
    expect(container.querySelector(".d-app")).not.toBeNull();
    expect(screen.getByRole("banner")).toHaveTextContent("회사PC");
    expect(list()).toBeInTheDocument();
    expect(container.querySelectorAll(".d-terminal")).toHaveLength(1);
    expect(screen.getAllByRole("region", { name: /터미널$/ })).toHaveLength(1);
    expect(terminals).toHaveLength(1);
    expect(screen.queryByLabelText("입력")).toBeNull();
    expect(screen.queryByRole("group", { name: "빠른 키" })).toBeNull();

    // 머리줄 ⋯에는 떠나는 항목 하나뿐이다.
    fireEvent.click(screen.getByRole("button", { name: "호스트 메뉴" }));
    const items = within(screen.getByRole("menu", { name: "호스트 메뉴" })).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["호스트 목록"]);
    fireEvent.click(items[0]!);
    expect(backToHosts).toHaveBeenCalledTimes(1);
  });

  it("opens the session from #session= and replaces the hash when switching, without history entries", () => {
    setHash("#session=s1");
    const before = window.history.length;
    render(<DeskApp />);
    connect();
    expect(attachedIds()).toEqual(["s1"]);
    expect(row("리팩터")).toHaveAttribute("aria-current", "true");

    fireEvent.click(row("테스트"));
    expect(openHash()).toBe("#session=s2");
    expect(window.history.length).toBe(before);
    expect(attachedIds()).toEqual(["s1", "s2"]);
    expect(terminals.filter((terminal) => !terminal.disposed)).toHaveLength(1);

    // 셸이 알림 링크로 해시만 바꾼다(같은 세션이어도 번호가 달라 hashchange가 난다).
    act(() => {
      setHash("#session=s3&n=2");
      window.dispatchEvent(new Event("hashchange"));
    });
    expect(attachedIds()).toEqual(["s1", "s2", "s3"]);
    expect(window.history.length).toBe(before);
  });

  it("shows the list when #session= names a missing session and sends no attach", () => {
    const { container } = start("#session=gone");
    expect(list()).toBeInTheDocument();
    expect(row("리팩터")).toBeTruthy();
    expect(attachedIds()).toEqual([]);
    expect(terminals).toHaveLength(0);
    expect(container.querySelector(".d-terminal")).toBeNull();
  });

  it("switches with Ctrl+Tab and Ctrl+2 in list order", () => {
    start("#session=s1");
    expect(press({ key: "Tab", code: "Tab" })).toBe(false);
    expect(openHash()).toBe("#session=s3");
    press({ key: "Tab", code: "Tab", shiftKey: true });
    expect(openHash()).toBe("#session=s1");
    // 처음에서 이전이면 끝으로 돈다.
    press({ key: "Tab", code: "Tab", shiftKey: true });
    expect(openHash()).toBe("#session=s2");
    expect(press({ key: "2", code: "Digit2" })).toBe(false);
    expect(openHash()).toBe("#session=s3");
    press({ key: "9", code: "Digit9" });
    expect(openHash()).toBe("#session=s3");
    expect(attachedIds()).toEqual(["s1", "s3", "s1", "s2", "s3"]);
    // Ctrl+B는 readline·Claude Code 키다 — 가로채지 않는다.
    expect(press({ key: "b", code: "KeyB" })).toBe(true);
  });

  it("goes to the first or the last session with Ctrl+Tab from a hidden session", () => {
    const sessions = [...SESSIONS, { ...SESSIONS[0]!, id: "s4", label: "숨긴 것", hidden: true }];
    start("#session=s4", sessions);
    expect(attachedIds()).toEqual(["s4"]);
    press({ key: "Tab", code: "Tab" });
    expect(openHash()).toBe("#session=s1");
    act(() => {
      setHash("#session=s4");
      window.dispatchEvent(new Event("hashchange"));
    });
    press({ key: "Tab", code: "Tab", shiftKey: true });
    expect(openHash()).toBe("#session=s2");
  });

  it("jumps to the next waiting session from 대기 N", () => {
    start("#session=s1", [
      SESSIONS[0]!,
      { ...SESSIONS[1]!, status: "awaiting-approval" },
      { ...SESSIONS[2]!, status: "awaiting-input" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "대기 2" }));
    expect(openHash()).toBe("#session=s3");
    fireEvent.click(screen.getByRole("button", { name: "대기 1" }));
    expect(openHash()).toBe("#session=s2");
    expect(attachedIds()).toEqual(["s1", "s3", "s2"]);
  });

  it("tells when the host holds the size and takes it back on click", () => {
    start("#session=s1");
    attached("s1");
    expect(sentOf("resize")).toHaveLength(1);
    receive({ type: "size", sessionId: "s1", cols: 160, rows: 50, sizeOwner: "desktop" });
    const notice = screen.getByRole("button", { name: "호스트가 크기 사용 중 — 누르면 가져옴" });
    fireEvent.click(notice);
    expect(sentOf("resize")).toHaveLength(2);
    expect(sentOf("resize").at(-1)).toEqual({ type: "resize", sessionId: "s1", cols: 100, rows: 30 });
    expect(screen.queryByRole("button", { name: /크기 사용 중/ })).toBeNull();

    // 다른 기기가 가져가면 그렇게 알린다.
    receive({ type: "size", sessionId: "s1", cols: 60, rows: 20, sizeOwner: "phone-1" });
    fireEvent.click(screen.getByRole("button", { name: "다른 기기가 크기 사용 중 — 누르면 가져옴" }));
    expect(sentOf("resize")).toHaveLength(3);
  });

  it("keeps the host size from the pane menu and shows it without a claim button", () => {
    const first = start("#session=s1");
    attached("s1");
    fireEvent.click(within(paneMenu()).getByRole("menuitemcheckbox", { name: "호스트 크기 유지" }));
    expect(sentOf("releaseSize")).toEqual([{ type: "releaseSize", sessionId: "s1" }]);
    expect(window.localStorage.getItem("mcw.remote.desk.pinned.v1")).toBe("1");
    const header = document.querySelector(".d-pane-head") as HTMLElement;
    expect(within(header).getByText("호스트 크기 유지")).toBeInTheDocument();
    receive({ type: "size", sessionId: "s1", cols: 160, rows: 50, sizeOwner: "desktop" });
    expect(screen.queryByRole("button", { name: /크기 사용 중/ })).toBeNull();
    expect(within(paneMenu()).getByRole("menuitemcheckbox", { name: "호스트 크기 유지" })).toHaveAttribute("aria-checked", "true");

    // 기기에 기억한다 — 다시 열어도 크기를 보내지 않는다.
    first.unmount();
    start("#session=s1");
    attached("s1", "desktop");
    expect(sentOf("resize")).toEqual([]);
  });

  it("stops, restarts, renames and removes from the pane menu, asking twice before removing", () => {
    const confirm = vi.spyOn(window, "confirm");
    start("#session=s1");
    fireEvent.click(within(paneMenu()).getByRole("menuitem", { name: "중지" }));
    expect(sentOf("stop")).toEqual([{ type: "stop", sessionId: "s1" }]);
    expect(screen.queryByRole("menu")).toBeNull();

    receive({ type: "exit", sessionId: "s1", exitCode: 0 });
    fireEvent.click(within(paneMenu()).getByRole("menuitem", { name: "재시작" }));
    expect(sentOf("resume")).toEqual([{ type: "resume", sessionId: "s1" }]);

    fireEvent.click(within(paneMenu()).getByRole("menuitem", { name: "이름 바꾸기" }));
    const input = screen.getByLabelText("세션 이름");
    fireEvent.change(input, { target: { value: "  새 이름 " } });
    fireEvent.submit(input.closest("form")!);
    expect(sentOf("rename")).toEqual([{ type: "rename", sessionId: "s1", name: "새 이름" }]);
    expect(screen.queryByLabelText("세션 이름")).toBeNull();

    // 칸 머리줄의 이름을 두 번 눌러도 바꾼다. 그대로 두면 보내지 않는다.
    fireEvent.doubleClick(document.querySelector(".d-pane-name")!);
    fireEvent.submit(screen.getByLabelText("세션 이름").closest("form")!);
    expect(sentOf("rename")).toHaveLength(1);

    const menu = paneMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "삭제" }));
    expect(sentOf("remove")).toEqual([]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "정말 삭제" }));
    expect(sentOf("remove")).toEqual([{ type: "remove", sessionId: "s1" }]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("starts a new session in the chosen worktree and opens it when the host says started", () => {
    fitHarness.proposal = { cols: 120, rows: 40 };
    start("#session=s1");
    fireEvent.click(screen.getByRole("button", { name: "새 세션" }));
    expect(sentOf("catalog")).toHaveLength(1);
    const dialog = screen.getByRole("dialog", { name: "새 세션" });
    receive({
      type: "catalog",
      projects: [{ id: "p", name: "A", worktrees: [{ id: "w1", branch: "feat/x" }] }],
      agents: [
        { id: "claude", label: "Claude" },
        { id: "codex", label: "Codex" },
      ],
    });
    fireEvent.change(within(dialog).getByLabelText("작업 위치"), { target: { value: "w1" } });
    fireEvent.change(within(dialog).getByLabelText("에이전트"), { target: { value: "codex" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "시작" }));
    expect(sentOf("create")).toEqual([{ type: "create", projectId: "p", kind: "codex", worktreeId: "w1", cols: 120, rows: 40 }]);
    expect(screen.queryByRole("dialog")).toBeNull();

    const created: RemoteSessionSummary = { ...SESSIONS[0]!, id: "s9", label: "새 Codex 세션", kind: "codex" };
    receive({ type: "created", session: created });
    receive({ type: "started", sessionId: "s9" });
    expect(openHash()).toBe("#session=s9");
    expect(attachedIds().at(-1)).toBe("s9");
  });

  it("goes to another session when the open one is removed, without a refusal", () => {
    const { container } = start("#session=s3");
    receive({ type: "removed", sessionId: "s3" });
    // 목록 순서 [s1, s3, s2]에서 s3 다음은 s2다.
    expect(openHash()).toBe("#session=s2");
    expect(attachedIds()).toEqual(["s3", "s2"]);
    expect(screen.queryByRole("alert")).toBeNull();

    // 끝이면 앞 세션으로, 남은 것이 없으면 목록의 빈 상태로.
    receive({ type: "removed", sessionId: "s2" });
    expect(openHash()).toBe("#session=s1");
    receive({ type: "removed", sessionId: "s1" });
    expect(openHash()).toBe("");
    expect(container.querySelector(".d-terminal")).toBeNull();
    expect(list()).toHaveTextContent("열려 있는 세션이 없습니다");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("acknowledges a session only after its own terminal has drawn", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setHash("#session=s1");
    render(<DeskApp />);
    act(() => {
      socket().onopen?.();
      socket().receive({ type: "welcome", hostId: "h", hostName: "회사PC", deviceId: "d", protocolVersion: 1, shellLatest: null,
        capabilities: ["session-seen-v1"] });
      socket().receive({ type: "sessions", sessions: SESSIONS.map((session) => ({ ...session, attention: { generation: 1, seenThrough: 0 } })) });
    });
    expect(sentOf("seen")).toEqual([]);
    attached("s1");
    await waitFor(() => expect(sentOf("seen")).toEqual([{ type: "seen", sessionId: "s1", generation: 1 }]));

    // 바꾼 세션은 그 터미널이 replay를 그리기 전까지 본 것이 아니다.
    fireEvent.click(row("테스트"));
    expect(sentOf("seen")).toHaveLength(1);
    attached("s2");
    await waitFor(() => expect(sentOf("seen").at(-1)).toEqual({ type: "seen", sessionId: "s2", generation: 1 }));
  });

  it("shows a refusal as an alert that can be dismissed", () => {
    start("#session=s1");
    receive({ type: "error", code: "failed", message: "이미 끝난 세션입니다" });
    expect(screen.getByRole("alert")).toHaveTextContent("이미 끝난 세션입니다");
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "닫기" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("collapses the list with the header button and remembers it", () => {
    const first = start("#session=s1");
    fireEvent.click(screen.getByRole("button", { name: "목록 접기" }));
    expect(screen.queryByRole("list", { name: "세션 목록" })).toBeNull();
    expect(window.localStorage.getItem("mcw.remote.desk.listCollapsed.v1")).toBe("1");
    // 터미널은 다시 만들지 않는다.
    expect(terminals).toHaveLength(1);

    first.unmount();
    start("#session=s1");
    expect(screen.queryByRole("list", { name: "세션 목록" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "목록 펼치기" }));
    expect(list()).toBeInTheDocument();
    expect(window.localStorage.getItem("mcw.remote.desk.listCollapsed.v1")).toBe("0");
  });

  it("changes the font with Ctrl+= and remembers it", () => {
    const first = start("#session=s1");
    const terminal = terminals.at(-1)!;
    expect(terminal.options.fontSize).toBe(13);
    expect(terminal.options.lineHeight).toBe(1.25);
    expect(press({ key: "=", code: "Equal" })).toBe(false);
    expect(terminal.options.fontSize).toBe(14);
    expect(window.localStorage.getItem("mcw.remote.desk.fontSize.v1")).toBe("14");
    press({ key: "-", code: "Minus" });
    press({ key: "-", code: "Minus" });
    expect(terminal.options.fontSize).toBe(12);
    expect(terminals).toHaveLength(1);
    // Ctrl+Shift+−는 Ctrl+_(^_, 셸의 되돌리기)다 — 터미널로 보낸다.
    expect(press({ key: "_", code: "Minus", shiftKey: true })).toBe(true);
    expect(terminal.options.fontSize).toBe(12);

    first.unmount();
    start("#session=s1");
    expect(terminals.at(-1)!.options.fontSize).toBe(12);
    press({ key: "0", code: "Digit0" });
    expect(terminals.at(-1)!.options.fontSize).toBe(13);
  });

  it("opens the search bar with Ctrl+F and finds in the terminal", () => {
    start("#session=s1");
    expect(press({ key: "f", code: "KeyF" })).toBe(false);
    const input = screen.getByRole("searchbox", { name: "찾기" });
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(searchHarness.calls).toEqual(["next:abc", "prev:abc"]);
    fireEvent.click(screen.getByRole("button", { name: "다음 찾기" }));
    expect(searchHarness.calls.at(-1)).toBe("next:abc");
    // 찾기 줄은 터미널 위에 뜬다 — 터미널을 다시 만들지 않는다.
    expect(terminals).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("searchbox", { name: "찾기" })).toBeNull();
    expect(searchHarness.calls.at(-1)).toBe("clear");
  });
});
