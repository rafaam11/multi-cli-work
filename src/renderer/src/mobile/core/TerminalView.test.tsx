import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createRef, type Ref } from "react";
import { sizeMarker } from "@shared/terminal-replay";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteServerMessage, RemoteSessionSummary } from "@shared/remote-types";
import type { RemoteClient } from "../remote-client";
import {
  fakeClient,
  fitHarness,
  keyEvent,
  resetFakes,
  searchHarness,
  terminals,
  xtermHarness,
} from "./test-fakes";
import { TerminalView, type TerminalViewHandle, type TerminalViewProps } from "./TerminalView";

vi.mock("@xterm/xterm", () => import("./test-fakes").then((m) => m.xtermModule));
vi.mock("@xterm/addon-fit", () => import("./test-fakes").then((m) => m.fitModule));
vi.mock("@xterm/addon-search", () => import("./test-fakes").then((m) => m.searchModule));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

const SESSION: RemoteSessionSummary = {
  id: "s1",
  projectId: "p",
  projectName: "A",
  kind: "claude",
  label: "리팩터",
  status: "working",
  updatedAt: "",
};

type ViewProps = Partial<TerminalViewProps> & { client: RemoteClient };

function view(props: ViewProps, ref?: Ref<TerminalViewHandle>) {
  return (
    <TerminalView
      ref={ref}
      session={SESSION}
      deviceId="d"
      variant="phone"
      fontSize={11}
      lineHeight={1.2}
      pinned={false}
      {...props}
    />
  );
}

type Deliver = (message: RemoteServerMessage) => void;

/** 서버가 붙었다고 알린다. PTY는 호스트 크기(160×50)다. */
const attached = (deliver: Deliver, sizeOwner = "desktop") =>
  act(() => deliver({ type: "attached", sessionId: "s1", replay: "", sequence: 1, cols: 160, rows: 50, sizeOwner }));

const sized = (deliver: Deliver, sizeOwner: string, cols = 160, rows = 50) =>
  act(() => deliver({ type: "size", sessionId: "s1", cols, rows, sizeOwner }));

const RESIZE = { type: "resize", sessionId: "s1", cols: 100, rows: 30 };

/** 재생을 다 그렸다(재생 뒤 장벽 콜백이 돌았다). 그 전에 xterm이 낸 바이트는 재생의 자동 응답이라 보내지 않는다. */
const replayDrawn = () => act(async () => {});

/** 손가락이나 마우스로 누르고 뗀다. jsdom에는 PointerEvent가 없어서 MouseEvent에 pointerId를 얹는다. */
function press(target: Element, from: { x: number; y: number }, to = from) {
  const fire = (type: string, at: { x: number; y: number }) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: at.x, clientY: at.y, button: 0 });
    Object.defineProperty(event, "pointerId", { value: 1 });
    act(() => {
      target.dispatchEvent(event);
    });
  };
  fire("pointerdown", from);
  fire("pointerup", to);
}

/** 손가락 터치. jsdom의 TouchEvent는 Touch를 만들 수 없어서 touches를 얹은 Event를 쓴다. */
function touch(target: Element, type: string, points: Array<[number, number]>): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: points.map(([x, y]) => ({ clientX: x, clientY: y })) });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => resetFakes());
afterEach(cleanup);

describe("TerminalView", () => {
  it("lifts glyph contrast on a light host's terminal, as the desktop does, without a new terminal", async () => {
    render(view({ client: fakeClient().client }));
    const terminal = terminals.at(-1)!;
    expect(terminal.options.minimumContrastRatio).toBe(1);

    document.documentElement.dataset.theme = "light";
    await waitFor(() => expect(terminal.options.minimumContrastRatio).toBe(4.5));
    expect((terminal.options.theme as { background?: string }).background).toBe("#ffffff");
    expect(terminals).toHaveLength(1);
    delete document.documentElement.dataset.theme;
  });

  it("parses historical sizes before restoring the latest live size, including a split CSI", async () => {
    const { client, deliver } = fakeClient();
    const ready = vi.fn();
    render(view({ client, onReady: ready }));
    xtermHarness.hold = true;
    act(() => deliver({ type: "attached", sessionId: "s1", replay: `${sizeMarker(120, 40)}WIDE\x1b[${sizeMarker(60, 20)}2JNARROW`,
      sequence: 7, cols: 100, rows: 30, sizeOwner: "desktop" }));
    act(() => deliver({ type: "size", sessionId: "s1", cols: 90, rows: 25, sizeOwner: "desktop" }));
    act(() => deliver({ type: "data", sessionId: "s1", data: "LIVE", sequence: 8 }));
    expect(xtermHarness.events).toEqual([]);
    act(() => { for (const parse of xtermHarness.callbacks.splice(0)) parse(); });
    expect(xtermHarness.events).toEqual([
      "resize:120x40", "write:120x40:WIDE\x1b[", "resize:60x20", "write:60x20:2JNARROW",
      "resize:90x25", "write:90x25:LIVE",
    ]);
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
  });

  it("never resizes or signals ready from callbacks after the screen closes", async () => {
    const { client, deliver } = fakeClient();
    const ready = vi.fn();
    const { unmount } = render(view({ client, onReady: ready }));
    xtermHarness.hold = true;
    act(() => deliver({ type: "attached", sessionId: "s1", replay: `${sizeMarker(120, 40)}WIDE`,
      sequence: 7, cols: 100, rows: 30, sizeOwner: "desktop" }));
    unmount();
    act(() => { for (const parse of xtermHarness.callbacks.splice(0)) parse(); });
    expect(xtermHarness.events.filter(event => event.startsWith("resize:"))).toEqual([]);
    expect(ready).not.toHaveBeenCalledWith(true);
  });

  it("attaches again when its session starts running again, whoever restarted it", () => {
    const { client, deliver, sentOf } = fakeClient();
    const { rerender } = render(view({ client, session: { ...SESSION, status: "exited" } }));
    expect(sentOf("attach")).toHaveLength(1);
    // started는 재시작을 요청한 연결에만 온다 — 다른 기기나 호스트가 재시작하면 오지 않으니 신호로 쓰지 않는다.
    act(() => deliver({ type: "started", sessionId: "s1" }));
    expect(sentOf("attach")).toHaveLength(1);
    rerender(view({ client, session: { ...SESSION, status: "starting" } }));
    expect(sentOf("attach")).toHaveLength(2);
    rerender(view({ client, session: { ...SESSION, status: "working" } }));
    expect(sentOf("attach")).toHaveLength(2);
  });

  it("takes the size on open: attach, then resize after attached", () => {
    const { client, deliver, sent } = fakeClient();
    render(view({ client }));
    expect(sent()).toEqual([{ type: "attach", sessionId: "s1" }]);
    attached(deliver, "desktop");
    expect(sent()).toEqual([{ type: "attach", sessionId: "s1" }, RESIZE]);
  });

  it("claims with a resize before the keystroke when yielded", async () => {
    const { client, deliver, sent, sentOf } = fakeClient();
    const onMode = vi.fn();
    render(view({ client, onMode }));
    attached(deliver, "desktop");
    sized(deliver, "desktop");
    await replayDrawn();
    const terminal = terminals.at(-1)!;
    // 수식 키만 누른 것은 입력이 아니다.
    act(() => void terminal.keyHandler!(keyEvent("Shift", { shiftKey: true })));
    expect(sentOf("resize")).toHaveLength(1);

    act(() => {
      terminal.keyHandler!(keyEvent("a"));
      terminal.emitData("a");
    });
    expect(sent().slice(-2)).toEqual([RESIZE, { type: "write", sessionId: "s1", data: "a" }]);
    expect(onMode.mock.calls.slice(-2).map(([mode]) => mode)).toEqual(["yielded", "own"]);
  });

  it("does not claim on scrollback reading keys or IME toggle keys, but any other key claims", () => {
    const { client, deliver, sentOf } = fakeClient();
    render(view({ client, variant: "desk" }));
    attached(deliver, "desktop");
    sized(deliver, "desktop");
    const terminal = terminals.at(-1)!;
    const quiet: KeyboardEvent[] = [
      // 스크롤백 읽기 — xterm이 화면만 넘기고 PTY에는 보내지 않는다.
      keyEvent("PageUp", { code: "PageUp", shiftKey: true }),
      keyEvent("PageDown", { code: "PageDown", shiftKey: true }),
      // IME 전환(한/영·한자·가나). 입력기가 키를 먹으면 key가 "Process"이고 code가 그 자리다.
      keyEvent("HangulMode", { code: "Lang1" }),
      keyEvent("HanjaMode", { code: "Lang2" }),
      keyEvent("Lang1", { code: "Lang1" }),
      keyEvent("Lang2", { code: "Lang2" }),
      keyEvent("KanaMode", { code: "KanaMode" }),
      keyEvent("Process", { code: "Lang1" }),
      keyEvent("Process", { code: "AltRight" }),
    ];
    for (const event of quiet) act(() => void terminal.keyHandler!(event));
    expect(sentOf("resize")).toHaveLength(1);

    // 한글을 치는 동안의 키도 key가 "Process"다 — 글자 자리(code)면 입력이라 가져온다.
    act(() => void terminal.keyHandler!(keyEvent("Process", { code: "KeyG" })));
    expect(sentOf("resize")).toHaveLength(2);
    sized(deliver, "desktop");
    // Shift 없는 PageUp은 PTY로 가는 입력이다.
    act(() => void terminal.keyHandler!(keyEvent("PageUp", { code: "PageUp" })));
    expect(sentOf("resize")).toHaveLength(3);
  });

  it("does not claim on automatic replies", async () => {
    const { client, deliver, sent, sentOf } = fakeClient();
    render(view({ client }));
    attached(deliver, "desktop");
    sized(deliver, "desktop");
    await replayDrawn();
    act(() => terminals.at(-1)!.emitData("\x1b[?1;2c"));
    expect(sent().at(-1)).toEqual({ type: "write", sessionId: "s1", data: "\x1b[?1;2c" });
    expect(sentOf("resize")).toHaveLength(1);
  });

  it("does not send the replies xterm makes to queries in the replayed history", async () => {
    // 지난 출력의 질의(DA·색·커서 위치)에 다시 답하면 그 답이 지금 도는 셸·CLI의 입력에 들어간다
    // (Linux CI에서 "1;2cecho …"). 재생을 다 그린 뒤의 질의에는 답한다 — 지금 도는 프로그램이 물은 것이다.
    const { client, deliver, sentOf } = fakeClient();
    const ready = vi.fn();
    render(view({ client, onReady: ready }));
    xtermHarness.hold = true;
    act(() => deliver({ type: "attached", sessionId: "s1", replay: "PROMPT\x1b[c", sequence: 3, cols: 100, rows: 30, sizeOwner: "desktop" }));
    const terminal = terminals.at(-1)!;
    act(() => terminal.emitData("\x1b[?1;2c"));
    expect(sentOf("write")).toEqual([]);
    act(() => { for (const parse of xtermHarness.callbacks.splice(0)) parse(); });
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    act(() => terminal.emitData("\x1b[?1;2c"));
    act(() => terminal.emitData("a"));
    expect(sentOf("write").map((message) => (message as { data: string }).data)).toEqual(["\x1b[?1;2c", "a"]);
  });

  describe("text a program copies (OSC 52)", () => {
    /** "copied" */
    const COPY = "c;Y29waWVk";
    /** 마우스를 받는 프로그램 위에서 버튼을 놓았다는 SGR 보고. */
    const MOUSE_RELEASE = "\x1b[<0;10;5m";

    it("reports the text after this view sent input, even while another device owns the size", async () => {
      const { client, deliver } = fakeClient();
      const onProgramCopy = vi.fn();
      const onMode = vi.fn();
      render(view({ client, variant: "desk", onProgramCopy, onMode }));
      attached(deliver, "desktop");
      sized(deliver, "desktop");
      await replayDrawn();
      const terminal = terminals.at(-1)!;
      act(() => terminal.emitData(MOUSE_RELEASE));
      act(() => terminal.emitOsc(52, COPY));
      expect(onMode).toHaveBeenLastCalledWith("yielded", "desktop");
      expect(onProgramCopy).toHaveBeenCalledExactlyOnceWith("copied");
    });

    it("ignores copies in the replayed history", () => {
      const { client, deliver } = fakeClient();
      const onProgramCopy = vi.fn();
      render(view({ client, variant: "desk", onProgramCopy }));
      const terminal = terminals.at(-1)!;
      // 붙기 전에 보낸 입력이 있어도 지난 출력의 복사는 지금 한 것이 아니다.
      act(() => terminal.emitData("a"));
      xtermHarness.hold = true;
      attached(deliver, "desktop");
      act(() => terminal.emitOsc(52, COPY));
      expect(onProgramCopy).not.toHaveBeenCalled();
    });

    it("ignores a copy that this view did not cause within the last 5 seconds", async () => {
      const { client, deliver } = fakeClient();
      const onProgramCopy = vi.fn();
      render(view({ client, variant: "desk", onProgramCopy }));
      attached(deliver, "desktop");
      await replayDrawn();
      const terminal = terminals.at(-1)!;
      act(() => terminal.emitOsc(52, COPY));
      expect(onProgramCopy).not.toHaveBeenCalled();

      const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
      try {
        act(() => terminal.emitData(MOUSE_RELEASE));
        now.mockReturnValue(1_005_001);
        act(() => terminal.emitOsc(52, COPY));
        expect(onProgramCopy).not.toHaveBeenCalled();
        now.mockReturnValue(1_005_000);
        act(() => terminal.emitOsc(52, COPY));
        expect(onProgramCopy).toHaveBeenCalledTimes(1);
      } finally {
        now.mockRestore();
      }
    });

    it("does not report a request it cannot use", async () => {
      const { client, deliver } = fakeClient();
      const onProgramCopy = vi.fn();
      render(view({ client, variant: "desk", onProgramCopy }));
      attached(deliver, "desktop");
      await replayDrawn();
      const terminal = terminals.at(-1)!;
      act(() => terminal.emitData(MOUSE_RELEASE));
      act(() => terminal.emitOsc(52, "c;?"));
      expect(onProgramCopy).not.toHaveBeenCalled();
    });

    it("leaves the phone alone", async () => {
      const { client, deliver } = fakeClient();
      const onProgramCopy = vi.fn();
      render(view({ client, variant: "phone", onProgramCopy }));
      attached(deliver, "desktop");
      await replayDrawn();
      const terminal = terminals.at(-1)!;
      act(() => terminal.emitData(MOUSE_RELEASE));
      act(() => terminal.emitOsc(52, COPY));
      expect(onProgramCopy).not.toHaveBeenCalled();
    });
  });

  it("does not claim on a click that ends a selection", () => {
    const { client, deliver, sentOf } = fakeClient();
    render(view({ client }));
    attached(deliver, "desktop");
    sized(deliver, "desktop");
    const element = terminals.at(-1)!.element!;

    xtermHarness.selection = true;
    press(element, { x: 10, y: 10 });
    expect(sentOf("resize")).toHaveLength(1);
    // 끌기(스크롤·선택)도 누르기가 아니다.
    xtermHarness.selection = false;
    press(element, { x: 10, y: 10 }, { x: 10, y: 80 });
    expect(sentOf("resize")).toHaveLength(1);

    press(element, { x: 10, y: 10 });
    expect(sentOf("resize")).toHaveLength(2);
  });

  it("hands a two-finger touch to onPinch instead of scrolling, and still scrolls with one finger", () => {
    const { client } = fakeClient();
    const onPinch = vi.fn();
    const { container } = render(view({ client, onPinch }));
    const host = container.querySelector(".t-host")!;
    const terminal = terminals.at(-1)!;
    terminal.buffer.active.viewportY = 50;
    terminal.buffer.active.baseY = 50;
    const scrollLines = vi.spyOn(terminal, "scrollLines");

    // 한 손가락 세로 끌기는 전과 같이 스크롤백을 움직인다.
    touch(host, "touchstart", [[10, 10]]);
    const drag = touch(host, "touchmove", [[10, 50]]);
    touch(host, "touchend", []);
    expect(drag.defaultPrevented).toBe(true);
    expect(scrollLines).toHaveBeenCalledWith(-2);
    expect(onPinch).not.toHaveBeenCalled();
    scrollLines.mockClear();

    // 두 손가락은 벌린 거리만 넘긴다 — 스크롤하지도, 브라우저가 확대하지도 않는다.
    touch(host, "touchstart", [[0, 0], [60, 80]]);
    const spread = touch(host, "touchmove", [[0, 0], [0, 132]]);
    touch(host, "touchend", []);
    expect(spread.defaultPrevented).toBe(true);
    expect(onPinch.mock.calls).toEqual([
      ["start", 100],
      ["move", 132],
      ["end", 132],
    ]);
    expect(scrollLines).not.toHaveBeenCalled();

    // 한 손가락으로 끌다가 두 번째 손가락을 얹으면 핀치이고, 한 손가락이 남아도 스크롤로 돌아가지 않는다.
    onPinch.mockClear();
    touch(host, "touchstart", [[10, 10]]);
    touch(host, "touchstart", [[10, 10], [10, 110]]);
    touch(host, "touchmove", [[10, 10], [10, 96]]);
    touch(host, "touchend", [[10, 10]]);
    touch(host, "touchmove", [[10, 60]]);
    expect(onPinch.mock.calls).toEqual([
      ["start", 100],
      ["move", 86],
      ["end", 86],
    ]);
    expect(scrollLines).not.toHaveBeenCalled();
  });

  it("ends an unfinished pinch when the view closes", () => {
    const onPinch = vi.fn();
    const { container, unmount } = render(view({ client: fakeClient().client, onPinch }));
    touch(container.querySelector(".t-host")!, "touchstart", [[0, 0], [0, 100]]);
    unmount();
    expect(onPinch.mock.calls).toEqual([
      ["start", 100],
      ["end", 100],
    ]);
  });

  it("sends input through the handle, claiming first only when yielded", () => {
    const { client, deliver, sent, sentOf } = fakeClient();
    const handle = createRef<TerminalViewHandle>();
    render(view({ client }, handle));
    attached(deliver, "desktop");
    act(() => handle.current!.send("1"));
    expect(sentOf("resize")).toHaveLength(1);
    expect(sent().at(-1)).toEqual({ type: "write", sessionId: "s1", data: "1" });

    sized(deliver, "desktop");
    act(() => handle.current!.send("2"));
    expect(sent().slice(-2)).toEqual([RESIZE, { type: "write", sessionId: "s1", data: "2" }]);
  });

  it("gives the size back on the phone when it leaves while own", () => {
    const { client, deliver, sent } = fakeClient();
    const { unmount } = render(view({ client }));
    attached(deliver, "desktop");
    unmount();
    expect(sent().slice(-2)).toEqual([
      { type: "releaseSize", sessionId: "s1" },
      { type: "detach", sessionId: "s1" },
    ]);
  });

  it("keeps the size on the desk when it leaves while own", () => {
    const { client, deliver, sent, sentOf } = fakeClient();
    const { unmount } = render(view({ client, variant: "desk" }));
    attached(deliver, "desktop");
    unmount();
    expect(sent().at(-1)).toEqual({ type: "detach", sessionId: "s1", keepSize: true });
    expect(sentOf("releaseSize")).toEqual([]);
  });

  it("leaves a yielded desk session with a plain detach", () => {
    const { client, deliver, sent, sentOf } = fakeClient();
    const { unmount } = render(view({ client, variant: "desk" }));
    attached(deliver, "desktop");
    sized(deliver, "desktop");
    unmount();
    expect(sent().at(-1)).toStrictEqual({ type: "detach", sessionId: "s1" });
    expect(sentOf("releaseSize")).toEqual([]);
  });

  it("searches with the search addon on the desk", () => {
    const desk = createRef<TerminalViewHandle>();
    const { unmount } = render(view({ client: fakeClient().client, variant: "desk" }, desk));
    expect(desk.current!.findNext("abc")).toBe(true);
    expect(desk.current!.findPrevious("abc")).toBe(true);
    desk.current!.clearSearch();
    expect(searchHarness.calls).toEqual(["next:abc", "prev:abc", "clear"]);
    unmount();

    // 폰에는 검색이 없다.
    const phone = createRef<TerminalViewHandle>();
    render(view({ client: fakeClient().client }, phone));
    expect(phone.current!.findNext("abc")).toBe(false);
    expect(searchHarness.calls).toHaveLength(3);
  });

  it("reports who holds the size along with the mode", () => {
    const { client, deliver } = fakeClient();
    const onMode = vi.fn();
    render(view({ client, onMode }));
    attached(deliver, "desktop");
    sized(deliver, "d", 100, 30);
    sized(deliver, "phone-2");
    sized(deliver, "desktop");
    sized(deliver, "desktop");
    expect(onMode.mock.calls).toEqual([
      ["own", null],
      ["own", "desktop"],
      ["own", "d"],
      ["yielded", "phone-2"],
      ["yielded", "desktop"],
    ]);
  });

  it("marks a yielded, pinned or frozen view for clipping and scrolling", () => {
    const { client, deliver } = fakeClient();
    const { container, rerender } = render(view({ client }));
    const root = () => container.firstElementChild!;
    expect(root()).toHaveClass("t-view");
    expect(root()).not.toHaveClass("t-yielded");
    attached(deliver, "desktop");
    sized(deliver, "desktop");
    expect(root()).toHaveClass("t-yielded");
    rerender(view({ client, pinned: true }));
    expect(root()).toHaveClass("t-pinned");
    expect(root()).not.toHaveClass("t-yielded");
    rerender(view({ client, pinned: true, frozen: true }));
    expect(root()).toHaveClass("t-frozen");
    expect(terminals).toHaveLength(1);
  });

  it("opens a pinned view scrolled to the bottom, where the prompt is, once the replay is drawn", async () => {
    const { client, deliver } = fakeClient();
    const ready = vi.fn();
    const { container } = render(view({ client, pinned: true, onReady: ready }));
    const host = container.querySelector<HTMLElement>(".t-host")!;
    // PTY(160×50)가 칸보다 높다 — 넘친 틀의 높이.
    Object.defineProperty(host, "scrollHeight", { configurable: true, value: 900 });
    expect(host.scrollTop).toBe(0);
    attached(deliver, "desktop");
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    expect(host.scrollTop).toBe(900);
  });

  it("leaves the scroll alone when not pinned", async () => {
    const { client, deliver } = fakeClient();
    const ready = vi.fn();
    const { container } = render(view({ client, onReady: ready }));
    const host = container.querySelector<HTMLElement>(".t-host")!;
    Object.defineProperty(host, "scrollHeight", { configurable: true, value: 900 });
    attached(deliver, "desktop");
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    expect(host.scrollTop).toBe(0);
  });
});

describe("TerminalView measuring", () => {
  let observers: Array<() => void> = [];
  const observe = () => act(() => observers.forEach((notify) => notify()));
  const settle = () => act(() => void vi.advanceTimersByTime(100));

  beforeEach(() => {
    vi.useFakeTimers();
    observers = [];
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
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("changes the font size without a new terminal and re-measures", () => {
    const { client, deliver, sentOf } = fakeClient();
    const onMeasured = vi.fn();
    const { rerender } = render(view({ client, fontSize: 11, onMeasured }));
    attached(deliver, "desktop");
    settle();
    expect(sentOf("resize")).toEqual([RESIZE]);

    fitHarness.proposal = { cols: 80, rows: 24 };
    rerender(view({ client, fontSize: 13, onMeasured }));
    settle();
    expect(terminals).toHaveLength(1);
    expect(terminals[0]!.options.fontSize).toBe(13);
    expect(sentOf("resize")).toEqual([RESIZE, { type: "resize", sessionId: "s1", cols: 80, rows: 24 }]);
    expect(onMeasured).toHaveBeenLastCalledWith({ cols: 80, rows: 24 });
  });

  it("sends no size while frozen and the new size when unfrozen", () => {
    const { client, deliver, sentOf } = fakeClient();
    const { rerender } = render(view({ client }));
    attached(deliver, "desktop");
    rerender(view({ client, frozen: true }));

    fitHarness.proposal = { cols: 120, rows: 18 };
    observe();
    settle();
    expect(sentOf("resize")).toEqual([RESIZE]);

    fitHarness.proposal = { cols: 120, rows: 30 };
    rerender(view({ client, frozen: false }));
    settle();
    expect(sentOf("resize")).toEqual([RESIZE, { type: "resize", sessionId: "s1", cols: 120, rows: 30 }]);
  });

  it("reports what fits once unfrozen, even when the area did not move", () => {
    const { client, deliver, sentOf } = fakeClient();
    const onMeasured = vi.fn();
    const { rerender } = render(view({ client, onMeasured }));
    attached(deliver, "desktop");
    settle();
    expect(onMeasured).toHaveBeenLastCalledWith({ cols: 100, rows: 30 });

    // 얼린 채 글자가 커졌다(핀치) — 재지도 보내지도 않는다.
    rerender(view({ client, onMeasured, frozen: true }));
    fitHarness.proposal = { cols: 80, rows: 24 };
    rerender(view({ client, onMeasured, frozen: true, fontSize: 13 }));
    settle();
    expect(onMeasured).not.toHaveBeenCalledWith({ cols: 80, rows: 24 });
    expect(sentOf("resize")).toEqual([RESIZE]);

    // 풀면 한 번 보내고, 새 세션 크기로 쓸 격자도 다시 알린다.
    rerender(view({ client, onMeasured, frozen: false, fontSize: 13 }));
    settle();
    expect(sentOf("resize")).toEqual([RESIZE, { type: "resize", sessionId: "s1", cols: 80, rows: 24 }]);
    expect(onMeasured).toHaveBeenLastCalledWith({ cols: 80, rows: 24 });
  });

  it("claims on a desk window resize", () => {
    const { client, deliver, sentOf } = fakeClient();
    const onMode = vi.fn();
    render(view({ client, variant: "desk", onMode }));
    attached(deliver, "desktop");
    sized(deliver, "desktop");
    expect(onMode).toHaveBeenLastCalledWith("yielded", "desktop");

    act(() => void window.dispatchEvent(new Event("resize")));
    expect(sentOf("resize")).toHaveLength(1);
    settle();
    expect(sentOf("resize")).toHaveLength(2);
    expect(onMode).toHaveBeenLastCalledWith("own", "desktop");
  });

  it("sends one resize for a burst of window resizes and area changes", () => {
    const { client, deliver, sentOf } = fakeClient();
    render(view({ client, variant: "desk" }));
    attached(deliver, "d");
    expect(sentOf("resize")).toHaveLength(1);

    for (let step = 0; step < 4; step += 1) {
      act(() => void window.dispatchEvent(new Event("resize")));
      observe();
      act(() => void vi.advanceTimersByTime(10));
    }
    settle();
    // 가져오기는 PTY가 이미 같은 크기여도 보낸다 — 그래도 한 묶음에 한 번이다.
    expect(sentOf("resize")).toHaveLength(2);

    observe();
    settle();
    expect(sentOf("resize")).toHaveLength(2);
  });
});

describe("TerminalView while blocked", () => {
  it("sends neither input nor a resize, but still sends automatic replies", async () => {
    const { client, deliver, sentOf } = fakeClient();
    const handle = createRef<TerminalViewHandle>();
    const { rerender } = render(view({ client }, handle));
    attached(deliver, "desktop");
    sized(deliver, "desktop");
    await replayDrawn();
    const resizes = sentOf("resize").length;
    rerender(view({ client, blocked: true }, handle));
    const terminal = terminals.at(-1)!;

    act(() => {
      handle.current!.send("a");
      terminal.keyHandler!(keyEvent("a"));
      terminal.emitData("a");
    });
    expect(sentOf("write")).toEqual([]);
    expect(sentOf("resize")).toHaveLength(resizes);

    act(() => void terminal.emitData("\x1b[I"));
    expect(sentOf("write")).toEqual([{ type: "write", sessionId: "s1", data: "\x1b[I" }]);
  });

  it("does not take the size when opened, until it is claimed", () => {
    const { client, deliver, sentOf } = fakeClient();
    const handle = createRef<TerminalViewHandle>();
    render(view({ client, blocked: true }, handle));
    attached(deliver, "desktop");
    expect(sentOf("resize")).toEqual([]);
    act(() => handle.current!.claim());
    expect(sentOf("resize")).toEqual([RESIZE]);
  });

  it("does not take the size when the window is resized on a PC", () => {
    vi.useFakeTimers();
    try {
      const { client, deliver, sentOf } = fakeClient();
      render(view({ client, blocked: true, variant: "desk" }));
      attached(deliver, "desktop");
      act(() => void window.dispatchEvent(new Event("resize")));
      act(() => void vi.advanceTimersByTime(1_000));
      expect(sentOf("resize")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
