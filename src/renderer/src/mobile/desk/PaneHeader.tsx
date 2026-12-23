import { useState } from "react";
import { GitBranch } from "lucide-react";
import { REMOTE_SESSION_NAME_MAX, type RemoteSessionSummary, type SizeOwner } from "@shared/remote-types";
import { FollowUpMark } from "../../FollowUpMark";
import { statusLabels } from "../../session-labels";
import { copyText } from "../copy-text";
import type { SizeMode } from "../core/size-policy";
import { projectLabel } from "../session-groups";
import { DeskMenu, DeskMenuItem, DeskMenuSeparator } from "./DeskMenu";

/** 크기를 쥔 쪽이 호스트 메인 창이면 이 값이다(size-arbiter). */
const HOST_OWNER = "desktop";

interface PaneHeaderProps {
  session: RemoteSessionSummary;
  /** 터미널이 알린 크기 상태와 크기를 쥔 쪽. */
  mode: SizeMode;
  owner: SizeOwner | null;
  pinned: boolean;
  /** 보기 전용 기기 — 세션을 바꾸는 조작을 두지 않는다. */
  viewOnly?: boolean;
  /** 입력이 막혀 있다. 크기도 제어권 띠에서 함께 가져오므로 크기 안내를 두지 않는다. */
  blocked?: boolean;
  onClaim(): void;
  onPinned(on: boolean): void;
  onRename(name: string): void;
  onStop(): void;
  onResume(): void;
  onRemove(): void;
  /** 메뉴·이름 바꾸기를 마쳤다 — 키보드를 터미널로 돌려준다. */
  onDone(): void;
}

/**
 * 터미널 칸 머리줄(24px): 점, 이름(두 번 눌러 바꾸기), 폴더·브랜치, 상태, 크기 안내, ⋯ 메뉴.
 * 세션마다 새로 만든다(key) — 이름 바꾸기·삭제 확인이 다른 세션으로 넘어가지 않게.
 */
export function PaneHeader({
  session,
  mode,
  owner,
  pinned,
  viewOnly = false,
  blocked = false,
  onClaim,
  onPinned,
  onRename,
  onStop,
  onResume,
  onRemove,
  onDone,
}: PaneHeaderProps) {
  const running = session.status !== "exited" && session.status !== "error";
  const [draftName, setRenaming] = useState<string | null>(null);
  const renaming = viewOnly ? null : draftName;
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);

  const setMenu = (open: boolean) => {
    setMenuOpen(open);
    if (!open) {
      setConfirmingRemove(false);
      setCopied(null);
    }
  };
  /** 항목을 고르면 메뉴를 닫고 키보드를 터미널로 돌려준다. */
  const choose = (action: () => void) => () => {
    setMenu(false);
    action();
    onDone();
  };
  const stopRenaming = () => {
    setRenaming(null);
    onDone();
  };

  return (
    <div className="d-pane-head">
      <span className={`m-dot m-dot-${session.status}`} aria-hidden="true" />
      {renaming !== null ? (
        <form
          className="d-rename"
          onSubmit={(event) => {
            event.preventDefault();
            // 그대로 두고 Enter면 바꾸지 않는다 — 자동 제목을 붙인 이름으로 굳히지 않게.
            const name = renaming.trim();
            if (name !== session.label) onRename(name);
            stopRenaming();
          }}
        >
          <input
            aria-label="세션 이름"
            autoFocus
            maxLength={REMOTE_SESSION_NAME_MAX}
            value={renaming}
            onChange={(event) => setRenaming(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") stopRenaming();
            }}
            onBlur={() => setRenaming(null)}
          />
        </form>
      ) : (
        <span
          className="d-pane-name"
          title={viewOnly ? session.label : `${session.label} — 두 번 눌러 이름 바꾸기`}
          onDoubleClick={viewOnly ? undefined : () => setRenaming(session.label)}
        >
          {session.label}
        </span>
      )}
      {renaming === null ? <FollowUpMark followUp={session.followUp} /> : null}
      <span className="d-pane-place" title={session.cwd ?? undefined}>
        {projectLabel(session)}
        {session.worktreeBranch ? (
          <span className="d-pane-branch">
            <GitBranch size={10} aria-hidden="true" />
            {session.worktreeBranch}
          </span>
        ) : null}
      </span>
      <span className={`m-status m-status-${session.status} d-pane-status`}>{statusLabels[session.status]}</span>
      <span className="d-pane-fill" />
      {mode === "yielded" && !blocked ? (
        <button type="button" className="d-size-notice" onClick={onClaim}>
          {owner === HOST_OWNER ? "호스트가 크기 사용 중 — 누르면 가져옴" : "다른 기기가 크기 사용 중 — 누르면 가져옴"}
        </button>
      ) : mode === "pinned" ? (
        <span className="d-pin-note" title="이 창에 맞추지 않고 호스트 크기 그대로 그립니다">
          호스트 크기 유지
        </span>
      ) : null}
      {viewOnly && !session.cwd ? null : (
      <DeskMenu label="세션 메뉴" open={menuOpen} onOpenChange={setMenu}>
        {viewOnly ? null : (
          <DeskMenuItem
            onSelect={() => {
              // 키보드는 터미널이 아니라 이름 칸으로 간다(autoFocus).
              setMenu(false);
              setRenaming(session.label);
            }}
          >
            이름 바꾸기
          </DeskMenuItem>
        )}
        {session.cwd ? (
          <DeskMenuItem
            onSelect={() => setCopied(copyText(session.cwd!))}
            note={copied === null ? null : <span role="status">{copied ? "복사했습니다" : "복사하지 못했습니다"}</span>}
          >
            경로 복사
          </DeskMenuItem>
        ) : null}
        {viewOnly ? null : (
          <>
            <DeskMenuItem checked={pinned} onSelect={choose(() => onPinned(!pinned))}>
              호스트 크기 유지
            </DeskMenuItem>
            <DeskMenuSeparator />
            {running ? (
              <DeskMenuItem onSelect={choose(onStop)}>중지</DeskMenuItem>
            ) : (
              <DeskMenuItem onSelect={choose(onResume)}>재시작</DeskMenuItem>
            )}
            <DeskMenuItem danger expanded={confirmingRemove} onSelect={() => setConfirmingRemove(true)}>
              삭제
            </DeskMenuItem>
            {confirmingRemove ? (
              <span className="d-menu-confirm">
                <DeskMenuItem onSelect={() => setConfirmingRemove(false)}>취소</DeskMenuItem>
                <DeskMenuItem danger onSelect={choose(onRemove)}>
                  정말 삭제
                </DeskMenuItem>
              </span>
            ) : null}
          </>
        )}
      </DeskMenu>
      )}
    </div>
  );
}
