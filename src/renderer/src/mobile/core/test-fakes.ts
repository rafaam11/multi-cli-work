/**
 * 원격 터미널 테스트용 가짜. xterm은 jsdom에서 그려지지 않는다 — 화면이 터미널에 무엇을 붙이는지만 본다.
 * 쓰는 쪽: `vi.mock("@xterm/xterm", () => import("./test-fakes").then((m) => m.xtermModule))`.
 * 이 파일은 "@xterm/*"를 값으로 import하지 않는다(가짜가 자기 자신을 부르게 된다).
 */
import { vi } from "vitest";
import type { RemoteClientMessage, RemoteServerMessage, RemoteSessionSummary } from "@shared/remote-types";
import type { RemoteClient, RemoteClientState } from "../remote-client";

type KeyHandler = (event: KeyboardEvent) => boolean;
type DataListener = (data: string) => void;
type OscHandler = (data: string) => boolean | Promise<boolean>;

/**
 * 쓰기·크기 바꾸기의 순서를 적는다. hold가 true면 write 콜백(파싱)을 callbacks에 모아 두었다가 테스트가
 * 직접 부른다 — 진짜 xterm처럼 write는 나중에 파싱된다.
 */
export const xtermHarness = {
  events: [] as string[],
  callbacks: [] as Array<() => void>,
  hold: false,
  /** hasSelection()이 돌려줄 값. */
  selection: false,
  focus: vi.fn(),
};

/** 만들어진 터미널 전부. 마지막 것이 지금 화면의 터미널이다. */
export const terminals: FakeTerminal[] = [];

/** FitAddon.proposeDimensions()가 돌려줄 크기. undefined면 잴 수 없음. */
export const fitHarness = {
  proposal: { cols: 100, rows: 30 } as { cols: number; rows: number } | undefined,
};

/** SearchAddon이 받은 찾기("next:abc"·"prev:abc"·"clear"). */
export const searchHarness = {
  calls: [] as string[],
  result: true,
};

export function resetFakes(): void {
  xtermHarness.events.length = 0;
  xtermHarness.callbacks.length = 0;
  xtermHarness.hold = false;
  xtermHarness.selection = false;
  xtermHarness.focus.mockClear();
  terminals.length = 0;
  fitHarness.proposal = { cols: 100, rows: 30 };
  searchHarness.calls.length = 0;
  searchHarness.result = true;
}

export class FakeTerminal {
  options: Record<string, unknown> = {};
  cols = 80;
  rows = 24;
  buffer = { active: { type: "normal", viewportY: 0, baseY: 0 } };
  modes = { mouseTrackingMode: "none" };
  element: HTMLElement | undefined;
  /** attachCustomKeyEventHandler로 받은 키 처리기. */
  keyHandler: KeyHandler | null = null;
  /** onData로 받은 콜백 — xterm이 PTY로 보낼 바이트를 내는 곳. */
  readonly dataListeners = new Set<DataListener>();
  /** parser.registerOscHandler로 받은 처리기. 키는 OSC 번호다. */
  readonly oscHandlers = new Map<number, OscHandler>();
  readonly parser = {
    registerOscHandler: (ident: number, handler: OscHandler): { dispose(): void } => {
      this.oscHandlers.set(ident, handler);
      return { dispose: () => this.oscHandlers.delete(ident) };
    },
  };
  readonly addons: unknown[] = [];
  disposed = false;

  constructor(options: Record<string, unknown> = {}) {
    this.options = { ...options };
    terminals.push(this);
  }

  loadAddon(addon: unknown): void {
    this.addons.push(addon);
  }
  open(parent: HTMLElement): void {
    const element = document.createElement("div");
    element.className = "xterm";
    parent.appendChild(element);
    this.element = element;
  }
  focus(): void {
    xtermHarness.focus();
  }
  reset(): void {}
  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    xtermHarness.events.push(`resize:${cols}x${rows}`);
  }
  write(data: string, callback?: () => void): void {
    const parse = () => {
      if (data) xtermHarness.events.push(`write:${this.cols}x${this.rows}:${data}`);
      callback?.();
    };
    if (xtermHarness.hold) xtermHarness.callbacks.push(parse);
    else queueMicrotask(parse);
  }
  scrollLines(): void {}
  clearSelection(): void {}
  dispose(): void {
    this.disposed = true;
  }
  hasSelection(): boolean {
    return xtermHarness.selection;
  }
  onData(listener: DataListener): { dispose(): void } {
    this.dataListeners.add(listener);
    return { dispose: () => this.dataListeners.delete(listener) };
  }
  onResize(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  attachCustomKeyEventHandler(handler: KeyHandler): void {
    this.keyHandler = handler;
  }

  /** xterm이 onData로 바이트를 낸 것처럼 — 키 입력, 자동 응답, 마우스 보고. */
  emitData(data: string): void {
    for (const listener of this.dataListeners) listener(data);
  }

  /** xterm이 출력에서 OSC 문자열을 파싱한 것처럼. 맡은 처리기가 없으면 아무 일도 없다. */
  emitOsc(ident: number, data: string): void {
    this.oscHandlers.get(ident)?.(data);
  }
}

export class FakeFitAddon {
  activate(): void {}
  dispose(): void {}
  proposeDimensions(): { cols: number; rows: number } | undefined {
    return fitHarness.proposal ? { ...fitHarness.proposal } : undefined;
  }
}

export class FakeSearchAddon {
  activate(): void {}
  dispose(): void {}
  findNext(term: string): boolean {
    searchHarness.calls.push(`next:${term}`);
    return searchHarness.result;
  }
  findPrevious(term: string): boolean {
    searchHarness.calls.push(`prev:${term}`);
    return searchHarness.result;
  }
  clearDecorations(): void {
    searchHarness.calls.push("clear");
  }
}

export const xtermModule = { Terminal: FakeTerminal };
export const fitModule = { FitAddon: FakeFitAddon };
export const searchModule = { SearchAddon: FakeSearchAddon };

/** keydown 같은 키 이벤트 하나. 키 처리기에 바로 넣는다. */
export function keyEvent(
  key: string,
  init: Partial<Pick<KeyboardEvent, "type" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">> = {},
): KeyboardEvent {
  return {
    type: "keydown",
    key,
    code: "",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault: () => undefined,
    ...init,
  } as unknown as KeyboardEvent;
}

/** 앱 테스트의 가짜 소켓에서 여기서 쓰는 부분. */
interface HubSocket {
  sent: Array<{ type: string; [key: string]: unknown }>;
  receive(message: unknown): void;
}

/**
 * 다시 붙은 화면에 진짜 hub(remote-session-hub.ts)가 답하는 그대로 답한다: welcome, 전체 목록, 그리고
 * 화면이 welcome을 받자마자 다시 보낸 attach에 — 호스트에 없는(떨어져 있는 동안 지워진) 세션이면
 * removed. 있는 세션의 attached는 테스트가 따로 보낸다. 소켓은 이미 열려(onopen) hello를 보낸 뒤다.
 */
export function answerReconnect(socket: HubSocket, welcome: unknown, host: RemoteSessionSummary[]): void {
  const from = socket.sent.length;
  socket.receive(welcome);
  const attaches = socket.sent.slice(from).filter((message) => message.type === "attach");
  socket.receive({ type: "sessions", sessions: host });
  for (const { sessionId } of attaches) {
    if (!host.some((session) => session.id === sessionId)) socket.receive({ type: "removed", sessionId });
  }
}

export function fakeClient() {
  const listeners = new Set<(message: RemoteServerMessage) => void>();
  const stateListeners = new Set<(state: RemoteClientState) => void>();
  const send = vi.fn((_message: RemoteClientMessage) => true);
  let current: RemoteClientState = "open";
  const client = {
    state: () => current,
    onMessage: (listener: (message: RemoteServerMessage) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onState: (listener: (state: RemoteClientState) => void) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    send,
  } as unknown as RemoteClient;
  const deliver = (message: RemoteServerMessage) => listeners.forEach((listener) => listener(message));
  const changeState = (state: RemoteClientState) => {
    current = state;
    stateListeners.forEach((listener) => listener(state));
  };
  const sent = () => send.mock.calls.map(([message]) => message);
  const sentOf = (type: string) => sent().filter((message) => message.type === type);
  return { client, send, deliver, changeState, sent, sentOf };
}
