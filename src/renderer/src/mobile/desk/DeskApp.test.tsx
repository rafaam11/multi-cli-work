import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteSessionSummary } from "@shared/remote-types";
import { answerReconnect, fitHarness, resetFakes, searchHarness, terminals, xtermHarness } from "../core/test-fakes";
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

const WELCOME = { type: "welcome", hostId: "h", hostName: "회사PC", deviceId: "d", protocolVersion: 1, shellLatest: null };

function connect(sessions = SESSIONS) {
  act(() => {
    socket().onopen?.();
    socket().receive(WELCOME);
    socket().receive({ type: "sessions", sessions });
  });
}

/** 소켓이 끊기고 RemoteClient가 다시 붙는다(1초 뒤). 호스트는 진짜 hub처럼 답한다(answerReconnect). */
async function reconnect(host: RemoteSessionSummary[]) {
  const old = socket();
  act(() => old.onclose?.({ code: 1006 }));
  await waitFor(() => expect(FakeSocket.last).not.toBe(old), { timeout: 3000 });
  act(() => {
    socket().onopen?.();
    answerReconnect(socket(), WELCOME, host);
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
/** 목록의 폴더 머리줄(이름 + 개수). */
const folder = (name: string) =>
  [...list().querySelectorAll<HTMLElement>(".sl-head")].find((element) => element.querySelector(".sl-head-name")?.textContent === name)!;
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
  it("offers the flow in the host menu only for a host with flow-v1", () => {
    start();
    fireEvent.click(screen.getByRole("button", { name: "호스트 메뉴" }));
    expect(screen.queryByRole("menuitem", { name: "흐름 보기" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "호스트 메뉴" }));
    receive({ ...WELCOME, capabilities: ["flow-v1"] });
    fireEvent.click(screen.getByRole("button", { name: "호스트 메뉴" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "흐름 보기" }));
    expect(screen.getByRole("dialog", { name: "실시간 흐름" })).toBeInTheDocument();
    expect(sentOf("flow-subscribe")).toHaveLength(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "실시간 흐름" })).toBeNull();
    expect(sentOf("flow-unsubscribe")).toHaveLength(1);
  });

  it("does not offer the assistants even when the host does", () => {
    start();
    receive({ ...WELCOME, capabilities: ["assistants-v1"] });
    expect(screen.queryByRole("button", { name: "비서" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "호스트 메뉴" }));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(screen.queryByRole("menuitem", { name: /비서/ })).toBeNull();
  });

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

  describe("when the program in the terminal copies text", () => {
    /** 이 화면에서 끌기를 놓았고, 프로그램이 고른 글("copied")을 OSC 52로 냈다. */
    async function programCopies() {
      start("#session=s1");
      attached("s1");
      await act(async () => {});
      const terminal = terminals.at(-1)!;
      xtermHarness.focus.mockClear();
      act(() => terminal.emitData("\x1b[<0;10;5m"));
      act(() => terminal.emitOsc(52, "c;Y29waWVk"));
    }
    /** jsdom에는 execCommand가 없다. 복사하는 순간 골라져 있는 글을 적는다. */
    function recordExecCommand() {
      const copied: string[] = [];
      const execCommand = vi.fn(() => {
        const area = document.querySelector<HTMLTextAreaElement>("textarea[readonly]")!;
        copied.push(area.value.slice(area.selectionStart, area.selectionEnd));
        return true;
      });
      Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
      return copied;
    }
    afterEach(() => {
      delete (document as unknown as { execCommand?: unknown }).execCommand;
    });

    it("hands the text to the shell", async () => {
      const copyText = vi.fn();
      Object.assign((window as unknown as { McwShell: object }).McwShell, { copyText });
      const copied = recordExecCommand();
      await programCopies();
      expect(copyText).toHaveBeenCalledExactlyOnceWith("copied");
      expect(copied).toEqual([]);
    });

    it("copies through the page and refocuses the terminal when the shell is too old to copy", async () => {
      const copied = recordExecCommand();
      await programCopies();
      expect(copied).toEqual(["copied"]);
      expect(xtermHarness.focus).toHaveBeenCalled();
    });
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
    // 없는 세션을 가리킨 주소도 걷는다.
    expect(openHash()).toBe("");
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

  it("starts a new session in the chosen folder and opens it when the host says started", () => {
    fitHarness.proposal = { cols: 120, rows: 40 };
    start("#session=s1");
    fireEvent.click(screen.getByRole("button", { name: "새 세션" }));
    expect(sentOf("catalog")).toHaveLength(1);
    const dialog = screen.getByRole("dialog", { name: "새 세션" });
    receive({
      type: "catalog",
      projects: [{ id: "p0", name: "첫째" }, { id: "p", name: "A" }],
      agents: [
        { id: "claude", label: "Claude" },
        { id: "codex", label: "Codex" },
      ],
    });
    fireEvent.change(within(dialog).getByLabelText("폴더"), { target: { value: "p" } });
    fireEvent.change(within(dialog).getByLabelText("에이전트"), { target: { value: "codex" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "시작" }));
    expect(sentOf("create")).toEqual([{ type: "create", projectId: "p", kind: "codex", cols: 120, rows: 40 }]);
    expect(screen.queryByRole("dialog")).toBeNull();

    const created: RemoteSessionSummary = { ...SESSIONS[0]!, id: "s9", label: "새 Codex 세션", kind: "codex" };
    receive({ type: "created", session: created });
    receive({ type: "started", sessionId: "s9" });
    expect(openHash()).toBe("#session=s9");
    expect(attachedIds().at(-1)).toBe("s9");
  });

  it("starts a new session at the terminal slot measured in the DOM when no terminal is open", () => {
    // 칸 전체는 1000×600이지만 터미널 상자(칸 머리줄·여백을 뺀 자리)는 780×476이다.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const [width, height] = this.classList.contains("t-host") ? [780, 476] : this.classList.contains("d-main") ? [1000, 600] : [0, 0];
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect;
    });
    const { container } = start();
    fireEvent.click(screen.getByRole("button", { name: "새 세션" }));
    receive({ type: "catalog", projects: [{ id: "p", name: "A" }], agents: [{ id: "claude", label: "Claude" }] });
    fireEvent.click(within(screen.getByRole("dialog", { name: "새 세션" })).getByRole("button", { name: "시작" }));
    // 13px·줄 높이 1.25의 어림: 780 / 7.8 → 100열, 476 / 17 → 28줄.
    expect(sentOf("create")).toEqual([{ type: "create", projectId: "p", kind: "claude", cols: 100, rows: 28 }]);
    // 잰 틀은 남기지 않는다.
    expect(container.querySelector(".d-probe")).toBeNull();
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

  it("shows the empty pane when the open session was deleted while away, without a refusal", async () => {
    const { container } = start("#session=s3");
    attached("s3");
    await reconnect(SESSIONS.filter((session) => session.id !== "s3"));
    // 다시 붙자마자 열어 둔 세션에 attach를 다시 보냈고, 호스트는 지워졌다고 답했다.
    expect(attachedIds()).toEqual(["s3"]);
    // 고르지 않은 세션을 대신 열지 않는다 — 빈 칸, 깨끗한 주소.
    expect(openHash()).toBe("");
    expect(window.location.href).not.toContain("session=");
    expect(container.querySelector(".d-terminal")).toBeNull();
    expect(screen.getByText("왼쪽 목록에서 세션을 고르세요")).toBeInTheDocument();
    expect(list()).not.toHaveTextContent("문서");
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

  it("remembers collapsed folders under the host id from welcome, across loads", () => {
    const first = start("#session=s1");
    fireEvent.click(folder("A"));
    expect(row("리팩터")).toBeUndefined();
    // 목록은 welcome 전에 페이지 출처로 그려졌어도 접힘은 호스트 id(welcome의 "h") 키에 적는다.
    expect(JSON.parse(window.localStorage.getItem("mcw.drawer.h")!)).toEqual({ [JSON.stringify("p")]: true });
    expect(window.localStorage.getItem(`mcw.drawer.${window.location.origin}`)).toBeNull();

    // 다시 열면(welcome이 다시 온다) 접은 폴더가 그대로다.
    first.unmount();
    start("#session=s1");
    expect(folder("A")).toHaveAttribute("aria-expanded", "false");
    expect(row("리팩터")).toBeUndefined();
    expect(row("테스트")).toBeTruthy();
  });

  it("switches with Ctrl+Tab and Ctrl+number only among the rows a collapsed folder leaves visible", () => {
    const sessions = [...SESSIONS, { ...SESSIONS[1]!, id: "s4", label: "빌드", projectId: "r", projectName: "C", cwd: "C:\\dev\\c" }];
    start("#session=s2", sessions);
    // 목록 순서 [s1, s3, s2, s4]에서 A를 접으면 보이는 행은 [s2, s4]다.
    fireEvent.click(folder("A"));
    press({ key: "Tab", code: "Tab" });
    expect(openHash()).toBe("#session=s4");
    press({ key: "Tab", code: "Tab" });
    expect(openHash()).toBe("#session=s2");
    press({ key: "Tab", code: "Tab", shiftKey: true });
    expect(openHash()).toBe("#session=s4");
    press({ key: "1", code: "Digit1" });
    expect(openHash()).toBe("#session=s2");
    press({ key: "3", code: "Digit3" });
    expect(openHash()).toBe("#session=s2");
    expect(attachedIds()).toEqual(["s2", "s4", "s2", "s4", "s2"]);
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

describe("DeskApp control", () => {
  const CONTROL_WELCOME = { ...WELCOME, capabilities: ["control-v1"] };
  const VIEW_WELCOME = { ...CONTROL_WELCOME, role: "view" };
  const byDesktop: RemoteSessionSummary[] = SESSIONS.map((session) =>
    session.id === "s1" ? { ...session, control: { kind: "local" } } : session,
  );
  const types = () => socket().sent.map((message) => message.type);
  const band = () => document.querySelector<HTMLElement>(".control-band");
  /** 지난 화면을 다 그릴 때까지의 입력은 원래 버려진다 — 그 뒤에 눌러야 막힌 것을 확인할 수 있다. */
  const replayDrawn = () => act(async () => {});

  it("shows who controls the session and takes it back with its size", async () => {
    start("#session=s1", byDesktop);
    receive(CONTROL_WELCOME);
    attached("s1");
    await replayDrawn();
    expect(band()).toHaveTextContent("PC에서 제어 중");
    // 띠가 크기까지 가져오므로 크기 안내를 겹쳐 보이지 않는다.
    expect(screen.queryByRole("button", { name: /크기 사용 중/ })).toBeNull();
    act(() => terminals.at(-1)!.emitData("a"));
    expect(sentOf("write")).toEqual([]);
    expect(sentOf("resize")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "가져오기" }));
    expect(types().slice(-2)).toEqual(["claim-control", "resize"]);
    expect(sentOf("claim-control")).toEqual([{ type: "claim-control", sessionId: "s1" }]);
    receive({ type: "control", sessionId: "s1", holder: { kind: "remote", deviceId: "d", name: "노트북" } });
    expect(band()).toBeNull();
    act(() => terminals.at(-1)!.emitData("a"));
    expect(sentOf("write")).toHaveLength(1);
  });

  it("only shows sessions on a view-only device", async () => {
    start("#session=s1");
    receive(VIEW_WELCOME);
    attached("s1");
    await replayDrawn();
    expect(band()).toHaveTextContent("보기 전용");
    expect(screen.queryByRole("button", { name: "가져오기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "새 세션" })).toBeNull();
    expect(list().querySelector(".sl-shelf")).toBeNull();
    const menu = within(paneMenu());
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["경로 복사"]);
    fireEvent.doubleClick(document.querySelector(".d-pane-name")!);
    expect(screen.queryByRole("textbox", { name: "세션 이름" })).toBeNull();
    act(() => terminals.at(-1)!.emitData("a"));
    expect(sentOf("write")).toEqual([]);
    // 다른 세션을 여는 것은 된다.
    fireEvent.click(row("테스트"));
    expect(attachedIds().at(-1)).toBe("s2");
  });

  it("follows a role change while connected", () => {
    start("#session=s1");
    receive(CONTROL_WELCOME);
    attached("s1");
    fireEvent.click(screen.getByRole("button", { name: "새 세션" }));
    expect(screen.getByRole("dialog", { name: "새 세션" })).toBeInTheDocument();
    receive({ type: "role", role: "view" });
    expect(screen.queryByRole("dialog", { name: "새 세션" })).toBeNull();
    expect(band()).toHaveTextContent("보기 전용");
    receive({ type: "role", role: "control" });
    expect(band()).toBeNull();
    // 저절로 다시 열리지 않는다.
    expect(screen.queryByRole("dialog", { name: "새 세션" })).toBeNull();
    expect(screen.getByRole("button", { name: "새 세션" })).toBeInTheDocument();
  });
});
