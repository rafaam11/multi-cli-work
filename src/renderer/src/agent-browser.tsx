import type { AgentBrowserApprovalAnswer, AgentBrowserState } from "@shared/agent-browser-types";
import { ArrowLeft, ArrowRight, Globe, RotateCw, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { errorMessage } from "./ipc-error";
import { showToast } from "./toast";

/**
 * The browser each session drives with its `browser_*` tools. Main owns the pages; this is the
 * window's copy of which sessions have one and what they are waiting on, shared by the pane headers
 * (the globe button, the site approval strip) and the browser pane itself.
 */

const EMPTY: AgentBrowserState = { pages: [], approvals: [] };
let state = EMPTY;
/** The API object the store is listening to. A window without one (a remote PC's window) has no browsers. */
let source: Window["multiCliWork"]["agentBrowser"] | undefined;
let stop: (() => void) | undefined;
const listeners = new Set<() => void>();
const openRequests = new Set<(sessionId: string) => void>();

function set(next: AgentBrowserState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const api = window.multiCliWork?.agentBrowser;
  if (api && api !== source) {
    stop?.();
    source = api;
    state = EMPTY;
    // A change that arrives before the first answer is newer than that answer.
    let changed = false;
    stop = api.onChanged((next) => {
      changed = true;
      set(next);
    });
    void api.state().then((next) => {
      if (source === api && !changed) set(next);
    }, () => undefined);
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useAgentBrowserState(): AgentBrowserState {
  // What was learnt from another API object (a test's, a reloaded window's) says nothing about this one.
  return useSyncExternalStore(subscribe, () => (window.multiCliWork?.agentBrowser === source ? state : EMPTY));
}

export function browserPaneId(sessionId: string): string {
  return `browser:${sessionId}`;
}

/** App listens here to put a session's browser in a pane; the header button only asks. */
export function onBrowserPaneRequested(listener: (sessionId: string) => void): () => void {
  openRequests.add(listener);
  return () => {
    openRequests.delete(listener);
  };
}

function answer(id: string, value: AgentBrowserApprovalAnswer) {
  void window.multiCliWork.agentBrowser.answerApproval(id, value).catch((error) =>
    showToast({ tone: "error", title: "승인을 전하지 못했습니다", detail: errorMessage(error) }),
  );
}

/** Shown on a session's header only once that session has opened a browser. */
export function PaneBrowserButton({ sessionId }: { sessionId: string }) {
  const page = useAgentBrowserState().pages.find((candidate) => candidate.sessionId === sessionId);
  if (!page) return null;
  const title = page.showReason ? `브라우저 보기 — ${page.showReason}` : `브라우저 보기 — ${page.title || page.url}`;
  return (
    <button
      className={`icon-button pane-browser-button${page.showReason ? " active" : ""}`}
      type="button"
      onClick={() => {
        for (const listener of openRequests) listener(sessionId);
      }}
      aria-label="이 세션의 브라우저 보기"
      title={title}
    >
      <Globe size={13} />
    </button>
  );
}

/** "이 사이트를 열어도 될까요?" — under the header of the session that asked, and in its browser pane. */
export function BrowserApprovalStrip({ sessionId }: { sessionId: string }) {
  const approvals = useAgentBrowserState().approvals.filter((approval) => approval.sessionId === sessionId);
  if (approvals.length === 0) return null;
  return (
    <>
      {approvals.map((approval) => (
        <div key={approval.id} className="browser-approval" role="alert">
          <Globe size={13} aria-hidden="true" />
          <span className="browser-approval-text">
            이 세션이 <strong>{approval.site}</strong> 사이트를 열려고 합니다
          </span>
          <button type="button" className="text-button compact" onClick={() => answer(approval.id, "allow")} title="설정의 허용 사이트에 저장하고 앞으로 묻지 않습니다">
            허용
          </button>
          <button type="button" className="text-button compact" onClick={() => answer(approval.id, "once")} title="이 세션의 브라우저가 닫힐 때까지만 허용합니다">
            이번만
          </button>
          <button type="button" className="text-button compact danger" onClick={() => answer(approval.id, "deny")}>
            거절
          </button>
        </div>
      ))}
    </>
  );
}

/**
 * The session's own page, brought out of hiding: main draws the very view the agent is driving over
 * the hole below. Leaving the pane hides it again without stopping the page.
 */
export function BrowserPane({ sessionId, onClose }: { sessionId: string; onClose(): void }) {
  const page = useAgentBrowserState().pages.find((candidate) => candidate.sessionId === sessionId) ?? null;
  const holeRef = useRef<HTMLDivElement | null>(null);
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  const exists = page !== null;
  const url = page?.url ?? "";

  useEffect(() => {
    if (!editing) setAddress(url === "about:blank" ? "" : url);
  }, [url, editing]);

  useEffect(() => {
    const hole = holeRef.current;
    if (!hole || !exists) return;
    const boundsOf = () => {
      const rect = hole.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    const sendBounds = () => void window.multiCliWork.agentBrowser.setBounds(sessionId, boundsOf());
    void window.multiCliWork.agentBrowser.attach(sessionId, boundsOf());
    const observer = new ResizeObserver(sendBounds);
    observer.observe(hole);
    window.addEventListener("resize", sendBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sendBounds);
      void window.multiCliWork.agentBrowser.detach(sessionId);
    };
  }, [sessionId, exists]);

  const go = (event: FormEvent) => {
    event.preventDefault();
    setEditing(false);
    if (!address.trim()) return;
    void window.multiCliWork.agentBrowser.navigate(sessionId, address).catch((error) =>
      showToast({ tone: "error", title: "주소를 열 수 없습니다", detail: errorMessage(error) }),
    );
  };

  return (
    <section className="browser-pane" aria-label="세션 브라우저">
      <header className="browser-pane-bar">
        <button type="button" className="icon-button" disabled={!page?.canGoBack} onClick={() => void window.multiCliWork.agentBrowser.back(sessionId)} aria-label="뒤로" title="뒤로">
          <ArrowLeft size={14} />
        </button>
        <button type="button" className="icon-button" disabled={!page?.canGoForward} onClick={() => void window.multiCliWork.agentBrowser.forward(sessionId)} aria-label="앞으로" title="앞으로">
          <ArrowRight size={14} />
        </button>
        <button type="button" className="icon-button" disabled={!page} onClick={() => void window.multiCliWork.agentBrowser.reload(sessionId)} aria-label="새로 고침" title="새로 고침">
          <RotateCw size={14} className={page?.loading ? "spin" : undefined} />
        </button>
        <form className="browser-pane-address" onSubmit={go}>
          <input
            type="text"
            value={address}
            spellCheck={false}
            disabled={!page}
            placeholder="주소 입력 — 직접 연 사이트는 이 세션에서 허용됩니다"
            aria-label="주소"
            onFocus={(event) => {
              setEditing(true);
              event.currentTarget.select();
            }}
            onBlur={() => setEditing(false)}
            onChange={(event) => setAddress(event.target.value)}
          />
        </form>
        <button type="button" className="icon-button" onClick={onClose} aria-label="브라우저 패널 닫기" title="패널 닫기 (페이지는 숨은 채로 계속 열려 있습니다)">
          <X size={14} />
        </button>
      </header>
      <BrowserApprovalStrip sessionId={sessionId} />
      <div className="browser-pane-body">
        {page ? null : <p className="browser-pane-empty">이 세션의 브라우저가 닫혔습니다.</p>}
        {/* The native view is drawn over this hole; it must stay in the layout to be measured. */}
        <div className="html-preview-hole" ref={holeRef} aria-hidden="true" />
      </div>
    </section>
  );
}
