import type { AgentId, AgentView } from "@shared/agent-types";
import { CheckCircle2, Copy, FileDiff, FolderOpen, RefreshCw } from "lucide-react";
import { useEffect, useRef, type CSSProperties } from "react";
import { VSCodeIcon } from "./brand-icons";
import { NewSessionMenuItems } from "./NewSessionMenuItems";
import { useClampedMenuPosition } from "./context-menu-position";

/**
 * A worktree an agent or git made, opened from its row in the tree. The app only shows worktrees, so
 * nothing here makes or removes one — except finishing a PR review, whose checkout the app made.
 */
export interface WorktreeContextMenuProps {
  branch: string;
  x: number;
  y: number;
  vscodeAvailable: boolean;
  agents: readonly AgentView[];
  /** Why this worktree cannot start anything, or null when it can. */
  newSessionDisabledReason: string | null;
  /** Starts the session in this worktree's directory without going to it. */
  onStartSession(agentId: AgentId): void;
  onReveal(): void;
  onOpenInEditor(): void;
  onCopyPath(): void;
  onShowDiff(): void;
  locked?: boolean;
  onSync(): void;
  onFetch(): void;
  pullRequestNumber?: number;
  onFinishReview?(): void;
  onClose(): void;
}

export function WorktreeContextMenu({
  branch,
  x,
  y,
  vscodeAvailable,
  agents,
  newSessionDisabledReason,
  onStartSession,
  onReveal,
  onOpenInEditor,
  onCopyPath,
  onShowDiff,
  locked = false,
  onSync,
  onFetch,
  pullRequestNumber,
  onFinishReview,
  onClose,
}: WorktreeContextMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const position = useClampedMenuPosition(x, y, menu);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <div
      className="context-menu"
      role="menu"
      aria-label={`${branch} worktree 작업`}
      ref={menu}
      style={{ "--context-menu-x": `${position.x}px`, "--context-menu-y": `${position.y}px` } as CSSProperties}
    >
      <NewSessionMenuItems
        agents={agents}
        disabledReason={newSessionDisabledReason}
        onStart={(agentId) => run(() => onStartSession(agentId))()}
      />
      <button type="button" role="menuitem" onClick={run(onReveal)}>
        <FolderOpen size={15} />
        <span>파일 탐색기에서 열기</span>
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!vscodeAvailable}
        title={vscodeAvailable ? undefined : "PATH에서 VS Code를 찾을 수 없습니다"}
        onClick={run(onOpenInEditor)}
      >
        <VSCodeIcon size={15} className="brand-icon-vscode" />
        <span>VS Code에서 열기</span>
      </button>
      <button type="button" role="menuitem" onClick={run(onCopyPath)}>
        <Copy size={15} />
        <span>경로 복사</span>
      </button>
      <button type="button" role="menuitem" onClick={run(onShowDiff)}>
        <FileDiff size={15} />
        <span>변경 보기</span>
      </button>
      <button type="button" role="menuitem" onClick={run(onSync)}><RefreshCw size={15} /><span>Git에서 동기화</span></button>
      <button type="button" role="menuitem" onClick={run(onFetch)}><RefreshCw size={15} /><span>Fetch --prune</span></button>
      {pullRequestNumber !== undefined && onFinishReview ? (
        <>
          <div className="context-menu-separator" role="separator" />
          <button type="button" role="menuitem" className="danger-item" disabled={locked} onClick={run(onFinishReview)}>
            <CheckCircle2 size={15} /><span>PR #{pullRequestNumber} 리뷰 완료 및 정리</span>
          </button>
        </>
      ) : null}
    </div>
  );
}
