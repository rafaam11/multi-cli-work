import type { AgentBrowserApprovalAnswer, AgentBrowserState } from "@shared/agent-browser-types";
import { Globe } from "lucide-react";
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useConfirmDialog } from "./confirm-dialog";
import { errorMessage } from "./ipc-error";
import { showToast } from "./toast";

/**
 * The browser each session drives with its `browser_*` tools: a window of a real Chrome that main
 * keeps off-screen. This is the window's copy of which sessions have one and what they are waiting
 * on, shared by the pane headers (the globe button, the sign-in button, the site approval strip)
 * and the settings page. The page itself is never drawn inside the app; the globe brings the
 * Chrome window out.
 */

const EMPTY: AgentBrowserState = { pages: [], approvals: [], loginOpen: false, browser: null };
let state = EMPTY;
/** The API object the store is listening to. A window without one (a remote PC's window) has no browsers. */
let source: Window["multiCliWork"]["agentBrowser"] | undefined;
let stop: (() => void) | undefined;
const listeners = new Set<() => void>();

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

function answer(id: string, value: AgentBrowserApprovalAnswer) {
  void window.multiCliWork.agentBrowser.answerApproval(id, value).catch((error) =>
    showToast({ tone: "error", title: "승인을 전하지 못했습니다", detail: errorMessage(error) }),
  );
}

/** Shown on a session's header only once that session has opened a browser. Brings its Chrome window out, or sends it back. */
export function PaneBrowserButton({ sessionId }: { sessionId: string }) {
  const page = useAgentBrowserState().pages.find((candidate) => candidate.sessionId === sessionId);
  if (!page) return null;
  const title = page.visible ? "Chrome 창 숨기기" : `이 세션의 Chrome 창 꺼내기 — ${page.showReason ?? (page.title || page.url)}`;
  return (
    <button
      className={`icon-button pane-browser-button${page.showReason || page.visible ? " active" : ""}`}
      type="button"
      onClick={() => {
        void window.multiCliWork.agentBrowser.toggleWindow(sessionId).catch((error) =>
          showToast({ tone: "error", title: "브라우저 창을 꺼내지 못했습니다", detail: errorMessage(error) }),
        );
      }}
      aria-label={page.visible ? "이 세션의 브라우저 창 숨기기" : "이 세션의 브라우저 창 보기"}
      title={title}
    >
      <Globe size={13} />
    </button>
  );
}

/**
 * Opens the sign-in window: the sessions' Chrome profile with no debugger attached, because Google
 * refuses sign-in in a browser that is being driven. One profile runs in one Chrome, so every
 * session's browser closes first — the user is told how many before it happens.
 */
export function BrowserLoginButton({ label, className = "text-button", title }: { label: string; className?: string; title?: string }) {
  const { pages, loginOpen } = useAgentBrowserState();
  const { confirm, dialog } = useConfirmDialog();
  if (loginOpen) {
    return <span className="browser-login-open">로그인 창이 열려 있습니다. 닫으면 세션이 다시 브라우저를 쓸 수 있습니다.</span>;
  }
  const open = async () => {
    if (pages.length > 0) {
      const confirmed = await confirm({
        title: "로그인 창 열기",
        message: `로그인 창을 열면 세션 ${pages.length}개의 브라우저가 닫힙니다. 계속할까요?`,
        confirmLabel: "계속",
      });
      if (!confirmed) return;
    }
    try {
      await window.multiCliWork.agentBrowser.openLogin();
    } catch (error) {
      showToast({ tone: "error", title: "로그인 창을 열지 못했습니다", detail: errorMessage(error) });
    }
  };
  return (
    <>
      <button type="button" className={className} title={title} onClick={() => void open()}>
        {label}
      </button>
      {dialog ? createPortal(dialog, document.body) : null}
    </>
  );
}

/** On the header of a session whose page stopped on Google's sign-in screen: only the user can get past it. */
export function PaneBrowserLoginButton({ sessionId }: { sessionId: string }) {
  const page = useAgentBrowserState().pages.find((candidate) => candidate.sessionId === sessionId);
  if (!page?.needsGoogleSignIn) return null;
  return <BrowserLoginButton label="구글 로그인" className="text-button compact pane-browser-login" title="로그인 창을 엽니다. 세션들의 브라우저는 닫힙니다." />;
}

/** "이 사이트를 열어도 될까요?" — under the header of the session that asked. */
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
