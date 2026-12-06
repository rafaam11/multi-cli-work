import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteSessionSummary } from "@shared/remote-types";
import { resetFakes, terminals } from "../core/test-fakes";
import PhoneApp from "./PhoneApp";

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

/** 폴드를 편 화면(932px)이면 참인 쿼리. 바꾸면 그 쿼리의 change 처리기만 부른다. */
const RAIL_QUERY = "(min-width: 600px)";
const media = { rail: false, listeners: new Map<string, Set<() => void>>() };
const originalMatchMedia = window.matchMedia;

function stubMedia() {
  window.matchMedia = vi.fn((query: string) => {
    const listeners = media.listeners.get(query) ?? new Set<() => void>();
    media.listeners.set(query, listeners);
    return {
      get matches() {
        return query === RAIL_QUERY ? media.rail : false;
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
      addListener: (listener: () => void) => listeners.add(listener),
      removeListener: (listener: () => void) => listeners.delete(listener),
      dispatchEvent: () => false,
    };
  }) as unknown as typeof window.matchMedia;
}

/** 접거나 편다 — 폭만 바뀐다. */
function fold(rail: boolean) {
  act(() => {
    media.rail = rail;
    media.listeners.get(RAIL_QUERY)?.forEach((listener) => listener());
  });
}

const socket = () => FakeSocket.last!;
const receive = (message: unknown) => act(() => socket().receive(message));
const sentOf = (type: string) => socket().sent.filter((message) => message.type === type);
const attachedIds = () => sentOf("attach").map((message) => message.sessionId);
const attached = (sessionId: string, sizeOwner = "d") =>
  receive({ type: "attached", sessionId, replay: "", sequence: 1, cols: 160, rows: 50, sizeOwner });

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
  const view = render(<PhoneApp />);
  connect(sessions);
  return view;
}

const list = () => screen.getByRole("list", { name: "세션 목록" });
const row = (name: string) =>
  [...list().querySelectorAll<HTMLElement>(".sl-row")].find((element) => element.querySelector(".sl-name")?.textContent === name)!;
const bar = () => document.querySelector<HTMLElement>(".p-bar")!;
const main = () => document.querySelector<HTMLElement & { inert?: boolean }>(".p-main")!;

beforeEach(() => {
  window.localStorage.clear();
  resetFakes();
  FakeSocket.last = null;
  media.rail = false;
  media.listeners.clear();
  stubMedia();
  vi.stubGlobal("WebSocket", FakeSocket);
  (window as unknown as { McwShell: unknown }).McwShell = {
    bridgeVersion: () => 1,
    pairingJson: () => JSON.stringify({ token: "t", deviceId: "d", hostName: "회사PC" }),
    unpaired: vi.fn(),
    backToHosts: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.matchMedia = originalMatchMedia;
  delete (window as unknown as { McwShell?: unknown }).McwShell;
  setHash("");
});

describe("PhoneApp", () => {
  it("opens on the list and pushes one history entry per opened session", async () => {
    const { container } = start();
    expect(container.querySelector(".p-app")).toHaveAttribute("data-layout", "narrow");
    expect(list()).toBeInTheDocument();
    expect(main()).not.toBeVisible();
    expect(terminals).toHaveLength(0);
    const before = window.history.length;

    fireEvent.click(row("리팩터"));
    expect(window.location.hash).toBe("#session=s1");
    expect(window.history.state).toEqual({ mcw: "session" });
    expect(window.history.length).toBe(before + 1);
    expect(attachedIds()).toEqual(["s1"]);
    // 좁은 화면의 세션은 화면 전체다 — 목록은 숨는다.
    expect(screen.queryByRole("list", { name: "세션 목록" })).toBeNull();
    expect(screen.getByRole("region", { name: "리팩터 터미널" })).toBeInTheDocument();

    // 뒤로가기 한 번이면 목록이다. 다시 열어도 항목은 하나다.
    act(() => window.history.back());
    await waitFor(() => expect(list()).toBeInTheDocument());
    expect(window.location.hash).toBe("");
    expect(terminals[0]!.disposed).toBe(true);
    fireEvent.click(row("테스트"));
    expect(window.location.hash).toBe("#session=s2");
    expect(window.history.length).toBe(before + 1);
    expect(attachedIds()).toEqual(["s1", "s2"]);
  });

  it("opens the same list as a drawer from ☰ and closes it with Back", async () => {
    const { container } = start("#session=s1");
    // 링크로 바로 열었으면 목록 항목을 아래에 깔아 둔다.
    expect(window.history.state).toEqual({ mcw: "session" });
    const terminal = screen.getByRole("region", { name: "리팩터 터미널" });
    const aside = container.querySelector(".p-list");
    expect(screen.queryByRole("list", { name: "세션 목록" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "목록 열기" }));
    const drawer = screen.getByRole("dialog", { name: "세션 서랍" });
    expect(drawer.closest(".p-list")).toBe(aside);
    expect(within(drawer).getByRole("list", { name: "세션 목록" })).toBeInTheDocument();
    expect(main().inert).toBe(true);

    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("region", { name: "리팩터 터미널" })).toBe(terminal);
    expect(window.location.hash).toBe("#session=s1");
    expect(main().inert).toBe(false);
    expect(terminals).toHaveLength(1);

    // 서랍에서 고르면 서랍을 닫고 지금 항목을 바꾼다 — 뒤로가기 한 번이면 여전히 목록이다.
    fireEvent.click(screen.getByRole("button", { name: "목록 열기" }));
    fireEvent.click(row("테스트"));
    await waitFor(() => expect(window.location.hash).toBe("#session=s2"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.history.state).toEqual({ mcw: "session" });
    act(() => window.history.back());
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(list()).toBeInTheDocument();
  });

  it("keeps the same terminal when the fold opens into a rail", async () => {
    const { container } = start("#session=s1");
    attached("s1");
    const app = container.querySelector(".p-app")!;
    const view = container.querySelector(".t-view");
    const children = () => [...app.children].map((child) => `${child.tagName.toLowerCase()}.${child.className}`);
    expect(app).toHaveAttribute("data-layout", "narrow");
    expect(children()).toEqual(["aside.p-list", "main.p-main"]);
    fireEvent.click(screen.getByRole("button", { name: "목록 열기" }));

    fold(true);
    expect(app).toHaveAttribute("data-layout", "rail");
    expect(children()).toEqual(["aside.p-list", "main.p-main"]);
    expect(container.querySelector(".t-view")).toBe(view);
    expect(terminals).toHaveLength(1);
    expect(terminals[0]!.disposed).toBe(false);
    expect(attachedIds()).toEqual(["s1"]);
    expect(sentOf("detach")).toEqual([]);
    expect(sentOf("releaseSize")).toEqual([]);
    // 목록이 옆에 서니 서랍은 닫히고 ☰도 없다.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(list()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "목록 열기" })).toBeNull();
    await waitFor(() => expect(window.history.state).toEqual({ mcw: "session" }));

    fold(false);
    expect(app).toHaveAttribute("data-layout", "narrow");
    expect(container.querySelector(".t-view")).toBe(view);
    expect(terminals).toHaveLength(1);
    expect(attachedIds()).toEqual(["s1"]);
    expect(screen.getByRole("button", { name: "목록 열기" })).toBeInTheDocument();
  });

  it("draws no top bar: the terminal fills down to a 28px bar", () => {
    const { container } = start("#session=s1");
    expect(container.querySelector(".m-topbar")).toBeNull();
    expect(container.querySelectorAll(".p-bar")).toHaveLength(1);
    // 본문은 터미널 자리와 아래 막대뿐이다.
    expect([...main().children].map((child) => child.className)).toEqual(["p-terminal", "p-bar"]);
    expect(within(main()).queryByRole("banner")).toBeNull();
    expect(within(bar()).getByText("리팩터")).toBeInTheDocument();
    // 폰 글자는 옛 폰 화면과 같은 11px·줄 높이 1이다.
    expect(terminals[0]!.options.fontSize).toBe(11);
    expect(terminals[0]!.options.lineHeight).toBe(1);
  });

  it("sends approval keys through the terminal handle, claiming first", () => {
    start("#session=s1", [{ ...SESSIONS[0]!, status: "awaiting-approval" }, SESSIONS[1]!, SESSIONS[2]!]);
    attached("s1");
    receive({ type: "size", sessionId: "s1", cols: 160, rows: 50, sizeOwner: "desktop" });
    expect(bar()).toHaveClass("p-bar-approval");
    const from = socket().sent.length;
    const keys = within(screen.getByRole("group", { name: "승인 키" }));
    fireEvent.click(keys.getByRole("button", { name: "1" }));
    expect(socket().sent.slice(from)).toEqual([
      { type: "resize", sessionId: "s1", cols: 100, rows: 30 },
      { type: "write", sessionId: "s1", data: "1" },
    ]);
    // 이미 쥐고 있으면 바로 보낸다.
    fireEvent.click(keys.getByRole("button", { name: "Enter" }));
    expect(socket().sent.slice(from + 2)).toEqual([{ type: "write", sessionId: "s1", data: "\r" }]);
  });

  it("goes back to the list when the open session is removed, without a refusal", async () => {
    start();
    fireEvent.click(row("리팩터"));
    expect(attachedIds()).toEqual(["s1"]);
    receive({ type: "removed", sessionId: "s1" });
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(window.history.state).toBeNull();
    expect(list()).toBeInTheDocument();
    expect(list()).not.toHaveTextContent("리팩터");
    expect(terminals[0]!.disposed).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();

    // 레일에서도 목록만 남고 빈 터미널 자리가 된다.
    fold(true);
    fireEvent.click(row("테스트"));
    expect(window.location.hash).toBe("#session=s2");
    receive({ type: "removed", sessionId: "s2" });
    expect(window.location.hash).toBe("");
    expect(document.querySelector(".p-bar")).toBeNull();
    expect(screen.getByText("왼쪽 목록에서 세션을 고르세요")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the list for a link to a missing session and sends no attach", async () => {
    const { container } = start("#session=gone");
    expect(list()).toBeInTheDocument();
    expect(row("리팩터")).toBeTruthy();
    expect(attachedIds()).toEqual([]);
    expect(terminals).toHaveLength(0);
    expect(container.querySelector(".p-bar")).toBeNull();
    // 해시와 세션 항목도 걷는다 — 다음 뒤로가기가 없는 세션으로 가지 않게.
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(attachedIds()).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("collapses the rail and remembers it", () => {
    media.rail = true;
    const first = start("#session=s1");
    const app = () => document.querySelector(".p-app")!;
    expect(app()).toHaveAttribute("data-layout", "rail");
    fireEvent.click(screen.getByRole("button", { name: "목록 접기" }));
    expect(app()).toHaveClass("p-list-collapsed");
    expect(window.localStorage.getItem("mcw.remote.railCollapsed.v1")).toBe("1");
    expect(terminals).toHaveLength(1);
    // 접어도 같은 목록이 띠로 남아 고를 수 있다.
    expect(list()).toBeInTheDocument();

    first.unmount();
    start("#session=s1");
    expect(app()).toHaveClass("p-list-collapsed");
    fireEvent.click(screen.getByRole("button", { name: "목록 펼치기" }));
    expect(app()).not.toHaveClass("p-list-collapsed");
    expect(window.localStorage.getItem("mcw.remote.railCollapsed.v1")).toBe("0");
  });

  it("tells who holds the size in a thin line above the terminal and takes it back on tap", () => {
    start("#session=s1");
    attached("s1");
    expect(sentOf("resize")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /크기 사용 중/ })).toBeNull();

    receive({ type: "size", sessionId: "s1", cols: 160, rows: 50, sizeOwner: "desktop" });
    const notice = screen.getByRole("button", { name: "호스트가 크기 사용 중 — 누르면 가져옴" });
    expect(notice.closest(".p-terminal")).not.toBeNull();
    fireEvent.click(notice);
    expect(sentOf("resize")).toHaveLength(2);
    expect(sentOf("resize").at(-1)).toEqual({ type: "resize", sessionId: "s1", cols: 100, rows: 30 });
    expect(screen.queryByRole("button", { name: /크기 사용 중/ })).toBeNull();

    // 다른 기기가 가져가면 그렇게 알린다.
    receive({ type: "size", sessionId: "s1", cols: 60, rows: 20, sizeOwner: "phone-2" });
    fireEvent.click(screen.getByRole("button", { name: "다른 기기가 크기 사용 중 — 누르면 가져옴" }));
    expect(sentOf("resize")).toHaveLength(3);
  });

  it("keeps the host size from the session menu and remembers it", async () => {
    const first = start("#session=s1");
    attached("s1");
    fireEvent.click(screen.getByRole("button", { name: "세션 메뉴" }));
    const keep = within(screen.getByRole("dialog", { name: "세션 메뉴" })).getByRole("switch", { name: /호스트 크기 유지/ });
    expect(keep).toHaveAttribute("aria-checked", "false");
    fireEvent.click(keep);
    expect(sentOf("releaseSize")).toEqual([{ type: "releaseSize", sessionId: "s1" }]);
    expect(window.localStorage.getItem("mcw.remote.keepHostSize.v1")).toBe("1");
    expect(keep).toHaveAttribute("aria-checked", "true");
    receive({ type: "size", sessionId: "s1", cols: 160, rows: 50, sizeOwner: "desktop" });
    expect(screen.queryByRole("button", { name: /크기 사용 중/ })).toBeNull();

    first.unmount();
    start("#session=s1");
    attached("s1", "desktop");
    expect(sentOf("resize")).toEqual([]);
  });

  it("jumps to the next waiting session from the bar without stacking history", async () => {
    start("", [SESSIONS[0]!, { ...SESSIONS[1]!, status: "awaiting-input" }, { ...SESSIONS[2]!, status: "awaiting-input" }]);
    fireEvent.click(row("리팩터"));
    const length = window.history.length;
    fireEvent.click(within(bar()).getByRole("button", { name: "대기 2" }));
    expect(window.location.hash).toBe("#session=s3");
    fireEvent.click(within(bar()).getByRole("button", { name: "대기 1" }));
    expect(window.location.hash).toBe("#session=s2");
    expect(window.history.length).toBe(length);
    expect(attachedIds()).toEqual(["s1", "s3", "s2"]);
    act(() => window.history.back());
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(list()).toBeInTheDocument();
  });

  it("filters the list to waiting sessions from the list head", () => {
    start("", [SESSIONS[0]!, { ...SESSIONS[1]!, status: "awaiting-input" }, SESSIONS[2]!]);
    const toggle = screen.getByRole("button", { name: "대기 1개만 보기" });
    expect(toggle).toHaveTextContent("대기 1");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(list()).not.toHaveTextContent("리팩터");
    expect(row("테스트")).toBeTruthy();
    fireEvent.click(toggle);
    expect(row("리팩터")).toBeTruthy();
  });

  it("follows a notification link to another session", () => {
    start("#session=s1");
    // 브라우저가 하는 대로: 상태 없는 새 항목을 만들고 hashchange를 낸다.
    act(() => {
      window.history.pushState(null, "", "#session=s2");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(attachedIds()).toEqual(["s1", "s2"]);
    expect(screen.getByRole("region", { name: "테스트 터미널" })).toBeInTheDocument();
    expect(window.history.state).toEqual({ mcw: "session" });
  });

  it("starts a new session from the sheet at the measured size and opens it when the host says started", async () => {
    start("#session=s1");
    fireEvent.click(screen.getByRole("button", { name: "목록 열기" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "세션 서랍" })).getByRole("button", { name: "새 세션" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "새 세션" })).toBeInTheDocument());
    expect(sentOf("catalog")).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "세션 서랍" })).toBeNull();
    receive({
      type: "catalog",
      projects: [{ id: "p", name: "A", worktrees: [] }],
      agents: [
        { id: "claude", label: "Claude" },
        { id: "codex", label: "Codex" },
      ],
    });
    const sheet = within(screen.getByRole("dialog", { name: "새 세션" }));
    fireEvent.click(sheet.getByRole("radio", { name: "Codex" }));
    fireEvent.click(sheet.getByRole("button", { name: "시작" }));
    // 시트를 먼저 닫고, 지금 터미널이 잰 크기로 띄운다.
    await waitFor(() => expect(sentOf("create")).toEqual([{ type: "create", projectId: "p", kind: "codex", cols: 100, rows: 30 }]));
    expect(screen.queryByRole("dialog", { name: "새 세션" })).toBeNull();

    receive({ type: "created", session: { ...SESSIONS[0]!, id: "s9", label: "새 Codex 세션", kind: "codex" } });
    receive({ type: "started", sessionId: "s9" });
    expect(window.location.hash).toBe("#session=s9");
    expect(attachedIds().at(-1)).toBe("s9");
    expect(window.history.state).toEqual({ mcw: "session" });
  });

  it("toggles the keyboard panel state from ⌨", async () => {
    start("#session=s1");
    const keyboard = screen.getByRole("button", { name: "키보드" });
    expect(keyboard).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(keyboard);
    expect(keyboard).toHaveAttribute("aria-pressed", "true");
    expect(window.history.state).toEqual({ mcw: "composer" });
    fireEvent.click(keyboard);
    await waitFor(() => expect(keyboard).toHaveAttribute("aria-pressed", "false"));
    expect(window.history.state).toEqual({ mcw: "session" });
  });

  it("acknowledges a session only after its own terminal has drawn, and not under the drawer", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setHash("#session=s1");
    render(<PhoneApp />);
    act(() => {
      socket().onopen?.();
      socket().receive({ type: "welcome", hostId: "h", hostName: "회사PC", deviceId: "d", protocolVersion: 1, shellLatest: null,
        capabilities: ["session-seen-v1"] });
      socket().receive({ type: "sessions", sessions: SESSIONS.map((session) => ({ ...session, attention: { generation: 1, seenThrough: 0 } })) });
    });
    expect(sentOf("seen")).toEqual([]);
    attached("s1");
    await waitFor(() => expect(sentOf("seen")).toEqual([{ type: "seen", sessionId: "s1", generation: 1 }]));

    fireEvent.click(screen.getByRole("button", { name: "목록 열기" }));
    receive({ type: "status", sessionId: "s1", status: "working", attention: { generation: 2, seenThrough: 1 } });
    expect(sentOf("seen")).toHaveLength(1);
    act(() => window.history.back());
    await waitFor(() => expect(sentOf("seen").at(-1)).toEqual({ type: "seen", sessionId: "s1", generation: 2 }));
  });

  it("shows a refusal as an alert that can be dismissed", () => {
    start("#session=s1");
    receive({ type: "error", code: "failed", message: "이미 끝난 세션입니다" });
    expect(screen.getByRole("alert")).toHaveTextContent("이미 끝난 세션입니다");
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "닫기" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
