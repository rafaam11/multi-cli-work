import { Ellipsis, Keyboard, Menu } from "lucide-react";
import type { RemoteSessionSummary } from "@shared/remote-types";
import { FollowUpMark } from "../../FollowUpMark";
import { statusLabels } from "../../session-labels";
import { projectLabel } from "../session-groups";
import { phoneQuickKeys, QUICK_KEYS } from "../terminal-input";

export interface BottomBarProps {
  session: RemoteSessionSummary;
  approval: boolean;
  showDrawerButton: boolean;
  waiting: number;
  composerOpen: boolean;
  onDrawer(): void;
  onJumpWaiting(): void;
  /** 보기 전용 기기에는 없다. */
  onToggleComposer?: () => void;
  onMenu(): void;
  onKey(data: string): void; // 승인 키 → TerminalViewHandle.send
}

const ENTER = QUICK_KEYS.find((key) => key.label === "Enter")!;
/** 승인을 기다릴 때 막대에 서는 키: 답하는 키(1·2·3·Esc)와 ⏎. */
const APPROVAL_KEYS = [...phoneQuickKeys(true).filter((key) => key.hot), { ...ENTER, label: "⏎" }];

/**
 * 폰의 유일한 크롬 — 아래 막대(28px). 평소에는 점·이름·폴더/브랜치·"대기 N"·⌨·⋯이고, 승인을 기다리면
 * 같은 자리가 1·2·3·Esc·⏎가 된다. ☰(서랍)는 좁은 화면에서만 맨 앞에 선다 — 레일이면 목록이 옆에 있다
 * (`showDrawerButton`). 막대 요소는 하나라 높이가 바뀌지 않는다(바뀌면 터미널이 다시 잰다).
 */
export function BottomBar({
  session,
  approval,
  showDrawerButton,
  waiting,
  composerOpen,
  onDrawer,
  onJumpWaiting,
  onToggleComposer,
  onMenu,
  onKey,
}: BottomBarProps) {
  const place = [projectLabel(session), session.worktreeBranch].filter(Boolean).join(" · ");
  return (
    <div className={approval ? "p-bar p-bar-approval" : "p-bar"}>
      {showDrawerButton ? (
        <button type="button" className="p-bar-icon" aria-label="목록 열기" aria-haspopup="dialog" onClick={onDrawer}>
          <Menu size={16} aria-hidden="true" />
        </button>
      ) : null}
      <span className={`m-dot m-dot-${session.status}`} role="img" aria-label={statusLabels[session.status]} />
      {approval ? (
        <span className="p-bar-keys" role="group" aria-label="승인 키">
          {APPROVAL_KEYS.map((key) => (
            <button type="button" key={key.ariaLabel} className="p-key" aria-label={key.ariaLabel} onClick={() => onKey(key.data)}>
              {key.label}
            </button>
          ))}
        </span>
      ) : (
        <>
          <span className="p-bar-name" title={session.label}>
            {session.label}
          </span>
          <FollowUpMark followUp={session.followUp} />
          <span className="p-bar-place" title={session.cwd ?? place}>
            {place}
          </span>
          {waiting > 0 ? (
            <button type="button" className="p-bar-waiting" title="다음 대기 세션으로" onClick={onJumpWaiting}>
              대기 {waiting}
            </button>
          ) : null}
          {/* 이름 "입력"은 title로 준다 — aria-label이면 입력 패널의 입력창(aria-label "입력")과 getByLabel이 겹친다. */}
          {onToggleComposer ? (
            <button type="button" className="p-bar-icon" title="입력" aria-pressed={composerOpen} onClick={onToggleComposer}>
              <Keyboard size={16} aria-hidden="true" />
            </button>
          ) : null}
        </>
      )}
      <button type="button" className="p-bar-icon" aria-label="세션 메뉴" aria-haspopup="dialog" onClick={onMenu}>
        <Ellipsis size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
