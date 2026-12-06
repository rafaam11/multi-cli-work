import { useEffect, useRef, useState, type RefObject } from "react";
import { Ellipsis, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import type { RemoteSessionSummary, RemoteShelf, SizeOwner } from "@shared/remote-types";
import { BottomSheet } from "../BottomSheet";
import { RemoteRoot, type RemoteConnection } from "../core/RemoteRoot";
import type { SizeMode, TerminalGrid } from "../core/size-policy";
import { startSize } from "../core/start-size";
import { TerminalView, type TerminalViewHandle } from "../core/TerminalView";
import { CONNECTION_LABEL, HostMenu } from "../HostMenu";
import { listOrder, SessionList } from "../list/SessionList";
import { NewSessionForm } from "../NewSessionForm";
import { loadPhonePref, savePhonePref } from "../phone-prefs";
import { awaitingCount, nextAwaiting } from "../session-list-model";
import { SessionMenu } from "../SessionMenu";
import { useModalFocus } from "../use-modal-focus";
import { useOverlayEntry } from "../use-session-drawer";
import { useSessionViewing } from "../use-session-viewing";
import { BottomBar } from "./BottomBar";
import { usePhoneHistory } from "./phone-history";
import "./phone.css";

/**
 * 목록을 왼쪽 레일로 늘 옆에 둘 폭. 폴드를 펴면(932px) 레일, 접으면(475px) 목록과 세션 화면을 오간다.
 * 폰 앱이 따로 갖는다 — wide-layout의 미디어 쿼리는 옛 화면과 함께 없어진다.
 */
export const RAIL_QUERY = "(min-width: 600px)";
/** 폰 터미널 글자 — 옛 폰 화면과 같은 11px·줄 높이 1. */
const PHONE_FONT_SIZE = 11;
const PHONE_LINE_HEIGHT = 1;
/** 아래 막대 높이(phone.css --phone-bar)와 터미널 상자의 위·왼쪽 여백(terminal-view.css .t-host). 새 세션 어림에 쓴다. */
const BAR_PX = 28;
const HOST_INSET_TOP = 2;
const HOST_INSET_LEFT = 4;
/** 크기를 쥔 쪽이 호스트 메인 창이면 이 값이다(size-arbiter). */
const HOST_OWNER = "desktop";
/** 목록의 "5분" 같은 마지막 활동 시각을 이 간격으로 다시 센다. */
const CLOCK_MS = 30_000;

/** 폰 앱: 아래 막대 하나, 목록 하나(첫 화면·서랍·레일), 터미널 하나. */
export default function PhoneApp() {
  return <RemoteRoot>{(connection) => <Phone connection={connection} />}</RemoteRoot>;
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

function Phone({ connection }: { connection: RemoteConnection }) {
  const { client, bridge, sessions, state } = connection;
  const rail = useMediaMatch(RAIL_QUERY);
  const narrow = !rail;
  const { openId, showSession, showList } = usePhoneHistory(rail);
  const drawer = useOverlayEntry("drawer");
  const composer = useOverlayEntry("composer");
  const menu = useOverlayEntry("session-menu");
  const hostMenu = useOverlayEntry("host-menu");
  const newSheet = useOverlayEntry("new-session");
  const [railCollapsed, setRailCollapsed] = useState(() => loadPhonePref("railCollapsed"));
  const [pinned, setPinned] = useState(() => loadPhonePref("keepHostSize"));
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

  const openSession = sessions.find((session) => session.id === openId) ?? null;
  // "대기 N"은 목록에 보이는 순서를 따른다(숨김 제외).
  const order = listOrder(sessions);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const visible = order.map((id) => byId.get(id)).filter((session): session is RemoteSessionSummary => !!session);
  const waiting = awaitingCount(visible, openId);
  const waitingAll = awaitingCount(visible, null);
  const sizeNow =
    size && size.sessionId === openId ? size : { mode: pinned ? ("pinned" as const) : ("own" as const), owner: null };
  /** 좁은 화면에서 세션 위로 덮는 목록. 세션이 없으면 목록이 첫 화면이라 서랍이 아니다. */
  const drawerShown = narrow && drawer.isOpen && openSession !== null;
  const collapsed = rail && railCollapsed;

  useSessionViewing(client, bridge, openSession, state === "open" && openId !== null && readyId === openId, drawerShown, connection.seenCapable);

  /**
   * 세션 항목을 바꾸거나 떠나기 전에 그 위에 쌓인 서랍·입력 패널·세션 메뉴 항목부터 걷는다 — 남겨 두면
   * 해시가 위 항목에만 바뀌어, 다음 뒤로가기가 앞 세션으로 돌아간다.
   */
  const afterOverlays = (next: () => void) => drawer.close(() => composer.close(() => menu.close(next)));
  const open = (sessionId: string) => {
    if (sessionId !== openId) afterOverlays(() => showSession(sessionId));
    else drawer.close();
  };
  /** 열어 둔 세션이 지워졌다(다른 기기·호스트에서). 거절 알림 없이 목록으로 돌아간다. */
  const leave = () => afterOverlays(showList);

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
  /** 새 세션 터미널이 들어갈 자리: 본문에서 아래 막대를 뺀 곳. 목록만 보이는 좁은 화면은 앱 전체에서 막대를 뺀다. */
  const startArea = () => {
    const mainBox = mainRef.current?.getBoundingClientRect();
    const box = mainBox && mainBox.width > 0 ? mainBox : appRef.current?.getBoundingClientRect();
    if (!box || box.width <= HOST_INSET_LEFT || box.height <= BAR_PX + HOST_INSET_TOP) return null;
    return { width: box.width - HOST_INSET_LEFT, height: box.height - BAR_PX - HOST_INSET_TOP };
  };
  const startNewSession = (projectId: string, kind: string, worktreeId: string | null) => {
    const grid = startSize({ measured: measuredRef.current, area: startArea(), fontSize: PHONE_FONT_SIZE, lineHeight: PHONE_LINE_HEIGHT });
    // 시트를 먼저 닫는다 — 닫는 뒤로가기가 새 세션 화면 항목을 지우지 않게.
    newSheet.close(() => client.send({ type: "create", projectId, kind, ...(worktreeId ? { worktreeId } : {}), ...(grid ?? {}) }));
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
        <aside className="p-list" hidden={narrow && openSession !== null && !drawerShown}>
          <div
            className="p-list-panel"
            ref={panelRef}
            role={drawerShown ? "dialog" : undefined}
            aria-modal={drawerShown ? true : undefined}
            aria-label={drawerShown ? "세션 서랍" : undefined}
          >
            <header className="p-list-head">
              <span className={`m-conn m-conn-${state}`} aria-hidden="true" />
              <h1 className="p-host" title={connection.pairing.hostName}>
                {connection.pairing.hostName}
              </h1>
              {connectionText ? (
                <span className="p-conn-text" role="status">
                  {connectionText}
                </span>
              ) : null}
              {waitingAll > 0 || waitingOnly ? (
                <button
                  type="button"
                  className="p-waiting"
                  aria-label={`대기 ${waitingAll}개만 보기`}
                  aria-pressed={waitingOnly}
                  onClick={() => setWaitingOnly(!waitingOnly)}
                >
                  대기 {waitingAll}
                </button>
              ) : null}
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
              // 레일(190px)에서는 숨기기 단추가 이름 자리를 먹는다 — 넓게 펼친 목록에서만 둔다.
              onMoveShelf={rail ? undefined : (sessionId: string, shelf: RemoteShelf) => client.send({ type: "shelf", sessionId, shelf })}
            />
          </div>
          {drawerShown ? (
            <button type="button" className="p-backdrop" aria-label="서랍 닫기" tabIndex={-1} onClick={() => drawer.close()} />
          ) : null}
          {drawerShown ? <DrawerFocus panel={panelRef} onClose={() => drawer.close()} /> : null}
        </aside>
        <main className="p-main" ref={mainRef} hidden={narrow && openSession === null}>
          {/* 터미널은 이 한 자리에만 둔다 — 접기·펴기·서랍·레일 접기로는 다시 만들지 않는다. */}
          <div className="p-terminal">
            {openSession ? (
              <TerminalView
                key={openSession.id}
                ref={terminalRef}
                client={client}
                session={openSession}
                deviceId={connection.pairing.deviceId}
                variant="phone"
                fontSize={PHONE_FONT_SIZE}
                lineHeight={PHONE_LINE_HEIGHT}
                pinned={pinned}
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
                {sessions.length === 0
                  ? "세션이 없습니다 — 목록 위의 +로 새 세션을 시작하세요"
                  : collapsed
                    ? "목록을 펼쳐 세션을 고르세요"
                    : "왼쪽 목록에서 세션을 고르세요"}
              </p>
            )}
            {openSession && connectionText ? (
              <p className="p-line p-conn-line" role="status">
                {connectionText}
              </p>
            ) : sizeNotice ? (
              <button type="button" className="p-line p-size-notice" onClick={() => terminalRef.current?.claim()}>
                {sizeNotice}
              </button>
            ) : null}
          </div>
          {openSession ? (
            <BottomBar
              session={openSession}
              approval={openSession.status === "awaiting-approval"}
              showDrawerButton={narrow}
              waiting={waiting}
              composerOpen={composer.isOpen}
              onDrawer={() => composer.close(drawer.open)}
              onJumpWaiting={jumpToWaiting}
              onToggleComposer={() => (composer.isOpen ? composer.close() : composer.open())}
              onMenu={menu.open}
              onKey={(data) => terminalRef.current?.send(data)}
            />
          ) : null}
        </main>
      </div>
      {connection.refusal ? (
        <div className="p-toast" role="alert">
          <span className="p-toast-text">{connection.refusal}</span>
          <button type="button" className="p-toast-close" onClick={connection.clearRefusal}>
            닫기
          </button>
        </div>
      ) : null}
      {menu.isOpen && openSession ? (
        <SessionMenu
          session={openSession}
          mode={sizeNow.mode}
          onKeepHost={keepHost}
          fontSize={PHONE_FONT_SIZE}
          onFont={() => undefined}
          canShrink={false}
          canGrow={false}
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
      {newSheet.isOpen ? (
        <BottomSheet label="새 세션" onClose={() => newSheet.close()}>
          <NewSessionForm variant="sheet" catalog={connection.catalog} onStart={startNewSession} onCancel={() => newSheet.close()} />
        </BottomSheet>
      ) : null}
    </>
  );
}
