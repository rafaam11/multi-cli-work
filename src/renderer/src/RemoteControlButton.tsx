import type { TerminalSessionView } from "@shared/api-types";
import {
  REMOTE_CONTROL_AGENT_ID,
  REMOTE_CONTROL_STATE_LABELS,
  type RemoteControlSnapshot,
  type RemoteControlState,
  type RemoteControlStatus,
} from "@shared/remote-control-types";
import { ChevronDown, ExternalLink, PanelTop, Power, RotateCcw, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { useHeaderMenu } from "./use-header-menu";

/**
 * The `claude remote-control` server for a folder (or one of its worktrees): the newest one that is
 * still running, else the newest one at all, so a server that ended can be started again in its pane.
 */
export function pickRemoteControlSession(
  sessions: readonly TerminalSessionView[],
  projectId: string,
  worktreeId: string | null,
): TerminalSessionView | null {
  const candidates = sessions.filter(
    (session) =>
      session.kind === REMOTE_CONTROL_AGENT_ID &&
      session.projectId === projectId &&
      (session.worktreeId ?? null) === worktreeId,
  );
  if (candidates.length === 0) return null;
  const newestFirst = [...candidates].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return newestFirst.find(isLive) ?? newestFirst[0] ?? null;
}

function isLive(session: TerminalSessionView): boolean {
  return session.pid !== null && session.status !== "exited" && session.status !== "error";
}

/**
 * What the button says. The server's own output decides while the process runs; a session with no
 * process (closed, or not yet resumed after the app restarted) reads as off whatever it last said.
 */
export function remoteControlState(
  session: TerminalSessionView | null,
  status: RemoteControlStatus | null,
): RemoteControlState {
  if (!session) return "stopped";
  if (!isLive(session)) return status?.state === "error" || session.status === "error" ? "error" : "stopped";
  return status?.state ?? "starting";
}

const STATE_TONE: Record<RemoteControlState, string> = {
  starting: "blue",
  "needs-input": "amber",
  on: "green",
  error: "red",
  stopped: "gray",
};

/** Live statuses from main: one fetch on mount, then the pushes. */
export function useRemoteControlSnapshot(): RemoteControlSnapshot {
  const [snapshot, setSnapshot] = useState<RemoteControlSnapshot>({ servers: [] });
  useEffect(() => {
    const api = window.multiCliWork?.remoteControl;
    if (!api) return undefined;
    let alive = true;
    void api.snapshot().then((next) => {
      if (alive) setSnapshot(next);
    }, () => undefined);
    const off = api.onChanged((next) => setSnapshot(next));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return snapshot;
}

interface RemoteControlButtonProps {
  session: TerminalSessionView | null;
  status: RemoteControlStatus | null;
  /** False when `claude` is not on PATH. */
  available: boolean;
  /** Why nothing can start right now (folder missing, another action running), or null. */
  disabledReason: string | null;
  onStart(): void;
  onRestart(session: TerminalSessionView): void;
  onReveal(session: TerminalSessionView): void;
  onStop(session: TerminalSessionView): void;
  onOpenUrl(url: string): void;
}

/**
 * The folder header's remote-control switch. Off, one press starts `claude remote-control` in a pane
 * for this folder; once there is a server, the press opens a short menu — go to its pane (where its
 * trust/enable questions are answered and its log scrolls), open its claude.ai/code address, stop it,
 * or start it again after it ended.
 */
export function RemoteControlButton({
  session,
  status,
  available,
  disabledReason,
  onStart,
  onRestart,
  onReveal,
  onStop,
  onOpenUrl,
}: RemoteControlButtonProps) {
  const menu = useHeaderMenu();
  const state = remoteControlState(session, status);
  const live = session !== null && isLive(session);
  const word = REMOTE_CONTROL_STATE_LABELS[state];
  const detail = status?.message && (state === "error" || state === "needs-input") ? ` — ${status.message}` : "";
  const title = !available
    ? "Claude Code 미설치 — 원격 제어를 켤 수 없습니다"
    : session === null && disabledReason
      ? disabledReason
      : state === "stopped" && session === null
        ? "이 폴더에서 claude remote-control 켜기"
        : `원격 제어 ${word}${detail}`;
  const disabled = !available || (session === null && disabledReason !== null);

  return (
    <div className="remote-control-anchor">
      <button
        ref={menu.triggerRef}
        className={`command-button remote-control-button remote-control-${state}`}
        type="button"
        disabled={disabled}
        aria-label={`원격 제어: ${word}`}
        aria-haspopup={session ? "menu" : undefined}
        aria-expanded={session ? menu.open : undefined}
        title={title}
        onClick={() => {
          if (session === null) onStart();
          else menu.setOpen((value) => !value);
        }}
      >
        <Smartphone size={14} aria-hidden="true" />
        <span className={`remote-control-dot tone-${STATE_TONE[state]}`} aria-hidden="true" />
        <span>원격 {word}</span>
        {session ? <ChevronDown size={12} aria-hidden="true" /> : null}
      </button>
      {menu.open && session ? (
        <div ref={menu.menuRef} className="provider-menu header-compact-menu remote-control-menu" role="menu" aria-label="원격 제어">
          {status?.message && (state === "error" || state === "needs-input") ? (
            <p className="remote-control-message" title={status.message}>{status.message}</p>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              menu.close();
              onReveal(session);
            }}
          >
            <PanelTop size={15} aria-hidden="true" />
            <span>{state === "needs-input" ? "패인에서 답하기" : "패인으로 이동 (로그)"}</span>
          </button>
          {live && status?.url ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                menu.close(true);
                onOpenUrl(status.url as string);
              }}
            >
              <ExternalLink size={15} aria-hidden="true" />
              <span>claude.ai/code 열기</span>
            </button>
          ) : null}
          {live ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                menu.close(true);
                onStop(session);
              }}
            >
              <Power size={15} aria-hidden="true" />
              <span>원격 제어 끄기</span>
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              disabled={!available || disabledReason !== null}
              title={disabledReason ?? undefined}
              onClick={() => {
                menu.close(true);
                onRestart(session);
              }}
            >
              <RotateCcw size={15} aria-hidden="true" />
              <span>다시 켜기</span>
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
