import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { isHumanTerminalInput } from "@shared/human-input";
import type { RemoteSessionSummary, SizeOwner } from "@shared/remote-types";
import { DEFAULT_SETTINGS } from "@shared/settings-types";
import { splitReplay } from "@shared/terminal-replay";
import { terminalMinimumContrast, terminalTheme } from "../../terminal-themes";
import { currentTheme, useResolvedTheme } from "../../theme";
import type { RemoteClient } from "../remote-client";
import { clipboardKeyAction, createReplayGate } from "../terminal-input";
import { planTouchScroll, shouldSendWheel } from "../touch-scroll";
import { parseOsc52 } from "./osc52";
import { createSizePolicy, type SizeMode, type SizePolicy, type TerminalGrid } from "./size-policy";
import { createFitScheduler, type FitScheduler } from "./terminal-fit";
import "./terminal-view.css";

export interface TerminalViewHandle {
  focus(): void;
  claim(): void;
  /** 입력창·빠른 키·승인 키 — 먼저 claim하고 보낸다 */
  send(data: string): void;
  findNext(term: string): boolean;
  findPrevious(term: string): boolean;
  clearSearch(): void;
}

export interface TerminalViewProps {
  client: RemoteClient;
  session: RemoteSessionSummary;
  deviceId: string;
  variant: "desk" | "phone";
  fontSize: number;
  lineHeight: number;
  /** 호스트 크기 유지 — 크기를 보내지 않고 PTY 크기로 그린다. */
  pinned: boolean;
  /** 입력 패널·키보드가 떠 있는 동안 측정을 멈춘다. */
  frozen?: boolean;
  /** 다른 쪽이 제어 중이거나 보기 전용이다. 사람 입력을 보내지 않고 크기도 가져오지 않는다(handle.claim은 된다). */
  blocked?: boolean;
  autoFocus?: boolean;
  /** 크기 상태나 크기를 쥔 쪽(마지막 attached·size의 sizeOwner, 아직 모르면 null)이 바뀔 때마다. */
  onMode?(mode: SizeMode, owner: SizeOwner | null): void;
  /** 이 자리에 들어가는 격자를 잴 때마다 — 새 세션을 그 크기로 띄우려고. */
  onMeasured?(size: TerminalGrid): void;
  onReady?(ready: boolean): void;
  /** 폰: 두 손가락 핀치(손가락 사이 거리, px). 이 동안은 스크롤하지 않는다. 단계 계산은 쓰는 쪽이 한다. */
  onPinch?(phase: "start" | "move" | "end", distance: number): void;
  /** PC: 이 화면에서 조작한 프로그램이 글을 클립보드에 넣어 달라고 했다(OSC 52). */
  onProgramCopy?(text: string): void;
}

const FONT_FAMILY = 'ui-monospace, "Cascadia Mono", Menlo, "DejaVu Sans Mono", monospace';
/** 혼자 눌러서는 입력이 아닌 수식 키. */
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);
/** IME 전환 키(한/영·한자·가나) — 입력기 상태만 바꾸고 PTY에는 아무것도 보내지 않는다. */
const IME_TOGGLE_KEYS = new Set(["Lang1", "Lang2", "HangulMode", "HanjaMode", "KanaMode"]);
/**
 * 입력기가 먹은 키는 key가 "Process"다. 한글을 치는 동안의 글자 키도 그렇다 — 그건 입력이라 가져온다.
 * 전환 키 자리(code)일 때만 전환으로 본다(오른쪽 Alt·Ctrl이 한/영·한자인 배열 포함).
 */
const IME_TOGGLE_CODES = new Set(["Lang1", "Lang2", "KanaMode", "AltRight", "ControlRight"]);

/**
 * 이 keydown이 크기를 가져오는 계기인지. 키 입력은 계기지만 PTY에 아무것도 보내지 않는 키는 아니다:
 * 수식 키만 누른 것, Shift+PageUp·PageDown(xterm이 스크롤백만 넘긴다), IME 전환 키.
 */
function claimsSize(event: KeyboardEvent): boolean {
  if (MODIFIER_KEYS.has(event.key) || IME_TOGGLE_KEYS.has(event.key)) return false;
  if (event.key === "Process" && IME_TOGGLE_CODES.has(event.code)) return false;
  if (event.shiftKey && (event.key === "PageUp" || event.key === "PageDown")) return false;
  return true;
}
/** 누르고 뗀 사이에 이보다 많이(px) 움직였으면 누르기가 아니라 끌기다(스크롤·선택). */
const TAP_SLOP_PX = 6;
/** 프로그램의 복사 요청은 이 화면이 마지막으로 입력을 보낸 뒤 이 시간 안에 온 것만 받는다. */
const PROGRAM_COPY_WINDOW_MS = 5_000;

/**
 * 세션 하나를 그리는 xterm. 배치(PC 한 칸, 폰 화면)와 무관하다 — 터미널은 연결·세션·기기·변형이 바뀔
 * 때만 다시 만들고, 글자 크기·테마·크기 유지·측정 동결은 같은 터미널에 반영한다.
 *
 * 크기는 size-policy가 정한다. 열면 own(재서 보낸다), 다른 쪽이 가져가면 yielded(PTY 크기로 그리고 자른다),
 * 크기 유지면 pinned(PTY 크기로 그리고 가로 스크롤). yielded에서 다시 가져오는 계기는 키 입력, 선택 없는
 * 누르기, PC 창 크기 변경, handle.claim·send다. 측정 신호는 terminal-fit 한 줄로 모은다.
 */
export const TerminalView = forwardRef<TerminalViewHandle, TerminalViewProps>(function TerminalView(
  { client, session, deviceId, variant, fontSize, lineHeight, pinned, frozen = false, blocked = false, autoFocus = false, onMode, onMeasured, onReady, onPinch, onProgramCopy },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const policyRef = useRef<SizePolicy | null>(null);
  const schedulerRef = useRef<FitScheduler | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const reattachRef = useRef<(() => void) | null>(null);
  // 터미널을 만드는 effect는 아래 값을 의존성으로 두지 않는다 — 바뀔 때 터미널을 다시 만들지 않으려고.
  // 콜백과 처음 값은 여기서 최신으로 읽고, 바뀐 값은 따로 둔 effect가 터미널·정책에 반영한다.
  const latest = useRef({ fontSize, lineHeight, pinned, frozen, blocked, autoFocus, onMode, onMeasured, onReady, onPinch, onProgramCopy });
  latest.current = { fontSize, lineHeight, pinned, frozen, blocked, autoFocus, onMode, onMeasured, onReady, onPinch, onProgramCopy };
  const [mode, setMode] = useState<SizeMode>(pinned ? "pinned" : "own");
  const resolvedTheme = useResolvedTheme();
  const running = session.status !== "exited" && session.status !== "error";
  const wasRunning = useRef(running);

  // 끝났던 세션이 다시 돌기 시작했다 — 이 화면에서든, 다른 기기에서든, 호스트에서든. 새 프로세스의
  // 출력은 sequence를 처음부터 세므로, 문을 비우고 새로 붙어야 이전 번호에 밀려 버려지지 않는다.
  // 재시작을 요청한 연결에만 오는 started가 아니라 목록의 상태를 신호로 쓰는 이유다.
  useEffect(() => {
    if (running && !wasRunning.current) reattachRef.current?.();
    wasRunning.current = running;
  }, [running]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const sessionId = session.id;
    const initial = latest.current;
    const desk = variant === "desk";
    let live = true;
    let attachment = 0;
    const notReady = () => {
      attachment++;
      latest.current.onReady?.(false);
    };
    notReady();

    const terminal = new Terminal({
      fontSize: initial.fontSize,
      lineHeight: initial.lineHeight,
      fontFamily: FONT_FAMILY,
      scrollback: DEFAULT_SETTINGS.terminal.scrollback,
      // 폰은 손가락으로 스크롤한다(touch-scroll) — FitAddon이 스크롤바 자리로 14px를 빼서 오른쪽이 비지
      // 않게 얇은 위치 표시만 남긴다.
      ...(desk ? {} : { overviewRuler: { width: 4 } }),
      scrollOnEraseInDisplay: true,
      cursorBlink: false,
      theme: terminalTheme(currentTheme()),
      minimumContrastRatio: terminalMinimumContrast(currentTheme()),
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    if (desk) {
      const search = new SearchAddon();
      terminal.loadAddon(search);
      searchRef.current = search;
    }
    terminal.open(host);
    terminalRef.current = terminal;

    // 로컬 격자. own이면 보내는 크기를, 아니면 서버가 알린 PTY 크기를 따른다. replay 중에는 replay의 옛
    // 크기들을 차례로 거치므로, 바뀐 크기는 기억만 했다가 replay 끝에서 맞춘다.
    let replaying = false;
    let grid: { cols: number | null; rows: number | null } = { cols: null, rows: null };
    const applySize = (cols: number | null, rows: number | null) => {
      if (cols !== null && rows !== null && (terminal.cols !== cols || terminal.rows !== rows)) terminal.resize(cols, rows);
    };
    const showGrid = (cols: number | null, rows: number | null) => {
      grid = { cols, rows };
      if (!replaying) applySize(cols, rows);
    };

    const propose = (): TerminalGrid | null => {
      const dims = fit.proposeDimensions();
      return dims && dims.cols >= 2 && dims.rows >= 1 ? { cols: dims.cols, rows: dims.rows } : null;
    };
    let measured: TerminalGrid | null = null;
    const report = () => {
      // 얼린 동안 줄어든 자리(키보드가 가린 높이)는 새 세션 크기로 알리지 않는다.
      if (latest.current.frozen) return;
      const size = propose();
      if (!size || (measured && measured.cols === size.cols && measured.rows === size.rows)) return;
      measured = size;
      latest.current.onMeasured?.(size);
    };

    let owner: SizeOwner | null = null;
    let reported: { mode: SizeMode; owner: SizeOwner | null } | null = null;
    const policy = createSizePolicy({
      deviceId,
      pinned: initial.pinned,
      measure: propose,
      blocked: () => latest.current.blocked,
      resize: ({ cols, rows }) => {
        showGrid(cols, rows);
        client.send({ type: "resize", sessionId, cols, rows });
      },
      release: () => client.send({ type: "releaseSize", sessionId }),
      onChange: () => notify(),
    });
    const notify = () => {
      const now = policy.mode();
      setMode(now);
      if (reported && reported.mode === now && reported.owner === owner) return;
      reported = { mode: now, owner };
      latest.current.onMode?.(now, owner);
    };
    policy.setFrozen(initial.frozen);
    policyRef.current = policy;
    notify();
    const claimIfYielded = () => {
      if (policy.mode() === "yielded" && !latest.current.blocked) policy.claim();
    };

    // 측정 신호(영역·글자 크기·화면 배율)는 한 묶음에 한 번 돈다. PC 창 크기 변경은 사용자가 바꾼 것이라
    // 그 묶음을 가져오기로 돌린다 — 같은 묶음의 영역 변화와 합쳐 한 번만 보낸다.
    let claimOnFit = false;
    const scheduler = createFitScheduler({
      target: host,
      run: () => {
        report();
        const claim = claimOnFit && !latest.current.blocked;
        claimOnFit = false;
        if (claim) policy.claim();
        else policy.areaChanged();
      },
    });
    schedulerRef.current = scheduler;
    report();
    const onWindowResize = () => {
      claimOnFit = true;
      scheduler.schedule();
    };
    if (desk) window.addEventListener("resize", onWindowResize);

    // 키 입력이 가져오기의 계기다. onData는 자동 응답·마우스 보고도 실어 나르므로 계기가 아니다. 키 처리기는
    // xterm이 키를 바이트로 바꾸기 전에 불리므로 resize가 입력보다 먼저 간다.
    terminal.attachCustomKeyEventHandler((event) => {
      // PC 키보드에서만 복사·붙여넣기 키를 가로챈다. 폰의 키 처리는 전과 같다.
      const action = desk ? clipboardKeyAction(event, terminal.hasSelection()) : null;
      // 복사는 PTY에 아무것도 보내지 않고, 크기가 바뀌면 고른 것이 지워진다 — 가져오지 않는다.
      if (event.type === "keydown" && claimsSize(event) && action !== "copy" && action !== "swallow") {
        claimIfYielded();
      }
      if (action === null) return true;
      // 붙여넣기는 xterm이 키를 먹지 않게만 한다 — 브라우저의 paste 이벤트가 xterm에 닿아 처리된다.
      if (action === "paste") return false;
      event.preventDefault();
      // copy 이벤트는 xterm이 받아 선택 영역을 클립보드에 넣는다. http 출처라 navigator.clipboard는 없다.
      if (action === "copy" && event.type === "keydown") document.execCommand("copy");
      return false;
    });

    // 선택 없이 누르고 뗀 것(클릭·탭)도 계기다. 글을 고른 끝의 클릭, 끌기(스크롤), 두 손가락 동작은 아니다.
    const presses = new Map<number, { x: number; y: number }>();
    let multiPointer = false;
    const onPointerDown = (event: PointerEvent) => {
      // 새 누르기의 첫 포인터면 밖에서 떼어 남은 기록을 지운다.
      if (event.isPrimary !== false) {
        presses.clear();
        multiPointer = false;
      }
      presses.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (presses.size > 1) multiPointer = true;
    };
    const endPress = (event: PointerEvent) => {
      const start = presses.get(event.pointerId);
      presses.delete(event.pointerId);
      const gesture = multiPointer;
      if (presses.size === 0) multiPointer = false;
      return start && !gesture ? start : null;
    };
    const onPointerUp = (event: PointerEvent) => {
      const start = endPress(event);
      if (!start || event.button > 0) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_SLOP_PX) return;
      if (!terminal.hasSelection()) claimIfYielded();
    };
    const onPointerCancel = (event: PointerEvent) => void endPress(event);
    host.addEventListener("pointerdown", onPointerDown);
    host.addEventListener("pointerup", onPointerUp);
    host.addEventListener("pointercancel", onPointerCancel);

    const writeOutput = (data: string) => {
      if (data) terminal.write(data);
    };
    const gate = createReplayGate(writeOutput, (replay) => {
      replaying = true;
      const revision = attachment;
      const current = () => live && revision === attachment;
      for (const step of splitReplay(replay)) {
        if (step.type === "data") writeOutput(step.data);
        else terminal.write("", () => {
          if (current()) terminal.resize(step.cols, step.rows);
        });
      }
      // This barrier precedes gate.pending and subsequent live data. The current PTY dimensions
      // can have changed while its old frames were parsing, so restore the latest size here.
      terminal.write("", () => {
        if (!current()) return;
        replaying = false;
        applySize(grid.cols, grid.rows);
        requestAnimationFrame(() => {
          if (!current()) return;
          // 호스트 크기 유지는 넘친 틀을 스크롤한다(terminal-view.css). PTY가 칸보다 높으면 처음 열 때 맨
          // 위에 서서 프롬프트(폰이면 승인 질문)가 아래로 가려진다 — 그린 뒤 맨 아래로 내린다.
          if (policy.mode() === "pinned") host.scrollTop = host.scrollHeight;
          latest.current.onReady?.(true);
        });
      });
    });

    const offMessage = client.onMessage((message) => {
      if (!("sessionId" in message) || message.sessionId !== sessionId) return;
      if (message.type === "attached") {
        attachment++;
        const revision = attachment;
        terminal.write("", () => {
          if (live && revision === attachment) terminal.reset();
        });
        terminal.options.scrollback = message.scrollback ?? DEFAULT_SETTINGS.terminal.scrollback;
        grid = { cols: message.cols, rows: message.rows };
        owner = message.sizeOwner;
        gate.attached(message.replay, message.sequence);
        // replay를 건 뒤에 정한다 — own이면 지금 보내는 크기가 replay 끝의 격자가 된다.
        policy.attached(message.sizeOwner);
        notify();
        // 붙은 직후에도 한 번 더 잰다(그사이 글꼴이 늦게 와 자리가 달라졌을 수 있다).
        scheduler.schedule();
      } else if (message.type === "data") {
        gate.data(message.data, message.sequence);
      } else if (message.type === "size") {
        owner = message.sizeOwner;
        policy.owner(message.sizeOwner);
        showGrid(message.cols, message.rows);
        notify();
      }
    });
    const attach = () => {
      gate.reset();
      client.send({ type: "attach", sessionId });
    };
    reattachRef.current = () => {
      notReady();
      attach();
    };
    const offState = client.onState((state) => {
      notReady();
      if (state === "open") attach();
    });
    client.send({ type: "attach", sessionId });
    // 재생(지난 출력)을 그리는 동안 xterm이 내는 바이트는 그 안의 질의(DA·색·커서 위치)에 대한 자동 응답이다.
    // 질의한 프로그램은 이미 답을 받았으므로 보내지 않는다 — 보내면 지금 도는 셸·CLI의 입력에 섞인다. 재생은
    // 세션을 열 때마다 하므로(원격 PC는 세션을 바꿀 때마다) 매번 끼어든다. 막 연 그 짧은 사이의 키 입력도 버린다.
    let lastInputAt: number | null = null;
    const input = terminal.onData((data) => {
      if (replaying) return;
      if (latest.current.blocked && isHumanTerminalInput(data)) return;
      lastInputAt = Date.now();
      client.send({ type: "write", sessionId, data });
    });
    // 마우스를 직접 받는 프로그램(Claude Code 전체 화면) 위에서는 xterm이 글을 고르지 않는다. 프로그램이 끌기를
    // 받아 스스로 고르고, 놓으면 그 글을 OSC 52로 내보낸다. 재생에 섞인 지난 요청은 버린다 — 세션을 열기만 해도
    // 클립보드가 바뀐다. 같은 세션을 보는 다른 화면의 복사도 받지 않으려고 방금 입력을 보낸 화면만 받는다.
    // onData에는 자동 응답도 섞이므로 사람의 조작인지까지 엄밀히 가리지는 않는다. 크기를 누가 쥐었는지는 보지
    // 않는다 — 끌기는 크기를 가져오지 않는다.
    const programCopy = desk
      ? terminal.parser.registerOscHandler(52, (data) => {
          if (replaying || lastInputAt === null || Date.now() - lastInputAt > PROGRAM_COPY_WINDOW_MS) return true;
          const text = parseOsc52(data);
          if (text !== null) latest.current.onProgramCopy?.(text);
          return true;
        })
      : null;
    if (initial.autoFocus) terminal.focus();

    // 폰: xterm은 손가락 드래그를 스크롤백 이동으로 바꾸지 않는다. 세로 드래그는 여기서 받아, 넘친 틀과
    // 스크롤백 사이에 나눠 쓴다. 가로 드래그는 틀의 기본 스크롤에 맡긴다. 손가락 두 개면 스크롤하지 않고
    // 핀치로 넘긴다 — 손가락을 다 떼기 전에는 한 손가락이 남아도 스크롤로 돌아가지 않는다.
    let touchStart: { x: number; y: number } | null = null;
    let touchAxis: "x" | "y" | null = null;
    let lastTouchY = 0;
    let touchCarry = 0;
    /** 핀치 중이면 두 손가락 사이의 마지막 거리. */
    let pinch: number | null = null;
    const spread = (touches: TouchList) =>
      Math.hypot(touches[0]!.clientX - touches[1]!.clientX, touches[0]!.clientY - touches[1]!.clientY);
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        touchStart = null;
        if (event.touches.length === 2 && pinch === null && latest.current.onPinch) {
          pinch = spread(event.touches);
          latest.current.onPinch("start", pinch);
        }
        return;
      }
      const touch = event.touches[0]!;
      touchStart = { x: touch.clientX, y: touch.clientY };
      lastTouchY = touch.clientY;
      touchAxis = null;
      touchCarry = 0;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (pinch !== null && event.touches.length >= 2) {
        // 브라우저 확대·스크롤 대신 글자 크기다.
        event.preventDefault();
        pinch = spread(event.touches);
        latest.current.onPinch?.("move", pinch);
        return;
      }
      if (!touchStart || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      if (touchAxis === null) {
        const dx = Math.abs(touch.clientX - touchStart.x);
        const dy = Math.abs(touch.clientY - touchStart.y);
        if (dx < 6 && dy < 6) return;
        touchAxis = dy >= dx ? "y" : "x";
      }
      if (touchAxis !== "y") return;
      event.preventDefault();
      const dy = touch.clientY - lastTouchY;
      lastTouchY = touch.clientY;
      const screen = host.querySelector<HTMLElement>(".xterm-screen");
      const cellHeight = screen && terminal.rows > 0 ? screen.clientHeight / terminal.rows : 16;
      const buffer = terminal.buffer.active;
      // claude 같은 전체 화면 앱은 스크롤백이 없고 휠 입력으로 스스로 스크롤한다.
      const fullScreen = shouldSendWheel(buffer.type, terminal.modes?.mouseTrackingMode ?? "none");
      const step = planTouchScroll(
        {
          containerTop: host.scrollTop,
          containerMax: host.scrollHeight - host.clientHeight,
          viewportY: buffer.viewportY,
          baseY: buffer.baseY,
          unbounded: fullScreen,
        },
        dy,
        cellHeight,
        touchCarry,
      );
      if (step.containerDelta !== 0) host.scrollTop += step.containerDelta;
      if (step.lines !== 0) {
        if (fullScreen && screen) sendWheel(screen, step.lines, cellHeight);
        else terminal.scrollLines(step.lines);
      }
      touchCarry = step.remainder;
    };
    // 휠을 xterm에 넘기면 앱이 켠 마우스 방식(SGR 등)에 맞춰 PTY로 보낸다 — PC에서 휠을 굴린 것과 같다.
    const sendWheel = (target: HTMLElement, steps: number, cellHeight: number) => {
      const rect = target.getBoundingClientRect();
      for (let index = 0; index < Math.abs(steps); index += 1) {
        target.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: Math.sign(steps) * cellHeight,
            deltaMode: WheelEvent.DOM_DELTA_PIXEL,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      touchStart = null;
      if (pinch !== null && event.touches.length < 2) {
        const distance = pinch;
        pinch = null;
        latest.current.onPinch?.("end", distance);
      }
    };
    if (!desk) {
      host.addEventListener("touchstart", onTouchStart, { passive: true });
      host.addEventListener("touchmove", onTouchMove, { passive: false });
      host.addEventListener("touchend", onTouchEnd);
      host.addEventListener("touchcancel", onTouchEnd);
    }

    return () => {
      offMessage();
      offState();
      input.dispose();
      programCopy?.dispose();
      reattachRef.current = null;
      scheduler.dispose();
      schedulerRef.current = null;
      policyRef.current = null;
      searchRef.current = null;
      window.removeEventListener("resize", onWindowResize);
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("pointerup", onPointerUp);
      host.removeEventListener("pointercancel", onPointerCancel);
      host.removeEventListener("touchstart", onTouchStart);
      host.removeEventListener("touchmove", onTouchMove);
      host.removeEventListener("touchend", onTouchEnd);
      host.removeEventListener("touchcancel", onTouchEnd);
      // 핀치 중에 닫히면 끝을 알린다 — 쓰는 쪽이 핀치 상태(측정 동결)에 갇히지 않게.
      if (pinch !== null) latest.current.onPinch?.("end", pinch);
      // 떠날 때: 폰은 쥐고 있던 크기를 PC에 돌려준다 — 폰 폭으로 줄어든 채 남지 않게. PC는 세션을 바꿔도
      // 크기를 쥔 채 떼어 낸다(창을 닫으면 호스트가 돌려준다). 양보한 화면은 그냥 뗀다.
      const own = policy.mode() === "own";
      if (own && !desk) client.send({ type: "releaseSize", sessionId });
      client.send(own && desk ? { type: "detach", sessionId, keepSize: true } : { type: "detach", sessionId });
      live = false;
      notReady();
      terminal.dispose();
      terminalRef.current = null;
    };
  }, [client, session.id, deviceId, variant]);

  // 호스트 창과 같은 규칙 — 라이트에서만 흰 트루컬러 글자를 진하게 끌어올리고, 터미널은 다시 만들지 않는다.
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.theme = terminalTheme(resolvedTheme);
    terminal.options.minimumContrastRatio = terminalMinimumContrast(resolvedTheme);
  }, [resolvedTheme]);

  // 글자 크기·줄 높이가 바뀌면 같은 자리에 들어가는 격자가 달라진다 — 같은 터미널에 반영하고 다시 잰다.
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    let changed = false;
    if (terminal.options.fontSize !== fontSize) {
      terminal.options.fontSize = fontSize;
      changed = true;
    }
    if (terminal.options.lineHeight !== lineHeight) {
      terminal.options.lineHeight = lineHeight;
      changed = true;
    }
    if (changed) schedulerRef.current?.schedule();
  }, [fontSize, lineHeight]);

  useEffect(() => {
    const policy = policyRef.current;
    if (policy && pinned !== (policy.mode() === "pinned")) policy.pin(pinned);
  }, [pinned]);

  useEffect(() => {
    policyRef.current?.setFrozen(frozen);
    // 얼린 동안 건너뛴 측정(핀치로 바뀐 글자 등)을 풀자마자 한 번 더 재어 알린다 — 자리가 그대로여도.
    if (!frozen) schedulerRef.current?.schedule();
  }, [frozen]);

  // 막힌 동안 건너뛴 영역 변화를 풀린 뒤에 맞춘다(내가 크기를 쥔 경우만 보낸다).
  useEffect(() => {
    if (!blocked) schedulerRef.current?.schedule();
  }, [blocked]);

  useEffect(() => {
    if (autoFocus) terminalRef.current?.focus();
  }, [autoFocus]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => terminalRef.current?.focus(),
      claim: () => policyRef.current?.claim(),
      send: (data: string) => {
        if (latest.current.blocked) return;
        const policy = policyRef.current;
        if (policy?.mode() === "yielded") policy.claim();
        client.send({ type: "write", sessionId: session.id, data });
      },
      findNext: (term: string) => searchRef.current?.findNext(term) ?? false,
      findPrevious: (term: string) => searchRef.current?.findPrevious(term) ?? false,
      clearSearch: () => {
        searchRef.current?.clearDecorations();
        terminalRef.current?.clearSelection();
      },
    }),
    [client, session.id],
  );

  const className = [
    "t-view",
    `t-${variant}`,
    mode === "yielded" ? "t-yielded" : "",
    mode === "pinned" ? "t-pinned" : "",
    frozen ? "t-frozen" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={className} role="region" aria-label={`${session.label} 터미널`}>
      <div className="t-host" ref={hostRef} />
    </div>
  );
});
