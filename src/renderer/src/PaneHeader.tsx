import type { AgentView } from "@shared/agent-types";
import type { TerminalSessionView } from "@shared/api-types";
import type { FileExplorerTarget } from "@shared/file-explorer-types";
import type { SessionIndicators, SessionProgress, TerminalStatus } from "@shared/terminal-types";
import {
  Briefcase,
  Check,
  Copy,
  CircleStop,
  Folder,
  GitBranch,
  LoaderCircle,
  Lock,
  Maximize2,
  Minimize2,
  RotateCcw,
  Smartphone,
  Square,
  SquareSplitVertical,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { AgentIcon, agentAccentClass } from "./brand-icons";
import { FollowUpMark } from "./FollowUpMark";
import { MAX_LAYOUT_SLOTS } from "./grid-layouts";
import { PaneBasePullButton } from "./PaneBasePullButton";
import { PaneGitGraphButton } from "./PaneGitGraphButton";
import { BrowserApprovalStrip, PaneBrowserButton, PaneBrowserLoginButton } from "./agent-browser";
import type { PaneContext } from "./pane-context";
import { SessionChips } from "./SessionChips";
import { SessionNameInput } from "./SessionNameInput";
import { startSessionDrag } from "./session-drag";
import { findAgent, statusLabels } from "./session-labels";

/** What a pane needs to know about its own column to offer the split. */
export interface ColumnSplitControls {
  /** True when this pane's column already holds two rows. */
  split: boolean;
  /** False once the column is at its row cap, or the page is at its slot cap. */
  canSplit: boolean;
  onSplit(): void;
  onMerge(): void;
}

/**
 * Stacking is a per-column decision, so the button that makes it rides on the pane rather than in
 * the layout picker — with several columns on screen only the pane itself says which column a click
 * means. It is a toggle: a full-height column splits in two, a split one goes back to full height.
 *
 * Both panes of a split column carry the undo, and no pane leaves the view when it is pressed.
 */
export function ColumnSplitButton({ split, canSplit, onSplit, onMerge }: ColumnSplitControls) {
  if (split) {
    return (
      <button
        className="icon-button"
        type="button"
        onClick={onMerge}
        aria-label="열 분할 해제"
        title="열 분할 해제 (아래 패인은 옆 열로 나갑니다. 이미 6열이면 맨 뒤로 갑니다)"
      >
        <Square size={13} />
      </button>
    );
  }
  return (
    <button
      className="icon-button"
      type="button"
      onClick={onSplit}
      disabled={!canSplit}
      aria-label="열 세로분할"
      title={
        canSplit
          ? "열 세로분할 (이 열만 위아래로 나눕니다)"
          : `열을 더 나눌 수 없습니다 (한 페이지 최대 ${MAX_LAYOUT_SLOTS}칸)`
      }
    >
      <SquareSplitVertical size={13} />
    </button>
  );
}

/**
 * The pane's top line: which folder this terminal is in, which branch, and whose work project it is.
 * A session name says nothing about where the session lives, and with twelve panes on a page that is
 * the one thing that tells two of them apart.
 *
 * No separators between the parts — the icons already mark the boundaries, so a part that shrinks
 * away under a narrow column cannot leave a stranded middot behind. Documents share this line
 * through their own header in WorkspaceGrid.
 */
export function PaneContextLine({ context }: { context: PaneContext | null }) {
  if (!context) return null;
  return (
    <div className="pane-context" title={context.title}>
      {context.tool ? <Wrench size={11} /> : <Folder size={11} />}
      <span className="pane-context-folder">{context.folder}</span>
      {context.branch ? (
        <span className="pane-context-branch">
          <GitBranch size={10} />
          <span>{context.branch}</span>
        </span>
      ) : null}
      {context.workProject ? (
        <span className="pane-context-project">
          <Briefcase size={10} />
          <span>{context.workProject}</span>
        </span>
      ) : null}
    </div>
  );
}

interface PaneHeaderProps {
  session: TerminalSessionView;
  label: string;
  /** Where this session lives. Null only while the registries are still loading. */
  context: PaneContext | null;
  agents: AgentView[];
  renaming: boolean;
  pendingAction: boolean;
  /** A missing folder blocks resume until it is relinked; tool sessions never are. */
  resumeBlocked: boolean;
  /** 이 세션이 일하는 레포. 폴더 밖의 세션과 폴더가 사라진 세션은 null. */
  repoTarget?: FileExplorerTarget | null;
  /** This pane's column, and what splitting it would do. */
  columnSplit: ColumnSplitControls;
  /** 이 세션의 터미널 크기를 가진 원격 기기의 이름. 이 PC가 갖고 있으면 null. */
  remoteSizeDevice?: string | null;
  /** 원격 기기가 가진 크기를 이 패인 크기로 되찾는다. */
  onReclaimSize?(): void;
  /** 세션이 보고한 진행률과 jk로 붙인 상태 칩. */
  indicators?: SessionIndicators;
  /** 이 패인이 그리드 전체를 차지하고 있다. */
  zoomed?: boolean;
  onToggleZoom?(): void;
  /** 🔒(이어서 할 세션) 켜기·끄기. 끝냄(✓)인 세션에서 누르면 🔒가 된다. */
  onToggleFollowUp(): void;
  onStartRename(): void;
  onRename(name: string | null): void;
  onCancelRename(): void;
  onResume(): void;
  onStop(): void;
  /**
   * What ✕ does here, in words. On a folder grid it frees the slot; on a shelf it moves the pane to
   * the other one — same button, so the surface has to say which. Null keeps the folder wording.
   */
  clearAction: { label: string; title: string } | null;
  /** Frees the slot for another session; this one keeps running and keeps its tab. */
  onClearSlot(): void;
  /** Ends the session and deletes its scrollback — asks first. The one irreversible button here. */
  onRemove(): void;
  onContextMenu(event: ReactMouseEvent): void;
}

function SessionId({ id }: { id: string }) {
  const [notice, setNotice] = useState<"copied" | "error" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const attempt = useRef(0);
  useEffect(() => () => {
    clearTimeout(timer.current);
    attempt.current += 1;
  }, []);

  async function copy() {
    const current = ++attempt.current;
    clearTimeout(timer.current);
    setNotice(null);
    try {
      await window.multiCliWork.clipboard.writeText(id);
      if (current !== attempt.current) return;
      setNotice("copied");
      timer.current = setTimeout(() => setNotice(null), 2000);
    } catch {
      if (current === attempt.current) setNotice("error");
    }
  }

  return (
    <div
      className="pane-session-id"
      title={`세션 ID: ${id}`}
      draggable={false}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onDragStart={(event) => { event.preventDefault(); event.stopPropagation(); }}
    >
      <span>{id.length > 8 ? `${id.slice(0, 8)}…` : id}</span>
      <button
        type="button"
        className="icon-button"
        aria-label="세션 ID 복사"
        title={`세션 ID: ${id}`}
        onClick={(event) => { event.stopPropagation(); void copy(); }}
      >
        {notice === "copied" ? <Check size={12} /> : <Copy size={12} />}
      </button>
      <span className="pane-session-id-notice" role="status">
        {notice === "copied" ? "복사됨" : notice === "error" ? "복사하지 못했습니다. 다시 시도하세요." : ""}
      </span>
    </div>
  );
}

const TEXT_STATUS = new Set<TerminalStatus>(["working", "awaiting-input", "awaiting-approval", "error"]);

function PaneStatus({ status }: { status: TerminalStatus }) {
  if (!TEXT_STATUS.has(status)) {
    return (
      <span
        className={`status-dot status-${status}`}
        title={statusLabels[status]}
        aria-label={statusLabels[status]}
      />
    );
  }
  return (
    <span
      className={`pane-status-badge status-${status}${status === "working" ? " pane-working-badge" : ""}`}
      title={statusLabels[status]}
    >
      <span className={`status-dot status-${status}`} aria-hidden="true" />
      {status === "working" ? <LoaderCircle size={11} aria-hidden="true" /> : null}
      <span>{statusLabels[status]}</span>
    </span>
  );
}

/**
 * Session controls live on the pane, not in the workspace header: with several terminals on screen
 * only the pane itself says which session a button acts on. Refreshing is the one exception — it
 * redraws whatever is on screen rather than acting on a session, so it lives in the header. This
 * pane's right-click menu still offers it for the single-pane case.
 *
 * The header doubles as the pane's drag handle — dragging it onto another slot is how panes trade
 * places. Renaming turns the handle off so the name field can take a text selection.
 */
export function PaneHeader({
  session,
  label,
  context,
  agents,
  renaming,
  pendingAction,
  resumeBlocked,
  repoTarget = null,
  columnSplit,
  remoteSizeDevice = null,
  onReclaimSize,
  indicators,
  zoomed = false,
  onToggleZoom,
  onToggleFollowUp,
  clearAction,
  onStartRename,
  onRename,
  onCancelRename,
  onResume,
  onStop,
  onClearSlot,
  onRemove,
  onContextMenu,
}: PaneHeaderProps) {
  const agent = findAgent(agents, session.kind);
  const finished = session.status === "exited" || session.status === "error";

  return (
    <header
      className={`pane-header ${context?.accentClass ?? ""}`.trim()}
      draggable={!renaming}
      onDragStart={(event) => startSessionDrag(event, session.id)}
      onContextMenu={onContextMenu}
    >
      <div className="pane-header-context">
        <PaneContextLine context={context} />
        <SessionId key={session.id} id={session.id} />
        {repoTarget && context ? <PaneBasePullButton target={repoTarget} folder={context.folder} /> : null}
      </div>
      <div className="pane-header-main">
        <PaneStatus status={session.status} />
        {agent ? <AgentIcon agent={agent} size={13} className={agentAccentClass(agent)} /> : null}
        {renaming ? (
          <SessionNameInput initialName={label} onSubmit={onRename} onCancel={onCancelRename} />
        ) : (
          <span className="pane-title" title={label} onDoubleClick={onStartRename}>
            {label}
          </span>
        )}
        {!renaming && session.followUp === "done" ? <FollowUpMark followUp="done" /> : null}
        {indicators ? <SessionChips chips={indicators.chips} /> : null}
        {remoteSizeDevice ? (
          // 원격에서 크기를 맞추는 동안 이 패인의 줄바꿈은 어긋나 보인다 — 왜 그런지와 되돌리는 길을 함께 둔다.
          <span className="pane-remote-size" role="status" title={`${remoteSizeDevice}의 화면 크기로 그리는 중`}>
            <Smartphone size={11} aria-hidden="true" />
            <span className="pane-remote-size-label">{remoteSizeDevice}에서 크기 사용 중</span>
            <button type="button" className="pane-remote-size-reclaim" onClick={onReclaimSize}>
              크기 되찾기
            </button>
          </span>
        ) : null}
        <div className="pane-actions">
          {repoTarget ? <PaneGitGraphButton target={repoTarget} /> : null}
          <PaneBrowserLoginButton sessionId={session.id} />
          <PaneBrowserButton sessionId={session.id} />
          <button
            className={`icon-button follow-up-toggle${session.followUp === "continue" ? " active" : ""}`}
            type="button"
            onClick={onToggleFollowUp}
            aria-label="이어서 할 세션"
            aria-pressed={session.followUp === "continue"}
            title={session.followUp === "continue" ? "이어서 할 세션 — 누르면 표시를 지웁니다" : "이어서 할 세션으로 표시"}
          >
            <Lock size={13} />
          </button>
          {onToggleZoom ? (
            <button
              className={`icon-button ${zoomed ? "active" : ""}`.trim()}
              type="button"
              onClick={onToggleZoom}
              aria-label={zoomed ? "확대 해제" : "패인 확대"}
              aria-pressed={zoomed}
              title={zoomed ? "확대 해제 — 다른 패인 다시 보기" : "패인 확대 — 그리드 전체로 잠시 키우기"}
            >
              {zoomed ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          ) : null}
          {zoomed ? null : <ColumnSplitButton {...columnSplit} />}
          {finished ? (
            <button
              className="icon-button"
              type="button"
              onClick={onResume}
              disabled={pendingAction || resumeBlocked}
              aria-label="세션 재개"
              title={resumeBlocked ? "재개하려면 먼저 폴더를 다시 연결하세요" : "세션 재개"}
            >
              <RotateCcw size={13} />
            </button>
          ) : null}
          {!finished ? (
            <button
              className="icon-button"
              type="button"
              onClick={onStop}
              disabled={pendingAction}
              aria-label="세션 중지"
              title={`${label} 중지`}
            >
              <CircleStop size={13} />
            </button>
          ) : null}
          {/* Deleting a session used to be reachable only by right-clicking this header. It sits out
              in the open now, next to the ✕ it is so often confused with — hence the danger tint. */}
          <button
            className="icon-button danger-button"
            type="button"
            onClick={onRemove}
            disabled={pendingAction}
            aria-label="세션 제거"
            title={`${label} 제거 (스크롤백까지 삭제)`}
          >
            <Trash2 size={13} />
          </button>
          <button
            className="icon-button"
            type="button"
            onClick={onClearSlot}
            aria-label={clearAction?.label ?? "슬롯 비우기"}
            title={clearAction?.title ?? "슬롯 비우기 (세션은 유지)"}
          >
            <X size={13} />
          </button>
        </div>
      </div>
      <BrowserApprovalStrip sessionId={session.id} />
      <PaneProgress progress={indicators?.progress ?? null} />
    </header>
  );
}

/**
 * Reported progress keeps its own meaning. The activity frame and badge show that a session is
 * working even without a progress report, so this line never invents a percentage.
 */
function PaneProgress({ progress }: { progress: SessionProgress | null }) {
  if (progress) {
    const determinate = progress.value !== null && progress.state !== "indeterminate";
    return (
      <div
        className={`pane-progress pane-progress-${progress.state}`}
        role="progressbar"
        aria-label="진행률"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={determinate ? (progress.value ?? undefined) : undefined}
      >
        <div className="pane-progress-fill" style={determinate ? { width: `${progress.value}%` } : undefined} />
      </div>
    );
  }
  return null;
}
