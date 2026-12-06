import { useEffect, useRef, useState } from "react";
import type { RemoteSessionSummary, RemoteShelf, SizeOwner } from "@shared/remote-types";
import { RemoteRoot, type RemoteConnection } from "../core/RemoteRoot";
import type { SizeMode, TerminalGrid } from "../core/size-policy";
import { startSize } from "../core/start-size";
import { TerminalView, type TerminalViewHandle } from "../core/TerminalView";
import { listOrder, SessionList } from "../list/SessionList";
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

/** 칸 머리줄 높이(desk.css)와 터미널 상자의 위·왼쪽 여백(terminal-view.css의 .t-host). 새 세션 어림에 쓴다. */
const PANE_HEAD_PX = 24;
const HOST_INSET_TOP = 2;
const HOST_INSET_LEFT = 4;
/** 목록의 "5분" 같은 마지막 활동 시각을 이 간격으로 다시 센다. */
const CLOCK_MS = 30_000;

/** 원격 PC 창: 머리줄, 촘촘한 세션 목록, 터미널 하나. 입력창과 빠른 키 줄은 없다. */
export default function DeskApp() {
  return <RemoteRoot>{(connection) => <Desk connection={connection} />}</RemoteRoot>;
}

function listUrl(): string {
  return window.location.pathname + window.location.search;
}

function Desk({ connection }: { connection: RemoteConnection }) {
  const { client, bridge, sessions, state } = connection;
  const [prefs, setPrefs] = useState<DeskPrefs>(loadDeskPrefs);
  const [openId, setOpenId] = useState<string | null>(() => sessionIdFromHash(window.location.hash));
  // 크기 상태와 "그렸음"은 그 값을 알린 세션의 것이다. 세션을 바꾼 첫 화면에서 앞 세션의 값을 쓰지 않게
  // (앞 세션의 ready로 새 세션을 본 것으로 치지 않게) 세션 id를 함께 둔다.
  const [size, setSize] = useState<{ sessionId: string; mode: SizeMode; owner: SizeOwner | null } | null>(null);
  const [readyId, setReadyId] = useState<string | null>(null);
  /** 찾기 줄. 열려 있으면 Ctrl+F를 누른 횟수(입력 칸으로 돌아가는 신호), 닫혀 있으면 null. */
  const [searchRequest, setSearchRequest] = useState<number | null>(null);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const terminalRef = useRef<TerminalViewHandle>(null);
  const mainRef = useRef<HTMLElement>(null);
  /** 지금 터미널이 마지막으로 잰 격자. 새 세션을 이 창에 맞는 크기로 띄운다. */
  const measuredRef = useRef<TerminalGrid | null>(null);

  const openSession = sessions.find((session) => session.id === openId) ?? null;
  // Ctrl+Tab·Ctrl+숫자·"대기 N"은 목록에 보이는 순서를 따른다(숨김 제외).
  const order = listOrder(sessions);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const visible = order.map((id) => byId.get(id)).filter((session): session is RemoteSessionSummary => !!session);
  const waiting = awaitingCount(visible, openId);

  const paneSize =
    size && size.sessionId === openId ? size : { mode: prefs.pinned ? ("pinned" as const) : ("own" as const), owner: null };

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

  const run = (command: DeskCommand) => {
    switch (command.type) {
      case "next":
      case "previous": {
        if (order.length === 0) return;
        const step = command.type === "next" ? 1 : -1;
        const at = openId ? order.indexOf(openId) : -1;
        // 숨긴 세션(목록 순서 밖)에서는 처음이나 끝으로 간다.
        if (at < 0) show(step === 1 ? order[0]! : order[order.length - 1]!);
        else show(order[(at + step + order.length) % order.length]!);
        return;
      }
      case "nth": {
        const target = order[command.index];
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
    if (sessionId !== openId) return;
    const at = order.indexOf(sessionId);
    const next = at < 0 ? order.find((id) => id !== sessionId) : (order[at + 1] ?? order[at - 1]);
    show(next ?? null);
  };

  // 창·클라이언트에 건 처리기는 한 번만 달고, 최신 상태는 여기서 읽는다.
  const latest = useRef({ run, removed, show, dialogOpen: newSessionOpen });
  latest.current = { run, removed, show, dialogOpen: newSessionOpen };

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
  useEffect(
    () =>
      client.onMessage((message) => {
        if (message.type === "removed") latest.current.removed(message.sessionId);
      }),
    [client],
  );

  // 이 창이 만들거나 다시 시작한 세션을 연다.
  useEffect(() => connection.onStarted((sessionId) => latest.current.show(sessionId)), [connection.onStarted]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  const openNewSession = () => {
    connection.requestCatalog();
    setNewSessionOpen(true);
  };
  const startNewSession = (projectId: string, kind: string, worktreeId: string | null) => {
    const rect = mainRef.current?.getBoundingClientRect();
    const area =
      rect && rect.width > 0 && rect.height > PANE_HEAD_PX
        ? { width: rect.width - HOST_INSET_LEFT, height: rect.height - PANE_HEAD_PX - HOST_INSET_TOP }
        : null;
    const grid = startSize({ measured: measuredRef.current, area, fontSize: prefs.fontSize, lineHeight: DESK_LINE_HEIGHT });
    client.send({ type: "create", projectId, kind, ...(worktreeId ? { worktreeId } : {}), ...(grid ?? {}) });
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
        onNewSession={openNewSession}
        leaveLabel={connection.leaveLabel}
        onLeave={connection.leave}
      />
      <aside className="d-list" hidden={prefs.listCollapsed}>
        <SessionList
          variant="desk"
          hostId={connection.hostId}
          sessions={sessions}
          activeId={openId}
          waitingOnly={false}
          now={now}
          onSelect={select}
          onMoveShelf={(sessionId: string, shelf: RemoteShelf) => client.send({ type: "shelf", sessionId, shelf })}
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
              pinned={prefs.pinned}
              autoFocus
              onMode={(mode, owner) => setSize({ sessionId: openSession.id, mode, owner })}
              onMeasured={(grid) => {
                measuredRef.current = grid;
              }}
              onReady={(ready) => {
                const sessionId = openSession.id;
                setReadyId((current) => (ready ? sessionId : current === sessionId ? null : current));
              }}
            />
          </div>
        ) : (
          <p className="d-empty">
            {sessions.length === 0
              ? "세션이 없습니다 — 머리줄의 +로 새 세션을 시작하세요"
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
      {newSessionOpen ? (
        <NewSessionDialog catalog={connection.catalog} onStart={startNewSession} onClose={() => setNewSessionOpen(false)} />
      ) : null}
    </div>
  );
}
