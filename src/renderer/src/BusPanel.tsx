import { useEffect, useState } from "react";
import type { TerminalSessionView } from "@shared/api-types";
import type { BusSessionView, BusSnapshot } from "@shared/bus-types";

const STATUS: Record<string, string> = {
  starting: "시작 중", working: "작업 중", "awaiting-input": "입력 대기", "awaiting-approval": "승인 대기",
  idle: "한가함", exited: "종료", error: "오류",
};

function ago(iso: string | null, now: number): string {
  const at = iso === null ? Number.NaN : Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "방금";
  return minutes < 60 ? `${minutes}분` : `${Math.floor(minutes / 60)}시간`;
}

/** Sessions that see each other, together; a work project's name leads its group. */
function groups(sessions: BusSessionView[]): Array<{ key: string; title: string; sessions: BusSessionView[] }> {
  const found = new Map<string, { key: string; title: string; sessions: BusSessionView[] }>();
  for (const session of sessions) {
    const key = session.scopeKey ?? "-";
    const group = found.get(key) ?? { key, title: session.scopeName ?? session.folder ?? "폴더 없음", sessions: [] };
    group.sessions.push(session);
    found.set(key, group);
  }
  return [...found.values()];
}

/**
 * The session bus, for the person: who does what, who waits for whose answer, which files two
 * sessions share, and what notes were left. It reads; the only actions are the two that undo
 * something an agent set up — stop waiting, stop listening.
 */
export function BusPanel({ hidden, sessions, onFocusSession }: {
  hidden: boolean; sessions: TerminalSessionView[]; onFocusSession(session: TerminalSessionView): void;
}) {
  const [snapshot, setSnapshot] = useState<BusSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (hidden) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const next = await window.multiCliWork.bus.snapshot();
        if (!disposed) { setSnapshot(next); setNow(Date.now()); setError(null); }
      } catch (cause) { if (!disposed) setError(String(cause)); }
      if (!disposed) timer = setTimeout(() => void refresh(), 1000);
    };
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [hidden]);
  const act = async (action: () => Promise<unknown>) => {
    try {
      await action();
      setSnapshot(await window.multiCliWork.bus.snapshot());
      setError(null);
    } catch (cause) { setError(String(cause)); }
  };
  const focus = (sessionId: string) => {
    const session = sessions.find(candidate => candidate.id === sessionId);
    if (session) onFocusSession(session);
  };
  return <section className="delivery-panel bus-panel" hidden={hidden} aria-label="세션 버스 현황">
    <header>
      <div><h2>세션 버스</h2><p>에이전트 세션이 서로에 대해 아는 것 · 같은 묶음의 세션끼리만 서로 보입니다.</p></div>
    </header>
    {error ? <p role="alert">{error}</p> : null}
    {snapshot && !snapshot.enabled ? <p>꺼져 있습니다. 설정 › 일반 › 세션끼리 서로 알리기에서 켭니다.</p> : null}
    {snapshot?.enabled && snapshot.sessions.length === 0 ? <p>실행 중인 에이전트 세션이 없습니다.</p> : null}
    {groups(snapshot?.sessions ?? []).map(group => <section key={group.key} className="bus-group" aria-label={group.title}>
      <h3>{group.title}</h3>
      <ul className="delivery-list">{group.sessions.map(session => <li key={session.sessionId} className={`delivery-card${session.overlaps.length > 0 ? " delivery-held" : ""}`}>
        <div className="delivery-heading">
          <button type="button" className="text-button compact" onClick={() => focus(session.sessionId)}>{session.label}</button>
          <span>{session.kind} · {STATUS[session.status] ?? session.status}{session.status === "working" && session.since ? ` ${ago(session.since, now)}` : ""}</span>
        </div>
        {session.doing ? <p className="bus-doing">{session.status === "working" ? "" : "마지막: "}{session.doing}</p> : null}
        {session.waitingOn.map(target => <p key={target.sessionId} className="bus-line">
          <span>← {target.label}의 답을 기다림</span>
          <button type="button" className="text-button compact" aria-label={`${session.label}이(가) ${target.label}을(를) 기다리는 것 취소`} onClick={() => void act(() => window.multiCliWork.bus.cancelWait(session.sessionId, target.sessionId))}>취소</button>
        </p>)}
        {session.overlaps.map(overlap => <p key={`${overlap.path}:${overlap.with}`} className="bus-line bus-overlap"><span>같은 파일 수정 중: {overlap.path} ({overlap.with})</span></p>)}
        {session.subscriptions.map(subscription => <p key={subscription.id} className="bus-line">
          <span>구독 {subscription.pattern} ({subscription.once ? "한 번" : "계속"})</span>
          <button type="button" className="text-button compact" aria-label={`${session.label}의 ${subscription.pattern} 구독 끊기`} onClick={() => void act(() => window.multiCliWork.bus.unsubscribe(session.sessionId, subscription.id))}>끊기</button>
        </p>)}
      </li>)}</ul>
    </section>)}
    {snapshot?.enabled && snapshot.notes.length > 0 ? <section className="bus-group" aria-label="노트">
      <h3>노트</h3>
      <ul className="delivery-list">{snapshot.notes.map(note => <li key={note.topic} className="delivery-card">
        <div className="delivery-heading"><code>{note.topic}</code><span>{note.from ? `${note.from} · ` : ""}{ago(note.at, now)}{ago(note.at, now) === "방금" ? "" : " 전"}</span></div>
        <pre>{note.text}</pre>
      </li>)}</ul>
    </section> : null}
  </section>;
}
