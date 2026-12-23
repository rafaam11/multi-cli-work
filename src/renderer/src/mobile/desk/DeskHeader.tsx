import { useState } from "react";
import { PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import type { RemoteClientState } from "../remote-client";
import { DeskMenu, DeskMenuItem } from "./DeskMenu";

const CONNECTION_TEXT: Record<RemoteClientState, string> = {
  connecting: "연결 중…",
  open: "연결됨",
  reconnecting: "다시 연결하는 중…",
  unauthorized: "연결이 해제되었습니다",
  incompatible: "호스트와 버전이 맞지 않습니다",
};

interface DeskHeaderProps {
  hostName: string;
  state: RemoteClientState;
  /** 지금 세션을 뺀 대기 세션 수. */
  waiting: number;
  onJumpWaiting(): void;
  listCollapsed: boolean;
  onToggleList(): void;
  /** 보기 전용 기기에는 없다. */
  onNewSession?: () => void;
  leaveLabel: string;
  onLeave(): void;
  /** 호스트가 흐름 보기를 지원할 때만 — 없으면 메뉴에 항목을 두지 않는다. */
  onShowFlow?: () => void;
}

/**
 * 원격 PC 창의 머리줄(28px): 호스트·연결, "대기 N", 목록 접기, 새 세션, ⋯. 목록 접기는 버튼뿐이다 —
 * Ctrl+B는 readline·Claude Code가 쓰는 키라 가로채지 않는다.
 */
export function DeskHeader({
  hostName,
  state,
  waiting,
  onJumpWaiting,
  listCollapsed,
  onToggleList,
  onNewSession,
  leaveLabel,
  onLeave,
  onShowFlow,
}: DeskHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const listLabel = listCollapsed ? "목록 펼치기" : "목록 접기";
  return (
    <header className="d-head">
      <span className={`m-conn m-conn-${state}`} aria-hidden="true" />
      <h1 className="d-host" title={hostName}>
        {hostName}
      </h1>
      <span className={state === "open" ? "d-conn-text" : "d-conn-text d-conn-warn"} role="status">
        {CONNECTION_TEXT[state]}
      </span>
      {waiting > 0 ? (
        <button type="button" className="d-waiting" title="다음 대기 세션으로" onClick={onJumpWaiting}>
          대기 {waiting}
        </button>
      ) : null}
      <span className="d-head-tools">
        <button
          type="button"
          className="d-icon"
          aria-label={listLabel}
          title={listLabel}
          aria-pressed={listCollapsed}
          onClick={onToggleList}
        >
          {listCollapsed ? <PanelLeftOpen size={14} aria-hidden="true" /> : <PanelLeftClose size={14} aria-hidden="true" />}
        </button>
        {onNewSession ? (
          <button
            type="button"
            className="d-icon"
            aria-label="새 세션"
            title="새 세션"
            aria-haspopup="dialog"
            disabled={state !== "open"}
            onClick={onNewSession}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        ) : null}
        <DeskMenu label="호스트 메뉴" open={menuOpen} onOpenChange={setMenuOpen}>
          {onShowFlow ? (
            <DeskMenuItem
              onSelect={() => {
                setMenuOpen(false);
                onShowFlow();
              }}
            >
              흐름 보기
            </DeskMenuItem>
          ) : null}
          <DeskMenuItem
            onSelect={() => {
              setMenuOpen(false);
              onLeave();
            }}
          >
            {leaveLabel}
          </DeskMenuItem>
        </DeskMenu>
      </span>
    </header>
  );
}
