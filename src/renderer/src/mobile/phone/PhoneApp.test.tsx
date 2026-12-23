import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantMail } from "@shared/assistant-types";
import type { RemoteSessionSummary } from "@shared/remote-types";
import { editDraft, resetCompose } from "../../orchestra/compose-store";
import { mail } from "../../orchestra/mail-fixture";
import { answerReconnect, fitHarness, resetFakes, terminals } from "../core/test-fakes";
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
  const view = render(<PhoneApp />);
  connect(sessions);
  return view;
}

/** 막대의 ⌨. 이름 "입력"은 입력창과 같지만 역할이 다르다. */
const composerButton = () => within(bar()).getByRole("button", { name: "입력" });

/** 손가락 터치. jsdom의 TouchEvent는 Touch를 만들 수 없어서 touches를 얹은 Event를 쓴다. */
function touch(target: Element, type: string, points: Array<[number, number]>) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: points.map(([x, y]) => ({ clientX: x, clientY: y })) });
  act(() => {
    target.dispatchEvent(event);
  });
}

/**
 * 터미널 자리의 ResizeObserver를 가로챈다. 돌려준 함수는 자리 크기가 바뀐 것처럼 알리고, 한 묶음
 * (다음 프레임 + 40ms)이 돌 때까지 기다린다.
 */
function stubResizeObserver() {
  const observers: Array<() => void> = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        observers.push(() => callback());
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
  return () =>
    act(async () => {
      observers.forEach((notify) => notify());
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
}

/** 실제 시간으로 한 측정 묶음(다음 프레임 + 40ms)이 돌 때까지 기다린다. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 120)));

/** 이 테스트보다 앞의 항목. 앱이 쌓은 항목을 다 걷은 뒤의 뒤로가기는 여기에 닿아야 한다. */
function markBefore() {
  window.history.replaceState({ mcw: "before" }, "", `${window.location.pathname}#before`);
  window.history.pushState(null, "", window.location.pathname);
}

const list = () => screen.getByRole("list", { name: "세션 목록" });
const row = (name: string) =>
  [...list().querySelectorAll<HTMLElement>(".sl-row")].find((element) => element.querySelector(".sl-name")?.textContent === name)!;
/** 목록의 폴더 머리줄(이름 + 개수). */
const folder = (name: string) =>
  [...list().querySelectorAll<HTMLElement>(".sl-head")].find((element) => element.querySelector(".sl-head-name")?.textContent === name)!;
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
  resetCompose();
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
    // 폰 글자는 옛 폰 화면과 같은 12px·줄 높이 1이다.
    expect(terminals[0]!.options.fontSize).toBe(12);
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

  it("goes back to the list when the open session was deleted while away, without a refusal", async () => {
    markBefore();
    start();
    fireEvent.click(row("리팩터"));
    attached("s1");
    // 폰이 잠든 사이 PC에서 세션을 닫았다. 깨어나 다시 붙으면 목록에 없고, 다시 보낸 attach에는 removed가 온다.
    const back = vi.spyOn(window.history, "back");
    await reconnect(SESSIONS.filter((session) => session.id !== "s1"));
    expect(attachedIds()).toEqual(["s1"]);
    await waitFor(() => expect(window.location.hash).toBe(""));
    await settle();
    // 목록 항목에서 멈춘다 — 목록과 removed가 잇달아 와도 한 번만 뒤로 간다(jsdom은 겹친 back을 하나로
    // 합치지만 WebView는 두 번 갈 수 있으니 부른 횟수를 센다).
    expect(back).toHaveBeenCalledOnce();
    expect(window.location.hash).toBe("");
    expect(window.history.state).toBeNull();
    expect(list()).toBeInTheDocument();
    expect(list()).not.toHaveTextContent("리팩터");
    expect(terminals[0]!.disposed).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();

    // 레일에서도 빈 터미널 자리와 목록만 남는다.
    fold(true);
    fireEvent.click(row("테스트"));
    attached("s2");
    await reconnect(SESSIONS.filter((session) => session.id === "s3"));
    expect(attachedIds()).toEqual(["s2"]);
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

  it("remembers collapsed folders under the host id from welcome, in the list and in the rail", () => {
    const first = start();
    fireEvent.click(folder("A"));
    expect(row("리팩터")).toBeUndefined();
    // 목록은 welcome 전부터 서 있지만 접힘은 호스트 id(welcome의 "h") 키에 적는다.
    expect(JSON.parse(window.localStorage.getItem("mcw.drawer.h")!)).toEqual({ [JSON.stringify("p")]: true });
    expect(window.localStorage.getItem(`mcw.drawer.${window.location.origin}`)).toBeNull();

    // 다시 열면 접은 폴더가 그대로다 — 좁은 화면의 목록에서도, 편 폴드의 레일에서도.
    first.unmount();
    const second = start();
    expect(folder("A")).toHaveAttribute("aria-expanded", "false");
    expect(row("테스트")).toBeTruthy();
    second.unmount();
    media.rail = true;
    start("#session=s2");
    expect(document.querySelector(".p-app")).toHaveAttribute("data-layout", "rail");
    expect(folder("A")).toHaveAttribute("aria-expanded", "false");
    expect(row("리팩터")).toBeUndefined();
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
      projects: [{ id: "p", name: "A" }],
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

  it("opens the composer above the bar from ⌨ and sends through the terminal handle", async () => {
    start("#session=s1");
    attached("s1");
    receive({ type: "size", sessionId: "s1", cols: 160, rows: 50, sizeOwner: "desktop" });
    const keyboard = composerButton();
    expect(keyboard).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("textbox", { name: "입력" })).toBeNull();
    fireEvent.click(keyboard);
    expect(keyboard).toHaveAttribute("aria-pressed", "true");
    expect(window.history.state).toEqual({ mcw: "composer" });
    // 막대 바로 위: 터미널 자리 → 패널 → 막대.
    expect([...main().children].map((child) => child.className)).toEqual(["p-terminal", "p-composer", "p-bar"]);
    // 입력창 이름은 하나다 — ⌨의 이름 "입력"은 aria-label이 아니라서 getByLabel("입력")이 겹치지 않는다.
    expect(screen.getAllByLabelText("입력")).toEqual([screen.getByRole("textbox", { name: "입력" })]);

    // 양보한 채로 보내면 크기를 먼저 가져온다.
    const from = socket().sent.length;
    const input = screen.getByRole("textbox", { name: "입력" });
    fireEvent.change(input, { target: { value: "ls" } });
    fireEvent.click(screen.getByRole("button", { name: "전송" }));
    expect(socket().sent.slice(from)).toEqual([
      { type: "resize", sessionId: "s1", cols: 100, rows: 30 },
      { type: "write", sessionId: "s1", data: "ls\r" },
    ]);
    fireEvent.click(within(screen.getByRole("group", { name: "빠른 키" })).getByRole("button", { name: "Ctrl+C" }));
    expect(socket().sent.at(-1)).toEqual({ type: "write", sessionId: "s1", data: "\x03" });

    fireEvent.click(keyboard);
    await waitFor(() => expect(keyboard).toHaveAttribute("aria-pressed", "false"));
    expect(window.history.state).toEqual({ mcw: "session" });
    expect(screen.queryByRole("textbox", { name: "입력" })).toBeNull();
  });

  it("closes the composer with Back", async () => {
    start("#session=s1");
    fireEvent.click(composerButton());
    expect(screen.getByRole("textbox", { name: "입력" })).toBeInTheDocument();
    expect(document.querySelector(".t-view")).toHaveClass("t-frozen");

    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "입력" })).toBeNull());
    expect(composerButton()).toHaveAttribute("aria-pressed", "false");
    expect(window.history.state).toEqual({ mcw: "session" });
    expect(window.location.hash).toBe("#session=s1");
    expect(document.querySelector(".t-view")).not.toHaveClass("t-frozen");
    expect(terminals).toHaveLength(1);
  });

  it("freezes the terminal size while the composer is open", async () => {
    const signal = stubResizeObserver();
    start("#session=s1");
    attached("s1");
    expect(sentOf("resize")).toHaveLength(1);
    const view = document.querySelector(".t-view")!;

    fireEvent.click(composerButton());
    expect(view).toHaveClass("t-frozen");
    // 패널(과 키보드)이 자리를 먹어 터미널 자리가 줄었다 — 재는 신호가 와도 크기를 보내지 않는다.
    fitHarness.proposal = { cols: 90, rows: 16 };
    await signal();
    expect(sentOf("resize")).toHaveLength(1);

    // 닫으면 한 번 보낸다(그사이 폴드를 폈다 접어 자리가 정말 달라졌다면).
    fitHarness.proposal = { cols: 90, rows: 28 };
    fireEvent.click(composerButton());
    await waitFor(() => expect(view).not.toHaveClass("t-frozen"));
    await signal();
    expect(sentOf("resize")).toEqual([
      { type: "resize", sessionId: "s1", cols: 100, rows: 30 },
      { type: "resize", sessionId: "s1", cols: 90, rows: 28 },
    ]);
  });

  it("freezes the terminal size while the soft keyboard is up", () => {
    const viewport = Object.assign(new EventTarget(), { width: 475, height: 489 });
    vi.stubGlobal("visualViewport", viewport);
    start("#session=s1");
    const view = document.querySelector(".t-view")!;
    expect(view).not.toHaveClass("t-frozen");
    act(() => {
      viewport.height = 260;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(view).toHaveClass("t-frozen");
    act(() => {
      viewport.height = 489;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(view).not.toHaveClass("t-frozen");
  });

  it("changes the font with a pinch, resizes once at the end and remembers it", async () => {
    const first = start("#session=s1");
    attached("s1");
    expect(sentOf("resize")).toHaveLength(1);
    const view = document.querySelector(".t-view")!;
    const slot = () => document.querySelector<HTMLElement>(".p-terminal")!;
    // 안내 줄은 터미널 한 줄 높이다.
    expect(slot().style.getPropertyValue("--p-row")).toBe("12px");
    const host = document.querySelector(".t-host")!;
    touch(host, "touchstart", [[0, 0], [0, 100]]);
    expect(view).toHaveClass("t-frozen");
    // 단계마다 글자는 바로 커지고 같은 자리에 드는 격자도 줄지만, 핀치 중에는 PTY 크기를 바꾸지 않는다.
    const steps: Array<[number, number, { cols: number; rows: number }]> = [
      [116, 13, { cols: 91, rows: 27 }],
      [132, 14, { cols: 84, rows: 25 }],
      [150, 16, { cols: 78, rows: 23 }],
    ];
    for (const [distance, fontSize, grid] of steps) {
      fitHarness.proposal = grid;
      touch(host, "touchmove", [[0, 0], [0, distance]]);
      expect(terminals[0]!.options.fontSize).toBe(fontSize);
      await settle();
    }
    expect(sentOf("resize")).toHaveLength(1);
    // 손가락을 떼면 한 번만 보낸다.
    touch(host, "touchend", []);
    await settle();
    expect(view).not.toHaveClass("t-frozen");
    expect(sentOf("resize").slice(1)).toEqual([{ type: "resize", sessionId: "s1", cols: 78, rows: 23 }]);
    expect(terminals[0]!.options.fontSize).toBe(16);
    expect(terminals).toHaveLength(1);
    expect(window.localStorage.getItem("mcw.remote.fontIndex.v1")).toBe("6");
    expect(slot().style.getPropertyValue("--p-row")).toBe("16px");

    // 세션 메뉴의 글자 크기도 같은 값이다.
    fireEvent.click(screen.getByRole("button", { name: "세션 메뉴" }));
    const menu = within(screen.getByRole("dialog", { name: "세션 메뉴" }));
    expect(menu.getByText("16px")).toBeInTheDocument();
    fireEvent.click(menu.getByRole("button", { name: "글자 작게" }));
    expect(menu.getByText("14px")).toBeInTheDocument();
    expect(terminals[0]!.options.fontSize).toBe(14);
    expect(window.localStorage.getItem("mcw.remote.fontIndex.v1")).toBe("5");

    first.unmount();
    window.localStorage.setItem("mcw.remote.fontIndex.v1", "6");
    start("#session=s1");
    expect(terminals.at(-1)!.options.fontSize).toBe(16);
    fireEvent.click(screen.getByRole("button", { name: "세션 메뉴" }));
    expect(within(screen.getByRole("dialog", { name: "세션 메뉴" })).getByRole("button", { name: "글자 크게" })).toBeDisabled();
  });

  it("claims from the composer with the area measured while yielded", async () => {
    const signal = stubResizeObserver();
    start("#session=s1");
    attached("s1");
    receive({ type: "size", sessionId: "s1", cols: 160, rows: 50, sizeOwner: "desktop" });
    // 양보한 동안 폴드를 폈다 — 보내지는 않는다.
    fitHarness.proposal = { cols: 113, rows: 30 };
    await signal();
    expect(sentOf("resize")).toHaveLength(1);

    fireEvent.click(composerButton());
    // 패널(과 키보드)이 가린 자리는 재지 않는다.
    fitHarness.proposal = { cols: 113, rows: 14 };
    const from = socket().sent.length;
    fireEvent.change(screen.getByRole("textbox", { name: "입력" }), { target: { value: "y" } });
    fireEvent.click(screen.getByRole("button", { name: "전송" }));
    expect(socket().sent.slice(from)).toEqual([
      { type: "resize", sessionId: "s1", cols: 113, rows: 30 },
      { type: "write", sessionId: "s1", data: "y\r" },
    ]);

    // 닫아도 같은 크기라 다시 보내지 않는다.
    fitHarness.proposal = { cols: 113, rows: 30 };
    fireEvent.click(composerButton());
    await waitFor(() => expect(document.querySelector(".t-view")).not.toHaveClass("t-frozen"));
    await signal();
    expect(sentOf("resize")).toHaveLength(2);
  });

  it("closes overlays top-first when the composer sits under the host menu (rail)", async () => {
    markBefore();
    media.rail = true;
    start("#session=s1");
    fireEvent.click(composerButton());
    fireEvent.click(screen.getByRole("button", { name: "호스트 메뉴" }));
    expect(window.history.state).toEqual({ mcw: "host-menu" });
    receive({ type: "removed", sessionId: "s1" });
    await waitFor(() => expect(window.location.hash).toBe(""));
    await waitFor(() => expect(window.history.state).toBeNull());
    expect(screen.queryByRole("dialog", { name: "호스트 메뉴" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "입력" })).toBeNull();
    // 뒤로가기 한 번은 이 앱 앞으로 간다 — 지워진 세션 항목이 남지 않았다.
    act(() => window.history.back());
    await waitFor(() => expect(window.location.hash).toBe("#before"));
  });

  it("closes overlays top-first when the composer sits under the session menu (narrow)", async () => {
    markBefore();
    start();
    fireEvent.click(row("리팩터"));
    fireEvent.click(composerButton());
    fireEvent.click(screen.getByRole("button", { name: "세션 메뉴" }));
    expect(window.history.state).toEqual({ mcw: "session-menu" });
    receive({ type: "removed", sessionId: "s1" });
    await waitFor(() => expect(window.history.state).toBeNull());
    expect(window.location.hash).toBe("");
    expect(list()).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "세션 메뉴" })).toBeNull();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.hash).toBe("#before"));
  });

  it("closes the host menu or the new-session sheet before leaving a removed session", async () => {
    start();
    fireEvent.click(row("리팩터"));
    fireEvent.click(screen.getByRole("button", { name: "목록 열기" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "세션 서랍" })).getByRole("button", { name: "호스트 메뉴" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "호스트 메뉴" })).toBeInTheDocument());
    expect(window.history.state).toEqual({ mcw: "host-menu" });
    receive({ type: "removed", sessionId: "s1" });
    // 메뉴 항목을 걷고 세션 항목으로 뒤로 간다 — 지워진 세션 항목이 아래에 남지 않는다.
    await waitFor(() => expect(window.history.state).toBeNull());
    expect(window.location.hash).toBe("");
    expect(screen.queryByRole("dialog", { name: "호스트 메뉴" })).toBeNull();
    expect(list()).toBeInTheDocument();

    // 레일: 새 세션 시트를 연 채로 세션이 지워진다.
    fold(true);
    fireEvent.click(row("테스트"));
    fireEvent.click(screen.getByRole("button", { name: "새 세션" }));
    expect(window.history.state).toEqual({ mcw: "new-session" });
    receive({ type: "removed", sessionId: "s2" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "새 세션" })).toBeNull());
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(window.history.state).toBeNull();
  });

  it("starts a new session at the slot it will fill, not at a size measured in another layout", async () => {
    // 터미널 상자 크기: 접은 폴드면 471×459, 편 폴드(레일 옆)면 737×459.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const narrow = this.closest('.p-app[data-layout="narrow"]') !== null;
      const width = !this.classList.contains("t-host") ? 0 : narrow ? 471 : 737;
      const height = width ? 459 : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect;
    });
    const startFromSheet = async (button: HTMLElement) => {
      fireEvent.click(button);
      await waitFor(() => expect(screen.getByRole("dialog", { name: "새 세션" })).toBeInTheDocument());
      receive({ type: "catalog", projects: [{ id: "p", name: "A" }], agents: [{ id: "codex", label: "Codex" }] });
      const sheet = within(screen.getByRole("dialog", { name: "새 세션" }));
      fireEvent.click(sheet.getByRole("radio", { name: "Codex" }));
      fireEvent.click(sheet.getByRole("button", { name: "시작" }));
    };
    // 12px·줄 높이 1의 어림: 471 / 7.2 → 65열, 459 / 12 → 38줄.
    const NARROW = { type: "create", projectId: "p", kind: "codex", cols: 65, rows: 38 };

    // 레일에서 113열을 잰 뒤 세션을 닫고 접는다.
    media.rail = true;
    fitHarness.proposal = { cols: 113, rows: 40 };
    start("#session=s1");
    receive({ type: "removed", sessionId: "s1" });
    await waitFor(() => expect(terminals[0]!.disposed).toBe(true));
    fold(false);
    await startFromSheet(screen.getByRole("button", { name: "새 세션" }));
    await waitFor(() => expect(sentOf("create")).toEqual([NARROW]));

    // 레일에서 잰 터미널을 연 채로 접어도 레일의 열 수를 쓰지 않는다.
    fold(true);
    fireEvent.click(row("테스트"));
    fold(false);
    fireEvent.click(screen.getByRole("button", { name: "목록 열기" }));
    await startFromSheet(within(screen.getByRole("dialog", { name: "세션 서랍" })).getByRole("button", { name: "새 세션" }));
    await waitFor(() => expect(sentOf("create")).toEqual([NARROW, NARROW]));
  });

  it("keeps room for the host name in the rail head", () => {
    media.rail = true;
    setHash("");
    render(<PhoneApp />);
    const head = document.querySelector<HTMLElement>(".p-list-head")!;
    // 레일(216px)에서는 연결 상태가 글자 대신 점과 title이다.
    expect(within(head).queryByText("연결 중…")).toBeNull();
    expect(head.querySelector(".m-conn")).toHaveAttribute("title", "연결 중…");
    connect([SESSIONS[0]!, { ...SESSIONS[1]!, status: "awaiting-input" }, SESSIONS[2]!]);
    expect(head.querySelector(".m-conn")).toHaveAttribute("title", "연결됨");
    // "대기 N"은 숫자만 남긴다. 이름과 설명은 그대로다.
    const waiting = within(head).getByRole("button", { name: "대기 1개만 보기" });
    expect(waiting).toHaveTextContent(/^1$/);
    expect(waiting).toHaveAttribute("title", "대기 1");
  });

  it("announces the connection in one live region", () => {
    media.rail = true;
    start("#session=s1");
    expect(screen.getAllByRole("status")).toHaveLength(1);
    act(() => socket().onclose?.({ code: 1006 }));
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toHaveTextContent("다시 연결하는 중…");
    // 보이는 곳은 터미널 위의 얇은 줄이다.
    expect(document.querySelector(".p-conn-line")).toHaveTextContent("다시 연결하는 중…");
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

  it("shows the flow button only for a host with flow-v1 and opens the flow over the list", async () => {
    start();
    expect(screen.queryByRole("button", { name: "흐름 보기" })).toBeNull();
    receive({ ...WELCOME, capabilities: ["flow-v1"] });
    const before = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "흐름 보기" }));
    expect(screen.getByRole("dialog", { name: "실시간 흐름" })).toBeInTheDocument();
    expect(window.history.state).toEqual({ mcw: "flow" });
    expect(window.history.length).toBe(before + 1);
    expect(sentOf("flow-subscribe")).toHaveLength(1);
    // 뒤로가기는 흐름부터 닫고, 닫으면 구독도 놓는다.
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "실시간 흐름" })).toBeNull());
    expect(sentOf("flow-unsubscribe")).toHaveLength(1);
    expect(list()).toBeInTheDocument();
  });

  const ASSISTANTS_WELCOME = { ...WELCOME, capabilities: ["assistants-v1"] };
  const assistantsList = (mails: AssistantMail[] = []) =>
    receive({
      type: "assistants",
      assistants: { state: "ready", writable: true, checkedAt: "2026-12-15T01:00:00.000Z", mails, broken: 0, run: "r1" },
    });
  const assistants = () => screen.queryByRole("dialog", { name: "비서" });
  function openAssistants() {
    receive(ASSISTANTS_WELCOME);
    fireEvent.click(screen.getByRole("button", { name: "비서" }));
    assistantsList();
  }

  it("offers the assistants only when the host does", () => {
    start();
    expect(screen.queryByRole("button", { name: "비서" })).toBeNull();
    receive(ASSISTANTS_WELCOME);
    fireEvent.click(screen.getByRole("button", { name: "비서" }));
    expect(assistants()).toBeInTheDocument();
    expect(window.history.state).toEqual({ mcw: "assistants" });
  });

  it("goes back one step at a time", async () => {
    start();
    openAssistants();
    fireEvent.click(screen.getByRole("button", { name: "우편 쓰기" }));
    expect(window.history.state).toEqual({ mcw: "assistants-compose" });
    expect(screen.getByRole("textbox", { name: "할 말" })).toBeInTheDocument();
    act(() => window.history.back());
    expect(await screen.findByRole("region", { name: "보낸 일" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "할 말" })).toBeNull();
    act(() => window.history.back());
    await waitFor(() => expect(assistants()).toBeNull());
    expect(window.history.state).toBeNull();
    expect(list()).toBeInTheDocument();
  });

  it("subscribes to the assistants while the view is open", async () => {
    start();
    receive(ASSISTANTS_WELCOME);
    expect(sentOf("assistants-subscribe")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "비서" }));
    assistantsList();
    fireEvent.click(screen.getByRole("button", { name: "우편 쓰기" }));
    expect(sentOf("assistants-subscribe")).toHaveLength(1);
    expect(sentOf("assistants-unsubscribe")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "뒤로" }));
    await screen.findByRole("region", { name: "보낸 일" });
    fireEvent.click(screen.getByRole("button", { name: "뒤로" }));
    await waitFor(() => expect(assistants()).toBeNull());
    expect(sentOf("assistants-subscribe")).toHaveLength(1);
    expect(sentOf("assistants-unsubscribe")).toHaveLength(1);
  });

  it("leaves the whole assistant stack when another session opens", async () => {
    start();
    openAssistants();
    fireEvent.click(screen.getByRole("button", { name: "우편 쓰기" }));
    receive({ type: "started", sessionId: "s2" });
    await waitFor(() => expect(window.history.state).toEqual({ mcw: "session" }));
    expect(window.location.hash).toBe("#session=s2");
    expect(assistants()).toBeNull();
    // 세션 바로 아래는 목록이다. 비서 항목이 남아 있으면 뒤로가기가 비서 보기를 다시 연다.
    act(() => window.history.back());
    await waitFor(() => expect(window.history.state).toBeNull());
    expect(assistants()).toBeNull();
    expect(list()).toBeInTheDocument();
  });

  it("returns to the list after the mail went in", async () => {
    start();
    openAssistants();
    fireEvent.click(screen.getByRole("button", { name: "우편 쓰기" }));
    act(() => editDraft({ to: ["duet"], title: "논문 초안", message: "서론을 봐 주세요." }));
    fireEvent.click(screen.getByRole("button", { name: "우편 넣기" }));
    const [sent] = sentOf("assistants-send");
    expect(sent).toMatchObject({ run: "r1", mail: { to: ["duet"], title: "논문 초안", message: "서론을 봐 주세요." } });
    const outcome = { group: "20261216-153012", results: [{ to: "duet", file: "a.md", error: null }] };
    await act(async () => socket().receive({ type: "assistants-sent", requestId: sent!.requestId, result: { ok: true, outcome } }));
    expect(await screen.findByRole("region", { name: "보낸 일" })).toBeInTheDocument();
    expect(window.history.state).toEqual({ mcw: "assistants" });
  });

  /** 듀엣에게 보낸 우편 한 통. 번호의 앞부분이 방 번호다. */
  const sentMail = (group: string) =>
    mail(`${group}-duet`, {
      from: "jinmin",
      to: "duet",
      taskId: `${group}-duet`,
      title: "논문 초안",
      sections: [{ heading: "요청 사항", body: "서론을 봐 주세요." }],
    });
  const answerMail = (group: string) =>
    mail(`${group}-answer`, {
      from: "duet",
      to: "jinmin",
      parentTask: `${group}-duet`,
      status: "completed",
      title: "논문 초안",
      sentAt: "2026-12-15T00:30:00.000Z",
      sections: [{ heading: "결과", body: "서론을 고쳤습니다." }],
    });
  const rooms = () => screen.findByRole("region", { name: "단톡방" });
  const thread = () => screen.findByRole("log", { name: "논문 초안 대화" });
  async function openRoom(group: string) {
    openAssistants();
    assistantsList([sentMail(group), answerMail(group)]);
    fireEvent.click(within(await rooms()).getByRole("button", { name: /논문 초안/ }));
    await thread();
  }

  it("goes back from a mail to its room, the assistants and the sessions", async () => {
    start();
    await openRoom("20261214-100000");
    expect(window.history.state).toEqual({ mcw: "assistants-room" });
    fireEvent.click(screen.getByRole("button", { name: "우편 열기" }));
    expect(window.history.state).toEqual({ mcw: "assistants-mail" });
    expect(screen.queryByRole("log")).toBeNull();
    act(() => window.history.back());
    await thread();
    act(() => window.history.back());
    await rooms();
    expect(screen.queryByRole("log")).toBeNull();
    act(() => window.history.back());
    await waitFor(() => expect(assistants()).toBeNull());
    expect(window.history.state).toBeNull();
    expect(list()).toBeInTheDocument();
  });

  it("sends the number of the room and stays in it", async () => {
    start();
    await openRoom("20261214-100000");
    fireEvent.change(screen.getByRole("textbox", { name: "할 말" }), { target: { value: "2절도 봐 주세요." } });
    fireEvent.click(screen.getByRole("button", { name: "우편 넣기" }));
    const [sent] = sentOf("assistants-send");
    expect(sent!.mail).toMatchObject({ to: ["duet"], title: "논문 초안", message: "2절도 봐 주세요.", room: "20261214-100000" });
    const outcome = { group: "20261216-153012", results: [{ to: "duet", file: "a.md", error: null }] };
    await act(async () => socket().receive({ type: "assistants-sent", requestId: sent!.requestId, result: { ok: true, outcome } }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "할 말" })).toHaveValue(""));
    expect(window.history.state).toEqual({ mcw: "assistants-room" });
  });

  it("leads from the mail that just went in to its new room", async () => {
    start();
    openAssistants();
    fireEvent.click(screen.getByRole("button", { name: "우편 쓰기" }));
    act(() => editDraft({ to: ["duet"], title: "논문 초안", message: "서론을 봐 주세요." }));
    fireEvent.click(screen.getByRole("button", { name: "우편 넣기" }));
    const [sent] = sentOf("assistants-send");
    const outcome = { group: "20261216-153012", results: [{ to: "duet", file: "a.md", error: null }] };
    await act(async () => socket().receive({ type: "assistants-sent", requestId: sent!.requestId, result: { ok: true, outcome } }));
    await rooms();
    assistantsList([sentMail("20261216-153012")]);
    fireEvent.click(await screen.findByRole("button", { name: "방에서 보기" }));
    await thread();
    expect(window.history.state).toEqual({ mcw: "assistants-room" });
  });

  it("leaves a mail opened from a room when another session opens", async () => {
    start();
    await openRoom("20261214-100000");
    fireEvent.click(screen.getByRole("button", { name: "우편 열기" }));
    receive({ type: "started", sessionId: "s2" });
    await waitFor(() => expect(window.history.state).toEqual({ mcw: "session" }));
    expect(assistants()).toBeNull();
    act(() => window.history.back());
    await waitFor(() => expect(window.history.state).toBeNull());
    expect(assistants()).toBeNull();
    expect(list()).toBeInTheDocument();
  });

  it("keeps the draft when the fold opens or closes", () => {
    start();
    openAssistants();
    fireEvent.click(screen.getByRole("button", { name: "우편 쓰기" }));
    const message = screen.getByRole("textbox", { name: "할 말" });
    fireEvent.change(message, { target: { value: "쓰던 글" } });
    for (const rail of [true, false]) {
      fold(rail);
      expect(screen.getByRole("textbox", { name: "할 말" })).toBe(message);
      expect(message).toHaveValue("쓰던 글");
      expect(window.history.state).toEqual({ mcw: "assistants-compose" });
    }
  });

  it("says the mailbox is off when the host comes back without it", async () => {
    start();
    openAssistants();
    expect(screen.getByRole("button", { name: "우편 쓰기" })).toBeEnabled();
    await reconnect(SESSIONS);
    expect(assistants()).toBeInTheDocument();
    expect(screen.getByText("PC 설정에서 비서 우편함이 꺼져 있습니다.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "우편 쓰기" })).toBeDisabled();
    // 호스트가 거절할 구독은 보내지 않는다.
    expect(sentOf("assistants-subscribe")).toHaveLength(0);
  });
});

describe("PhoneApp embedded in the native app", () => {
  const shell = () => (window as unknown as { McwShell: { leaveTerminal?: () => void } }).McwShell;

  function embed(hash: string) {
    shell().leaveTerminal = vi.fn();
    setHash(hash);
    render(<PhoneApp embed />);
    connect();
  }

  it("shows only the hash's session terminal: no list, no drawer button", () => {
    embed("#session=s1");
    expect(attachedIds()).toEqual(["s1"]);
    expect(screen.queryByRole("list", { name: "세션 목록" })).toBeNull();
    expect(screen.queryByRole("button", { name: "목록 열기" })).toBeNull();
    expect(bar()).toBeInTheDocument();
    // An open fold does not bring the list back as a rail.
    fold(true);
    expect(screen.queryByRole("list", { name: "세션 목록" })).toBeNull();
    expect(document.querySelectorAll(".t-view")).toHaveLength(1);
  });

  it("switches to the session the native app puts in the hash", () => {
    embed("#session=s1");
    act(() => {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}#session=s2`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(attachedIds()).toEqual(["s1", "s2"]);
  });

  it("lets go of the session when the native app clears the hash, and takes it again", async () => {
    // The native app clears the hash a while after its terminal leaves the screen: the PC gets its size back.
    embed("#session=s1");
    attached("s1");
    act(() => {
      window.location.hash = "";
    });
    await waitFor(() => expect(sentOf("detach")).toEqual([{ type: "detach", sessionId: "s1" }]));
    expect(sentOf("releaseSize")).toEqual([{ type: "releaseSize", sessionId: "s1" }]);
    expect(shell().leaveTerminal).not.toHaveBeenCalled();
    act(() => {
      window.location.hash = "#session=s1";
    });
    await waitFor(() => expect(attachedIds()).toEqual(["s1", "s1"]));
  });

  it("hands the screen back to the native app when the session goes away", async () => {
    embed("#session=s1");
    receive({ type: "removed", sessionId: "s1" });
    await waitFor(() => expect(shell().leaveTerminal).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("list", { name: "세션 목록" })).toBeNull();
  });

  it("hands the screen back for a session the PC no longer has", async () => {
    embed("#session=gone");
    await waitFor(() => expect(shell().leaveTerminal).toHaveBeenCalledTimes(1));
    expect(attachedIds()).toEqual([]);
  });
});

describe("PhoneApp control", () => {
  const CONTROL_WELCOME = { ...WELCOME, capabilities: ["control-v1", "assistants-v1"] };
  const VIEW_WELCOME = { ...CONTROL_WELCOME, role: "view" };
  const withS1 = (patch: Partial<RemoteSessionSummary>) =>
    SESSIONS.map((session) => (session.id === "s1" ? { ...session, ...patch } : session));
  const band = () => document.querySelector<HTMLElement>(".control-band");

  it("shows the band instead of the size notice and takes control with the size", () => {
    start("#session=s1", withS1({ control: { kind: "local" } }));
    receive(CONTROL_WELCOME);
    attached("s1", "desktop");
    expect(band()).toHaveTextContent("PC에서 제어 중");
    expect(screen.queryByRole("button", { name: /크기 사용 중/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "가져오기" }));
    expect(socket().sent.map((message) => message.type).slice(-2)).toEqual(["claim-control", "resize"]);
    receive({ type: "control", sessionId: "s1", holder: { kind: "remote", deviceId: "d", name: "폰" } });
    expect(band()).toBeNull();
  });

  it("keeps the draft and turns sending off while someone else controls the session", () => {
    start("#session=s1");
    receive(CONTROL_WELCOME);
    attached("s1");
    fireEvent.click(composerButton());
    const input = screen.getByRole("textbox", { name: "입력" });
    fireEvent.change(input, { target: { value: "쓰던 글" } });
    receive({ type: "control", sessionId: "s1", holder: { kind: "local" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sentOf("write")).toEqual([]);
    expect(input).toHaveValue("쓰던 글");
    receive({ type: "control", sessionId: "s1", holder: null });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sentOf("write")).toHaveLength(1);
  });

  it("hides the approval keys while someone else controls the session", () => {
    start("#session=s1", withS1({ status: "awaiting-approval", control: { kind: "local" } }));
    receive(CONTROL_WELCOME);
    expect(screen.queryByRole("group", { name: "승인 키" })).toBeNull();
    receive({ type: "control", sessionId: "s1", holder: null });
    expect(screen.getByRole("group", { name: "승인 키" })).toBeInTheDocument();
  });

  it("only shows the session on a view-only device", () => {
    start("#session=s1", withS1({ status: "awaiting-approval" }));
    receive(VIEW_WELCOME);
    attached("s1", "desktop");
    expect(band()).toHaveTextContent("보기 전용");
    expect(screen.queryByRole("button", { name: "가져오기" })).toBeNull();
    expect(screen.queryByRole("group", { name: "승인 키" })).toBeNull();
    expect(within(bar()).queryByRole("button", { name: "입력" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "세션 메뉴" }));
    const menu = within(screen.getByRole("dialog", { name: "세션 메뉴" }));
    for (const name of ["이름 바꾸기", "중지", "재시작"]) expect(menu.queryByRole("button", { name })).toBeNull();
    expect(menu.queryByRole("region", { name: "삭제" })).toBeNull();
    expect(menu.queryByRole("switch", { name: /호스트 크기 유지/ })).toBeNull();
    expect(menu.getByRole("button", { name: "글자 크게" })).toBeInTheDocument();
    expect(sentOf("write")).toEqual([]);
  });

  it("offers neither a new session, the shelf nor mail on a view-only device", () => {
    start();
    receive(VIEW_WELCOME);
    expect(screen.queryByRole("button", { name: "새 세션" })).toBeNull();
    expect(list().querySelector(".sl-shelf")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "비서" }));
    expect(screen.queryByRole("button", { name: "우편 쓰기" })).toBeNull();
  });

  it("closes the composer when the device becomes view-only", async () => {
    start("#session=s1");
    receive(CONTROL_WELCOME);
    attached("s1");
    fireEvent.click(composerButton());
    receive({ type: "role", role: "view" });
    expect(screen.queryByRole("textbox", { name: "입력" })).toBeNull();
    await waitFor(() => expect(window.history.state).not.toEqual({ mcw: "composer" }));
    receive({ type: "role", role: "control" });
    expect(screen.queryByRole("textbox", { name: "입력" })).toBeNull();
  });
});
