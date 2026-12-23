import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Ellipsis, Mail, PanelLeftClose, PanelLeftOpen, Plus, Waypoints } from "lucide-react";
import type { RemoteSessionSummary, RemoteShelf, SizeOwner } from "@shared/remote-types";
import { sameController, type HumanController } from "@shared/session-control";
import { ControlBand } from "../../ControlBand";
import { NEW_ROOM } from "../../orchestra/compose-store";
import { MobileAssistants } from "../assistants/MobileAssistants";
import { MAILBOX_OFF, useAssistantFeed } from "../assistants/use-assistant-feed";
import { useAssistantPages } from "../assistants/use-assistant-pages";
import { useMailSender } from "../assistants/use-mail-sender";
import { BottomSheet } from "../BottomSheet";
import { RemoteRoot, type RemoteConnection } from "../core/RemoteRoot";
import type { SizeMode, TerminalGrid } from "../core/size-policy";
import { startSize } from "../core/start-size";
import { TerminalView, type TerminalViewHandle } from "../core/TerminalView";
import { MobileFlowView } from "../flow/MobileFlowView";
import { CONNECTION_LABEL, HostMenu } from "../HostMenu";
import { listOrder, SessionList } from "../list/SessionList";
import { NewSessionForm } from "../NewSessionForm";
import { loadPhoneNumber, loadPhonePref, savePhoneNumber, savePhonePref } from "../phone-prefs";
import { awaitingCount, nextAwaiting } from "../session-list-model";
import { SessionMenu } from "../SessionMenu";
import { useModalFocus } from "../use-modal-focus";
import { useOverlayEntry } from "../use-session-drawer";
import { useSessionViewing } from "../use-session-viewing";
import { BottomBar } from "./BottomBar";
import { ComposerPanel } from "./ComposerPanel";
import { usePhoneHistory } from "./phone-history";
import { clampFontIndex, PHONE_FONT_INDEX, PHONE_FONT_SIZES, pinchFontIndex } from "./pinch";
import { useKeyboardOpen } from "./use-keyboard-open";
import "./phone.css";

/**
 * 목록을 왼쪽 레일로 늘 옆에 둘 폭. 폴드를 펴면(932px) 레일, 접으면(475px) 목록과 세션 화면을 오간다.
 * 폰 앱이 따로 갖는다 — wide-layout의 미디어 쿼리는 옛 화면과 함께 없어졌다.
 */
export const RAIL_QUERY = "(min-width: 600px)";
/** 폰 터미널 줄 높이 — 옛 폰 화면과 같은 1. 글자 크기는 핀치·세션 메뉴로 바꾼다(기본 12px, pinch.ts). */
const PHONE_LINE_HEIGHT = 1;
/** 크기를 쥔 쪽이 호스트 메인 창이면 이 값이다(size-arbiter). */
const HOST_OWNER = "desktop";
/** 목록의 "5분" 같은 마지막 활동 시각을 이 간격으로 다시 센다. */
const CLOCK_MS = 30_000;

/**
 * 폰 앱: 아래 막대 하나, 목록 하나(첫 화면·서랍·레일), 터미널 하나. [embed]면 네이티브 앱이 끼워 넣은 것이라
 * 목록 없이 해시의 세션 터미널만 그리고, 그 세션이 사라지면 셸에 화면을 돌려준다(leaveTerminal).
 */
export default function PhoneApp({ embed = false }: { embed?: boolean } = {}) {
  return <RemoteRoot>{(connection) => <Phone connection={connection} embed={embed} />}</RemoteRoot>;
}

/**
 * 새 세션 터미널이 설 자리. 세션 화면과 같은 틀(본문 → 터미널 자리 → 터미널 상자, 아래 막대)을 보이지 않게
 * 앱에 잠깐 놓고 터미널 상자를 잰다. phone.css가 본문을 좁은 화면이면 목록과 같은 칸에, 레일이면 본문 칸에
 * 세우므로 그 상자가 곧 새 터미널의 자리다 — 막대 높이나 여백을 숫자로 따로 두지 않는다.
 */
function measureTerminalSlot(app: HTMLElement): { width: number; height: number } | null {
  const probe = document.createElement("div");
  probe.className = "p-main p-probe";
  probe.setAttribute("aria-hidden", "true");
  const slot = probe.appendChild(document.createElement("div"));
  slot.className = "p-terminal";
  const view = slot.appendChild(document.createElement("div"));
  view.className = "t-view t-phone";
  const host = view.appendChild(document.createElement("div"));
  host.className = "t-host";
  probe.appendChild(document.createElement("div")).className = "p-bar";
  app.appendChild(probe);
  const box = host.getBoundingClientRect();
  probe.remove();
  return box.width > 0 && box.height > 0 ? { width: box.width, height: box.height } : null;
}

function useMediaMatch(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** 서랍으로 열린 동안만 포커스를 목록 안에 가둔다. 목록 요소는 서랍이 아닐 때도 같은 것이라 훅을 따로 단다. */
function DrawerFocus({ panel, onClose }: { panel: RefObject<HTMLElement>; onClose(): void }) {
  useModalFocus(panel, onClose);
  return null;
}

function Phone({ connection, embed }: { connection: RemoteConnection; embed: boolean }) {
  const { client, bridge, sessions, state } = connection;
  // 끼워 넣은 터미널은 폴드를 펴도 목록을 옆에 세우지 않는다 — 목록은 네이티브 화면에 있다.
  const wide = useMediaMatch(RAIL_QUERY);
  const rail = wide && !embed;
  const narrow = !rail;
  const { openId, showSession, showList } = usePhoneHistory(rail);
  const drawer = useOverlayEntry("drawer");
  const composer = useOverlayEntry("composer");
  const menu = useOverlayEntry("session-menu");
  const hostMenu = useOverlayEntry("host-menu");
  const newSheet = useOverlayEntry("new-session");
  const flow = useOverlayEntry("flow");
  const pages = useAssistantPages();
  const online = state === "open";
  // 비서 우편함을 꺼 둔 호스트는 구독을 거절한다. 보기를 열어 둔 채 다시 붙었는데 꺼져 있으면 묻지 않는다.
  const assistantFeed = useAssistantFeed(client, pages.page !== null && online && connection.assistantsCapable);
  const mailbox = online && !connection.assistantsCapable ? MAILBOX_OFF : assistantFeed.snapshot;
  const mailSender = useMailSender(client, assistantFeed.ready ? (assistantFeed.snapshot?.run ?? null) : null, (key) => {
    if (key === NEW_ROOM && pages.page === "compose") pages.back();
  });
  const [railCollapsed, setRailCollapsed] = useState(() => loadPhonePref("railCollapsed"));
  const [pinned, setPinned] = useState(() => loadPhonePref("keepHostSize"));
  const [fontIndex, setFontIndex] = useState(() => clampFontIndex(loadPhoneNumber("fontIndex", PHONE_FONT_INDEX)));
  const fontSize = PHONE_FONT_SIZES[fontIndex];
  const keyboardOpen = useKeyboardOpen();
  const [waitingOnly, setWaitingOnly] = useState(false);
  // 크기 상태와 "그렸음"은 그 값을 알린 세션의 것이다 — 세션을 바꾼 첫 화면에서 앞 세션의 값을 쓰지 않게.
  const [size, setSize] = useState<{ sessionId: string; mode: SizeMode; owner: SizeOwner | null } | null>(null);
  const [readyId, setReadyId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const terminalRef = useRef<TerminalViewHandle>(null);
  const appRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  /** 지금 터미널이 마지막으로 잰 격자. 새 세션을 이 화면에 맞는 크기로 띄운다. */
  const measuredRef = useRef<TerminalGrid | null>(null);
  /** 핀치를 시작할 때의 글자 단계와 손가락 사이 거리. */
  const pinchRef = useRef<{ index: number; distance: number } | null>(null);
  /** 핀치 중에는 글자만 바로 바꾸고 PTY 크기는 손가락을 뗄 때 한 번만 보낸다. */
  const [pinching, setPinching] = useState(false);

  const openSession = sessions.find((session) => session.id === openId) ?? null;
  const viewOnly = connection.role === "view";
  const self: HumanController = { kind: "remote", deviceId: connection.pairing.deviceId };
  const control = openSession?.control ?? null;
  /** 이 화면의 입력이 들어가지 않는다 — 다른 쪽이 제어 중이거나 보기 전용 기기다. */
  const blocked = viewOnly || (control !== null && !sameController(control, self));
  // 보기만 하는 기기는 크기를 가져가지 않는다.
  const keepsHostSize = pinned || viewOnly;
  // "대기 N"은 목록에 보이는 순서를 따른다(숨김 제외).
  const order = listOrder(sessions);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const visible = order.map((id) => byId.get(id)).filter((session): session is RemoteSessionSummary => !!session);
  const waiting = awaitingCount(visible, openId);
  const waitingAll = awaitingCount(visible, null);
  const sizeNow =
    size && size.sessionId === openId ? size : { mode: keepsHostSize ? ("pinned" as const) : ("own" as const), owner: null };
  /** 좁은 화면에서 세션 위로 덮는 목록. 세션이 없으면 목록이 첫 화면이라 서랍이 아니다. */
  const drawerShown = narrow && drawer.isOpen && openSession !== null;
  const collapsed = rail && railCollapsed;
  /**
   * 입력 패널이나 키보드가 떠 있는 동안 터미널은 재지 않는다 — 가린 높이로 PTY를 줄이지 않게. 핀치 중에도
   * 얼린다 — 단계마다 크기를 보내 TUI가 거듭 다시 그리지 않게, 손가락을 뗄 때 한 번만 보낸다.
   */
  const frozen = composer.isOpen || keyboardOpen || pinching;
  const openKey = openSession?.id ?? null;

  useSessionViewing(client, bridge, openSession, state === "open" && openId !== null && readyId === openId, drawerShown, connection.seenCapable);

  /**
   * 세션 항목을 바꾸거나 떠나기 전에 그 위에 쌓인 오버레이 항목부터 걷는다 — 남겨 두면 해시가 위 항목에만
   * 바뀌어, 다음 뒤로가기가 앞(지워진) 세션으로 돌아간다. 맨 위부터 닫는다: 맨 위가 아닌 항목의 close는
   * 숨기기만 하고 뒤로 가지 않기 때문이다. 쌓이는 순서는 세션 → 서랍 또는 입력 패널 → 시트(세션 메뉴·
   * 호스트 메뉴·새 세션·흐름·비서 보기 중 하나)다. 비서 보기는 쓰기나 방이나 읽기를 그 위에 더 쌓고, 읽기는 방 위에도 선다. 서랍 위에는 아무것도 서지 않고(목록 머리 단추는 서랍부터 닫는다),
   * 서랍과 입력 패널은 함께 서지 않는다(☰는 패널부터 닫는다).
   */
  const afterOverlays = (next: () => void) =>
    pages.closeAll(() =>
      flow.close(() => menu.close(() => hostMenu.close(() => newSheet.close(() => composer.close(() => drawer.close(next)))))),
    );
  const open = (sessionId: string) => {
    if (sessionId !== openId) afterOverlays(() => showSession(sessionId));
    else drawer.close();
  };
  /** 열어 둔 세션이 지워졌다(다른 기기·호스트에서). 거절 알림 없이 목록으로, 끼워 넣었으면 네이티브 화면으로 돌아간다. */
  const leave = () => afterOverlays(embed ? () => bridge?.leaveTerminal?.() : showList);

  // 클라이언트에 건 처리기는 한 번만 달고, 최신 상태는 여기서 읽는다.
  const latest = useRef({ openId, open, leave });
  latest.current = { openId, open, leave };

  // 지워졌다는 알림, 또는 다시 붙어 받은 목록에 없으면 떠난다. 목록은 늘 전체를 싣는다 — 알림 링크가
  // 없는 세션을 가리킨 경우(첫 목록)도 여기서 목록으로 돌아가 해시와 세션 항목을 걷는다.
  useEffect(
    () =>
      client.onMessage((message) => {
        const current = latest.current.openId;
        if (!current) return;
        const gone =
          (message.type === "removed" && message.sessionId === current) ||
          (message.type === "sessions" && !message.sessions.some((session) => session.id === current));
        if (gone) latest.current.leave();
      }),
    [client],
  );

  // 이 화면이 만들거나 다시 시작한 세션을 연다.
  useEffect(() => connection.onStarted((sessionId) => latest.current.open(sessionId)), [connection.onStarted]);

  // 폴드를 펴 목록이 옆에 서면 서랍은 필요 없다.
  useEffect(() => {
    if (rail && drawer.isOpen) drawer.close();
  }, [rail, drawer.isOpen, drawer.close]);

  // 새 세션 시트나 입력 패널을 연 채 보기 전용이 되면 닫는다. 쌓인 순서대로 시트부터.
  useEffect(() => {
    if (viewOnly) newSheet.close(() => composer.close());
  }, [viewOnly, newSheet.close, composer.close]);

  // 잰 격자는 그것을 잰 터미널과 배치에서만 맞다 — 터미널이 닫히거나(세션을 바꾸거나 떠남) 접고 펴면 버린다.
  // 남은 터미널은 새 자리에서 다시 재어 알린다. 정리(cleanup)는 새 터미널이 처음 재기 전에 돈다.
  useEffect(
    () => () => {
      measuredRef.current = null;
    },
    [openKey, rail],
  );

  // 서랍이 덮은 동안 뒤의 세션 화면은 누를 수도, 포커스를 받을 수도 없다.
  useEffect(() => {
    if (mainRef.current) mainRef.current.inert = drawerShown;
  }, [drawerShown]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  /** 목록 머리줄의 버튼 — 서랍에서 눌렀으면 서랍을 먼저 닫는다. */
  const fromList = (next: () => void) => (drawer.isOpen ? drawer.close(next) : next());
  const openNewSession = () =>
    fromList(() => {
      connection.requestCatalog();
      newSheet.open();
    });
  const startNewSession = (projectId: string, kind: string) => {
    // 보이는 터미널이 잰 격자가 있으면 그것을, 없으면 새 터미널이 설 자리를 DOM에서 재어 어림한다.
    const measured = measuredRef.current;
    const area = measured || !appRef.current ? null : measureTerminalSlot(appRef.current);
    const grid = startSize({ measured, area, fontSize, lineHeight: PHONE_LINE_HEIGHT });
    // 시트를 먼저 닫는다 — 닫는 뒤로가기가 새 세션 화면 항목을 지우지 않게.
    newSheet.close(() => client.send({ type: "create", projectId, kind, ...(grid ?? {}) }));
  };
  const jumpToWaiting = () => {
    const next = nextAwaiting(visible, openId);
    if (next) open(next.id);
  };
  const toggleRail = () => {
    savePhonePref("railCollapsed", !railCollapsed);
    setRailCollapsed(!railCollapsed);
  };
  const keepHost = (on: boolean) => {
    savePhonePref("keepHostSize", on);
    setPinned(on);
  };
  const changeFont = (index: number) => {
    const next = clampFontIndex(index);
    savePhoneNumber("fontIndex", next);
    setFontIndex(next);
  };
  /** 두 손가락 핀치: 움직이는 동안 글자 크기를 바로 바꿔 보여 주고(측정은 얼림), 손가락을 떼면 기억한다. */
  const pinchFont = (phase: "start" | "move" | "end", distance: number) => {
    if (phase === "start") {
      pinchRef.current = { index: fontIndex, distance };
      setPinching(true);
      return;
    }
    const start = pinchRef.current;
    if (!start) return;
    const next = pinchFontIndex(start.index, start.distance, distance);
    if (phase === "move") {
      setFontIndex(next);
      return;
    }
    pinchRef.current = null;
    changeFont(next);
    setPinching(false);
  };

  const connectionText = CONNECTION_LABEL[state];
  const sizeNotice =
    openSession && sizeNow.mode === "yielded"
      ? sizeNow.owner === HOST_OWNER
        ? "호스트가 크기 사용 중 — 누르면 가져옴"
        : "다른 기기가 크기 사용 중 — 누르면 가져옴"
      : null;

  return (
    <>
      <div
        ref={appRef}
        className={collapsed ? "p-app p-list-collapsed" : "p-app"}
        data-layout={rail ? "rail" : "narrow"}
        data-drawer={drawerShown ? "open" : undefined}
      >
        {embed ? null : (
        <aside className="p-list" hidden={narrow && openSession !== null && !drawerShown}>
          <div
            className="p-list-panel"
            ref={panelRef}
            role={drawerShown ? "dialog" : undefined}
            aria-modal={drawerShown ? true : undefined}
            aria-label={drawerShown ? "세션 서랍" : undefined}
          >
            {/* 레일(216px)에서는 호스트 이름 자리를 남긴다: 연결 상태는 점(title)만, "대기 N"은 숫자만, 아이콘은 좁게. */}
            <header className="p-list-head">
              <span className={`m-conn m-conn-${state}`} title={connectionText ?? "연결됨"} aria-hidden="true" />
              <h1 className="p-host" title={connection.pairing.hostName}>
                {connection.pairing.hostName}
              </h1>
              {connectionText && !rail ? <span className="p-conn-text">{connectionText}</span> : null}
              {waitingAll > 0 || waitingOnly ? (
                <button
                  type="button"
                  className="p-waiting"
                  aria-label={`대기 ${waitingAll}개만 보기`}
                  aria-pressed={waitingOnly}
                  title={rail ? `대기 ${waitingAll}` : undefined}
                  onClick={() => setWaitingOnly(!waitingOnly)}
                >
                  {rail ? waitingAll : `대기 ${waitingAll}`}
                </button>
              ) : null}
              {viewOnly ? null : (
                <button
                  type="button"
                  className="p-icon"
                  aria-label="새 세션"
                  aria-haspopup="dialog"
                  disabled={state !== "open"}
                  onClick={openNewSession}
                >
                  <Plus size={16} aria-hidden="true" />
                </button>
              )}
              {connection.flowCapable ? (
                <button type="button" className="p-icon" aria-label="흐름 보기" aria-haspopup="dialog" onClick={() => fromList(flow.open)}>
                  <Waypoints size={16} aria-hidden="true" />
                </button>
              ) : null}
              {connection.assistantsCapable ? (
                <button type="button" className="p-icon" aria-label="비서" aria-haspopup="dialog" onClick={() => fromList(pages.open)}>
                  <Mail size={16} aria-hidden="true" />
                </button>
              ) : null}
              <button type="button" className="p-icon" aria-label="호스트 메뉴" aria-haspopup="dialog" onClick={() => fromList(hostMenu.open)}>
                <Ellipsis size={16} aria-hidden="true" />
              </button>
              {rail ? (
                <button
                  type="button"
                  className="p-icon p-rail-toggle"
                  aria-label={collapsed ? "목록 펼치기" : "목록 접기"}
                  aria-pressed={collapsed}
                  onClick={toggleRail}
                >
                  {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
                </button>
              ) : null}
            </header>
            <SessionList
              variant={rail ? "rail" : "phone"}
              hostId={connection.hostId}
              sessions={sessions}
              activeId={openSession?.id ?? null}
              waitingOnly={waitingOnly}
              now={now}
              onSelect={open}
              // 레일(216px)에서는 숨기기 단추가 이름 자리를 먹는다 — 넓게 펼친 목록에서만 둔다.
              onMoveShelf={
                rail || viewOnly
                  ? undefined
                  : (sessionId: string, shelf: RemoteShelf) => client.send({ type: "shelf", sessionId, shelf })
              }
            />
          </div>
          {drawerShown ? (
            <button type="button" className="p-backdrop" aria-label="서랍 닫기" tabIndex={-1} onClick={() => drawer.close()} />
          ) : null}
          {drawerShown ? <DrawerFocus panel={panelRef} onClose={() => drawer.close()} /> : null}
        </aside>
        )}
        <main className="p-main" ref={mainRef} hidden={narrow && openSession === null && !embed}>
          {/* 터미널은 이 한 자리에만 둔다 — 접기·펴기·서랍·레일 접기로는 다시 만들지 않는다. */}
          {/* --p-row: 터미널 한 줄 높이 — 위에 뜨는 안내 줄이 그보다 많이 가리지 않게. */}
          <div className="p-terminal" style={{ "--p-row": `${fontSize * PHONE_LINE_HEIGHT}px` } as CSSProperties}>
            {openSession ? (
              <TerminalView
                key={openSession.id}
                ref={terminalRef}
                client={client}
                session={openSession}
                deviceId={connection.pairing.deviceId}
                variant="phone"
                fontSize={fontSize}
                lineHeight={PHONE_LINE_HEIGHT}
                pinned={keepsHostSize}
                frozen={frozen}
                blocked={blocked}
                onPinch={pinchFont}
                onMode={(mode, owner) => setSize({ sessionId: openSession.id, mode, owner })}
                onMeasured={(grid) => {
                  measuredRef.current = grid;
                }}
                onReady={(ready) => {
                  const sessionId = openSession.id;
                  setReadyId((current) => (ready ? sessionId : current === sessionId ? null : current));
                }}
              />
            ) : (
              <p className="p-empty">
                {embed || (viewOnly && sessions.length === 0)
                  ? "세션이 없습니다"
                  : sessions.length === 0
                  ? "세션이 없습니다 — 목록 위의 +로 새 세션을 시작하세요"
                  : collapsed
                    ? "목록을 펼쳐 세션을 고르세요"
                    : "왼쪽 목록에서 세션을 고르세요"}
              </p>
            )}
            {/* 좁은 화면에서 세션이 없으면 본문이 숨으니, 이 줄은 세션 화면과 레일에서 보인다. */}
            {connectionText ? (
              <p className="p-line p-conn-line">{connectionText}</p>
            ) : openSession && blocked ? (
              // 크기도 함께 가져오므로 크기 안내 대신 이 띠만 둔다.
              <ControlBand
                holder={control}
                self={self}
                viewOnly={viewOnly}
                onClaim={() => {
                  client.send({ type: "claim-control", sessionId: openSession.id });
                  terminalRef.current?.claim();
                }}
              />
            ) : sizeNotice ? (
              <button type="button" className="p-line p-size-notice" onClick={() => terminalRef.current?.claim()}>
                {sizeNotice}
              </button>
            ) : null}
          </div>
          {openSession && composer.isOpen && !viewOnly ? (
            <ComposerPanel
              disabled={blocked}
              onSend={(data) => terminalRef.current?.send(data)}
              onClose={() => composer.close()}
            />
          ) : null}
          {openSession ? (
            <BottomBar
              session={openSession}
              // 눌러도 들어가지 않는 승인 키는 두지 않는다.
              approval={openSession.status === "awaiting-approval" && !blocked}
              showDrawerButton={narrow && !embed}
              // 끼워 넣은 터미널은 다른 세션으로 건너뛰지 않는다 — 고르는 일은 네이티브 화면이 한다.
              waiting={embed ? 0 : waiting}
              composerOpen={composer.isOpen}
              onDrawer={() => composer.close(drawer.open)}
              onJumpWaiting={jumpToWaiting}
              onToggleComposer={viewOnly ? undefined : () => (composer.isOpen ? composer.close() : composer.open())}
              onMenu={menu.open}
              onKey={(data) => terminalRef.current?.send(data)}
            />
          ) : null}
        </main>
      </div>
      {/* 연결 상태를 알리는 곳은 이 하나다 — 보이는 글은 목록 머리(좁은 화면)와 터미널 위 얇은 줄이 맡는다. */}
      <p className="p-sr" role="status">
        {connectionText}
      </p>
      {connection.refusal ? (
        <div className="p-toast" role="alert">
          <span className="p-toast-text">{connection.refusal}</span>
          <button type="button" className="p-toast-close" onClick={connection.clearRefusal}>
            닫기
          </button>
        </div>
      ) : null}
      {flow.isOpen && connection.flowCapable ? (
        <MobileFlowView client={client} onClose={() => flow.close()} onOpenSession={(sessionId) => flow.close(() => open(sessionId))} />
      ) : null}
      {pages.page !== null ? (
        <MobileAssistants
          snapshot={mailbox}
          ready={assistantFeed.ready}
          readOnly={viewOnly}
          reconnecting={!online}
          now={now}
          page={pages.page}
          room={pages.room}
          send={mailSender.send}
          noticeOf={mailSender.noticeOf}
          onCompose={pages.openCompose}
          onOpenRoom={pages.openRoom}
          onOpenMail={pages.openMail}
          onBack={pages.back}
        />
      ) : null}
      {menu.isOpen && openSession ? (
        <SessionMenu
          session={openSession}
          mode={sizeNow.mode}
          viewOnly={viewOnly}
          onKeepHost={keepHost}
          fontSize={fontSize}
          onFont={(step) => changeFont(fontIndex + step)}
          canShrink={fontIndex > 0}
          canGrow={fontIndex < PHONE_FONT_SIZES.length - 1}
          onRename={(name) => client.send({ type: "rename", sessionId: openSession.id, name })}
          onStop={() => menu.close(() => client.send({ type: "stop", sessionId: openSession.id }))}
          onResume={() => menu.close(() => client.send({ type: "resume", sessionId: openSession.id }))}
          onRemove={() => menu.close(() => client.send({ type: "remove", sessionId: openSession.id }))}
          onClose={() => menu.close()}
        />
      ) : null}
      {hostMenu.isOpen ? (
        <HostMenu
          hostName={connection.pairing.hostName}
          connection={state}
          leaveLabel={bridge ? connection.leaveLabel : undefined}
          onLeave={() => hostMenu.close(connection.leave)}
          onClose={() => hostMenu.close()}
        />
      ) : null}
      {newSheet.isOpen && !viewOnly ? (
        <BottomSheet label="새 세션" onClose={() => newSheet.close()}>
          <NewSessionForm variant="sheet" catalog={connection.catalog} onStart={startNewSession} onCancel={() => newSheet.close()} />
        </BottomSheet>
      ) : null}
    </>
  );
}
