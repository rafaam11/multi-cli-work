import { useEffect, useRef, useState } from "react";
import type { RemoteSessionSummary, RemoteShelf, SizeOwner } from "@shared/remote-types";
import { sameController, type HumanController } from "@shared/session-control";
import { ControlBand } from "../../ControlBand";
import { RemoteRoot, type RemoteConnection } from "../core/RemoteRoot";
import type { SizeMode, TerminalGrid } from "../core/size-policy";
import { startSize } from "../core/start-size";
import { TerminalView, type TerminalViewHandle } from "../core/TerminalView";
import { copyText } from "../copy-text";
import { MobileFlowView } from "../flow/MobileFlowView";
import { listOrder, SessionList, useFolderCollapse } from "../list/SessionList";
import { awaitingCount, nextAwaiting } from "../session-list-model";
import { useSessionViewing } from "../use-session-viewing";
import { sessionHash, sessionIdFromHash } from "../wide-layout";
import { DeskHeader } from "./DeskHeader";
import { DESK_LINE_HEIGHT, loadDeskPrefs, saveDeskPref, stepDeskFont, type DeskPrefs } from "./desk-prefs";
import { NewSessionDialog } from "./NewSessionDialog";
import { PaneHeader } from "./PaneHeader";
import { SearchBar } from "./SearchBar";
import { deskShortcut, type DeskCommand } from "./shortcuts";
import "./desk.css";

/** 목록의 "5분" 같은 마지막 활동 시각을 이 간격으로 다시 센다. */
const CLOCK_MS = 30_000;

/** 원격 PC 창: 머리줄, 촘촘한 세션 목록, 터미널 하나. 입력창과 빠른 키 줄은 없다. */
export default function DeskApp() {
  return <RemoteRoot>{(connection) => <Desk connection={connection} />}</RemoteRoot>;
}

function listUrl(): string {
  return window.location.pathname + window.location.search;
}

/**
 * 새 세션 터미널이 설 자리. 세션 칸과 같은 틀(칸 머리줄 → 터미널 자리 → 터미널 상자)을 칸 안에 보이지 않게
 * 잠깐 세우고 터미널 상자를 잰다 — 머리줄 높이나 여백을 숫자로 따로 두지 않는다(폰 앱의 같은 이름 함수와
 * 같은 방법). 찾기 줄은 터미널 위에 떠서 자리를 줄이지 않으므로 넣지 않는다.
 */
function measureTerminalSlot(main: HTMLElement): { width: number; height: number } | null {
  const probe = document.createElement("div");
  probe.className = "d-probe";
  probe.setAttribute("aria-hidden", "true");
  probe.appendChild(document.createElement("div")).className = "d-pane-head";
  const slot = probe.appendChild(document.createElement("div"));
  slot.className = "d-terminal";
  const view = slot.appendChild(document.createElement("div"));
  view.className = "t-view t-desk";
  const host = view.appendChild(document.createElement("div"));
  host.className = "t-host";
  main.appendChild(probe);
  const box = host.getBoundingClientRect();
  probe.remove();
  return box.width > 0 && box.height > 0 ? { width: box.width, height: box.height } : null;
}

function Desk({ connection }: { connection: RemoteConnection }) {
  const { client, bridge, sessions, state } = connection;
  const [prefs, setPrefs] = useState<DeskPrefs>(loadDeskPrefs);
  const [openId, setOpenIdState] = useState<string | null>(() => sessionIdFromHash(window.location.hash));
  /**
   * 열어 둔 세션 id를 바로 읽는 곳. 소켓 메시지는 그려지기 전에 잇달아 올 수 있다(다시 붙으면 목록 다음에
   * 지워졌다는 알림) — 앞 메시지로 비운 칸을 뒤 메시지가 옛 id로 다시 옮기지 않게.
   */
  const openRef = useRef(openId);
  const setOpenId = (sessionId: string | null) => {
    openRef.current = sessionId;
    setOpenIdState(sessionId);
  };
  // 크기 상태와 "그렸음"은 그 값을 알린 세션의 것이다. 세션을 바꾼 첫 화면에서 앞 세션의 값을 쓰지 않게
  // (앞 세션의 ready로 새 세션을 본 것으로 치지 않게) 세션 id를 함께 둔다.
  const [size, setSize] = useState<{ sessionId: string; mode: SizeMode; owner: SizeOwner | null } | null>(null);
  const [readyId, setReadyId] = useState<string | null>(null);
  /** 찾기 줄. 열려 있으면 Ctrl+F를 누른 횟수(입력 칸으로 돌아가는 신호), 닫혀 있으면 null. */
  const [searchRequest, setSearchRequest] = useState<number | null>(null);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [flowOpen, setFlowOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const terminalRef = useRef<TerminalViewHandle>(null);
  const mainRef = useRef<HTMLElement>(null);
  /** 지금 터미널이 마지막으로 잰 격자. 새 세션을 이 창에 맞는 크기로 띄운다. */
  const measuredRef = useRef<TerminalGrid | null>(null);

  const openSession = sessions.find((session) => session.id === openId) ?? null;
  const viewOnly = connection.role === "view";
  const self: HumanController = { kind: "remote", deviceId: connection.pairing.deviceId };
  const control = openSession?.control ?? null;
  /** 이 창의 입력이 들어가지 않는다 — 다른 쪽이 제어 중이거나 보기 전용 기기다. */
  const blocked = viewOnly || (control !== null && !sameController(control, self));
  // 보기만 하는 기기는 크기를 가져가지 않는다.
  const pinned = prefs.pinned || viewOnly;
  /** 목록의 폴더 접힘 — 목록과 단축키가 같이 본다. */
  const folders = useFolderCollapse(connection.hostId);
  // "대기 N"과 지워진 세션의 다음 세션은 목록 순서를 따른다(숨김 제외).
  const order = listOrder(sessions);
  // Ctrl+Tab·Ctrl+숫자는 지금 보이는 행만 센다 — 접힌 폴더 안의 세션으로 건너뛰지 않는다.
  const shortcutOrder = listOrder(sessions, folders.collapsed);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const visible = order.map((id) => byId.get(id)).filter((session): session is RemoteSessionSummary => !!session);
  const waiting = awaitingCount(visible, openId);

  const paneSize =
    size && size.sessionId === openId ? size : { mode: pinned ? ("pinned" as const) : ("own" as const), owner: null };

  useSessionViewing(client, bridge, openSession, state === "open" && openId !== null && readyId === openId, false, connection.seenCapable);

  const setPref = <K extends keyof DeskPrefs>(key: K, value: DeskPrefs[K]) => {
    saveDeskPref(key, value);
    setPrefs((current) => ({ ...current, [key]: value }));
  };

  /** 세션을 바꾼다. 목록이 늘 옆에 있으니 history를 쌓지 않고 해시만 바꾼다. */
  const show = (sessionId: string | null) => {
    window.history.replaceState(window.history.state, "", sessionId ? sessionHash(sessionId) : listUrl());
    setOpenId(sessionId);
    if (!sessionId) setSearchRequest(null);
  };

  const focusTerminal = () => terminalRef.current?.focus();
  const copyFromProgram = (text: string) => {
    if (bridge?.copyText) {
      bridge.copyText(text);
      return;
    }
    // 옛 버전 셸에는 이 기능이 없다 — 페이지 안에서 복사하고, 그때 빼앗긴 포커스를 터미널로 되돌린다.
    copyText(text);
    focusTerminal();
  };

  const run = (command: DeskCommand) => {
    switch (command.type) {
      case "next":
      case "previous": {
        if (shortcutOrder.length === 0) return;
        const step = command.type === "next" ? 1 : -1;
        const at = openId ? shortcutOrder.indexOf(openId) : -1;
        // 숨긴 세션이나 접힌 폴더 안의 세션(보이는 순서 밖)에서는 처음이나 끝으로 간다.
        if (at < 0) show(step === 1 ? shortcutOrder[0]! : shortcutOrder[shortcutOrder.length - 1]!);
        else show(shortcutOrder[(at + step + shortcutOrder.length) % shortcutOrder.length]!);
        return;
      }
      case "nth": {
        const target = shortcutOrder[command.index];
        if (target) show(target);
        return;
      }
      case "find":
        if (openSession) setSearchRequest((count) => (count ?? 0) + 1);
        return;
      case "font":
        setPref("fontSize", stepDeskFont(prefs.fontSize, command.step));
        return;
    }
  };

  /** 열어 둔 세션이 지워졌다(다른 기기·호스트에서). 목록에서 다음 세션으로, 끝이면 앞 세션으로, 없으면 빈 화면. */
  const removed = (sessionId: string) => {
    const at = order.indexOf(sessionId);
    const next = at < 0 ? order.find((id) => id !== sessionId) : (order[at + 1] ?? order[at - 1]);
    show(next ?? null);
  };

  // 창·클라이언트에 건 처리기는 한 번만 달고, 최신 상태는 여기서 읽는다.
  const latest = useRef({ run, removed, show, dialogOpen: newSessionOpen || flowOpen });
  latest.current = { run, removed, show, dialogOpen: newSessionOpen || flowOpen };

  // 단축키는 터미널보다 먼저(capture) 잡는다 — xterm이 같은 키를 PTY로 보내지 않게.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (latest.current.dialogOpen) return;
      const command = deskShortcut(event);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.run(command);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // 셸은 알림에서 세션을 열 때 같은 문서의 해시만 바꾼다(#session=<id>&n=<번호>).
  useEffect(() => {
    const onHashChange = () => {
      const sessionId = sessionIdFromHash(window.location.hash);
      if (sessionId) setOpenId(sessionId);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // RemoteRoot가 같은 메시지로 목록에서 지운 결과는 아직 그려지지 않았다 — latest는 지우기 전 목록의
  // 순서로 다음 세션을 고르고, 두 변경은 한 번에 그려진다(지워진 세션의 터미널이 홀로 남지 않는다).
  // 다시 붙어 받은 전체 목록에 열어 둔 세션이 없으면(떨어져 있는 동안 지워졌거나, 링크가 없는 세션을
  // 가리켰다) 빈 칸으로 둔다 — 고르지 않은 세션을 대신 열어 크기를 가져가지 않는다. 뒤따라오는 removed는
  // 이미 비운 칸이라 지나간다.
  useEffect(
    () =>
      client.onMessage((message) => {
        const current = openRef.current;
        if (!current) return;
        if (message.type === "removed" && message.sessionId === current) latest.current.removed(current);
        else if (message.type === "sessions" && !message.sessions.some((session) => session.id === current)) {
          latest.current.show(null);
        }
      }),
    [client],
  );

  // 이 창이 만들거나 다시 시작한 세션을 연다.
  useEffect(() => connection.onStarted((sessionId) => latest.current.show(sessionId)), [connection.onStarted]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  // 새 세션 창을 연 채 보기 전용이 되면 닫는다 — 권한이 돌아와도 저절로 다시 뜨지 않는다.
  useEffect(() => {
    if (viewOnly) setNewSessionOpen(false);
  }, [viewOnly]);

  const openNewSession = () => {
    connection.requestCatalog();
    setNewSessionOpen(true);
  };
  const startNewSession = (projectId: string, kind: string) => {
    // 보이는 터미널이 잰 격자가 있으면 그것을, 없으면(빈 칸) 새 터미널이 설 자리를 DOM에서 재어 어림한다.
    // 빈 칸이면 지난 터미널의 측정은 쓰지 않는다 — 그사이 창 크기가 바뀌었을 수 있다.
    const measured = openSession ? measuredRef.current : null;
    const area = measured || !mainRef.current ? null : measureTerminalSlot(mainRef.current);
    const grid = startSize({ measured, area, fontSize: prefs.fontSize, lineHeight: DESK_LINE_HEIGHT });
    client.send({ type: "create", projectId, kind, ...(grid ?? {}) });
    setNewSessionOpen(false);
  };

  const select = (sessionId: string) => {
    if (sessionId === openId) focusTerminal();
    else show(sessionId);
  };
  const jumpToWaiting = () => {
    const next = nextAwaiting(visible, openId);
    if (next) show(next.id);
  };
  const closeSearch = () => {
    setSearchRequest(null);
    terminalRef.current?.clearSearch();
    focusTerminal();
  };

  return (
    <div className={prefs.listCollapsed ? "d-app d-list-collapsed" : "d-app"}>
      <DeskHeader
        hostName={connection.pairing.hostName}
        state={state}
        waiting={waiting}
        onJumpWaiting={jumpToWaiting}
        listCollapsed={prefs.listCollapsed}
        onToggleList={() => setPref("listCollapsed", !prefs.listCollapsed)}
        onNewSession={viewOnly ? undefined : openNewSession}
        leaveLabel={connection.leaveLabel}
        onLeave={connection.leave}
        onShowFlow={connection.flowCapable ? () => setFlowOpen(true) : undefined}
      />
      <aside className="d-list" hidden={prefs.listCollapsed}>
        <SessionList
          variant="desk"
          hostId={connection.hostId}
          folders={folders}
          sessions={sessions}
          activeId={openId}
          waitingOnly={false}
          now={now}
          onSelect={select}
          onMoveShelf={
            viewOnly ? undefined : (sessionId: string, shelf: RemoteShelf) => client.send({ type: "shelf", sessionId, shelf })
          }
        />
      </aside>
      <main className="d-main" ref={mainRef}>
        {openSession ? (
          <PaneHeader
            key={openSession.id}
            session={openSession}
            mode={paneSize.mode}
            owner={paneSize.owner}
            pinned={prefs.pinned}
            viewOnly={viewOnly}
            blocked={blocked}
            onClaim={() => {
              terminalRef.current?.claim();
              focusTerminal();
            }}
            onPinned={(on) => setPref("pinned", on)}
            onRename={(name) => client.send({ type: "rename", sessionId: openSession.id, name })}
            onStop={() => client.send({ type: "stop", sessionId: openSession.id })}
            onResume={() => client.send({ type: "resume", sessionId: openSession.id })}
            onRemove={() => client.send({ type: "remove", sessionId: openSession.id })}
            onDone={focusTerminal}
          />
        ) : null}
        {openSession && searchRequest !== null ? (
          <SearchBar
            focusRequest={searchRequest}
            findNext={(term) => terminalRef.current?.findNext(term) ?? false}
            findPrevious={(term) => terminalRef.current?.findPrevious(term) ?? false}
            onClose={closeSearch}
          />
        ) : null}
        {/* 터미널은 이 한 자리에만 둔다. 목록 접기·찾기 줄·창 크기 변경으로는 다시 만들지 않는다. */}
        {openSession ? (
          <div className="d-terminal">
            <TerminalView
              key={openSession.id}
              ref={terminalRef}
              client={client}
              session={openSession}
              deviceId={connection.pairing.deviceId}
              variant="desk"
              fontSize={prefs.fontSize}
              lineHeight={DESK_LINE_HEIGHT}
              pinned={pinned}
              blocked={blocked}
              autoFocus
              onMode={(mode, owner) => setSize({ sessionId: openSession.id, mode, owner })}
              onMeasured={(grid) => {
                measuredRef.current = grid;
              }}
              onReady={(ready) => {
                const sessionId = openSession.id;
                setReadyId((current) => (ready ? sessionId : current === sessionId ? null : current));
              }}
              onProgramCopy={copyFromProgram}
            />
            <ControlBand
              holder={control}
              self={self}
              viewOnly={viewOnly}
              onClaim={() => {
                client.send({ type: "claim-control", sessionId: openSession.id });
                terminalRef.current?.claim();
                focusTerminal();
              }}
            />
          </div>
        ) : (
          <p className="d-empty">
            {sessions.length === 0
              ? viewOnly
                ? "세션이 없습니다"
                : "세션이 없습니다 — 머리줄의 +로 새 세션을 시작하세요"
              : prefs.listCollapsed
                ? "목록을 펼쳐 세션을 고르세요"
                : "왼쪽 목록에서 세션을 고르세요"}
          </p>
        )}
      </main>
      {connection.refusal ? (
        <div className="d-toast" role="alert">
          <span className="d-toast-text">{connection.refusal}</span>
          <button type="button" className="d-toast-close" onClick={connection.clearRefusal}>
            닫기
          </button>
        </div>
      ) : null}
      {flowOpen && connection.flowCapable ? (
        <MobileFlowView
          client={client}
          onClose={() => setFlowOpen(false)}
          onOpenSession={(sessionId) => {
            setFlowOpen(false);
            show(sessionId);
          }}
        />
      ) : null}
      {newSessionOpen ? (
        <NewSessionDialog catalog={connection.catalog} onStart={startNewSession} onClose={() => setNewSessionOpen(false)} />
      ) : null}
    </div>
  );
}
