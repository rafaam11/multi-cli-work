import type { SessionFollowUp } from "@shared/follow-up";
import {
  CircleCheck,
  Copy,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FolderOpen,
  Forward,
  GitFork,
  Lock,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, type CSSProperties } from "react";
import { SHELF_TEXT } from "./shelves";

export interface SessionContextMenuProps {
  sessionLabel: string;
  x: number;
  y: number;
  /** A session that only carries its provider's fallback label has no custom name to clear. */
  canResetName: boolean;
  /**
   * Whether this session sits on 숨김 rather than 작업공간. Every session is on one of the two, so
   * the menu offers the move as a single toggle rather than a list of places to add it to.
   */
  hidden: boolean;
  /** 지금 붙어 있는 표시. 같은 표시로 바꾸는 항목은 눌리지 않는다. */
  followUp: SessionFollowUp | undefined;
  onSetFollowUp(followUp: SessionFollowUp | null): void;
  onToggleHidden(): void;
  onRefresh(): void;
  onRename(): void;
  onResetName(): void;
  /** Opens the session's working folder in the OS file manager. */
  onReveal(): void;
  /** Copies the session's working folder. */
  onCopyPath(): void;
  /** Saves the scrollback as plain text. Optional so surfaces without it simply omit the item. */
  onExportLog?(): void;
  onHandoff?(): void;
  onFork?(): void;
  onRemove(): void;
  onClose(): void;
}

export function SessionContextMenu({
  sessionLabel,
  x,
  y,
  canResetName,
  hidden,
  followUp,
  onSetFollowUp,
  onToggleHidden,
  onRefresh,
  onRename,
  onResetName,
  onReveal,
  onCopyPath,
  onExportLog,
  onHandoff,
  onFork,
  onRemove,
  onClose,
}: SessionContextMenuProps) {
  const menu = useRef<HTMLDivElement>(null);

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
      aria-label={`${sessionLabel} 작업`}
      ref={menu}
      style={{ "--context-menu-x": `${x}px`, "--context-menu-y": `${y}px` } as CSSProperties}
    >
      <button type="button" role="menuitem" onClick={run(onRefresh)}>
        <RefreshCw size={15} />
        <span>새로고침</span>
      </button>
      <button type="button" role="menuitem" onClick={run(onRename)}>
        <Pencil size={15} />
        <span>이름 변경</span>
      </button>
      <button type="button" role="menuitem" disabled={!canResetName} onClick={run(onResetName)}>
        <RotateCcw size={15} />
        <span>제공자 제목 사용</span>
      </button>
      <button type="button" role="menuitem" onClick={run(onReveal)}>
        <FolderOpen size={15} />
        <span>파일 탐색기에서 열기</span>
      </button>
      <button type="button" role="menuitem" onClick={run(onCopyPath)}>
        <Copy size={15} />
        <span>경로 복사</span>
      </button>
      {onExportLog ? (
        <button type="button" role="menuitem" onClick={run(onExportLog)}>
          <Download size={15} />
          <span>스크롤백 저장…</span>
        </button>
      ) : null}
      {/* Every item needs its icon: the row is a grid whose first column is the 17px icon slot, and a
          label left without one falls into that slot one character per line. */}
      {onHandoff ? (
        <button type="button" role="menuitem" onClick={run(onHandoff)}>
          <Forward size={15} />
          <span>다른 세션에 인계…</span>
        </button>
      ) : null}
      {onFork ? (
        <button type="button" role="menuitem" onClick={run(onFork)}>
          <GitFork size={15} />
          <span>대화 분기…</span>
        </button>
      ) : null}
      <div className="context-menu-separator" role="separator" />
      <button type="button" role="menuitem" disabled={followUp === "continue"} onClick={run(() => onSetFollowUp("continue"))}>
        <Lock size={15} />
        <span>이어서 할 세션으로 표시</span>
      </button>
      <button type="button" role="menuitem" disabled={followUp === "done"} onClick={run(() => onSetFollowUp("done"))}>
        <CircleCheck size={15} />
        <span>끝냄으로 표시</span>
      </button>
      <button type="button" role="menuitem" disabled={followUp === undefined} onClick={run(() => onSetFollowUp(null))}>
        <Eraser size={15} />
        <span>표시 지우기</span>
      </button>
      <div className="context-menu-separator" role="separator" />
      <button
        type="button"
        role="menuitem"
        onClick={run(onToggleHidden)}
        title={SHELF_TEXT[hidden ? "hidden" : "active"].moveTitle}
      >
        {hidden ? <Eye size={15} /> : <EyeOff size={15} />}
        <span>{SHELF_TEXT[hidden ? "hidden" : "active"].move}</span>
      </button>
      <div className="context-menu-separator" role="separator" />
      <button type="button" role="menuitem" className="danger-item" onClick={run(onRemove)}>
        <Trash2 size={15} />
        <span>제거</span>
      </button>
    </div>
  );
}
