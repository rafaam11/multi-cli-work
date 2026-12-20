import { COMPOSE_ORDER, MESSAGE_LIMIT, TITLE_LIMIT, type SendMailResult } from "@shared/assistant-compose";
import { ASSISTANTS } from "@shared/assistant-types";
import type { KeyboardEvent } from "react";
import { canSend, editDraft, NEW_ROOM, sendDraft, useCompose, type ComposeDraft, type DraftKey, type SendMail } from "./compose-store";

const failure = ({ to, file, error }: SendMailResult) =>
  error === "conflict" ? `쓰다가 끊긴 파일이 있어 넣지 않았습니다: ${file}` : `${ASSISTANTS[to].name}에게 넣지 못했습니다.`;

/** 공유 회의록을 켰을 때의 안내. 비서 서비스마다 같은 내용이 복제되므로 민감한 방에서는 끄게 한다. */
export const SHARED_COMPOSE_NOTE =
  "받는 비서가 이 방에서 다른 비서와 주고받은 우편까지 읽습니다. 회사·병원·개인 자료가 오간 방에서는 끄세요.";

/** Esc는 쓰던 글을 닫지 않는다. */
const keepOpen = (event: KeyboardEvent) => {
  if (event.key === "Escape") event.stopPropagation();
};

interface ComposeFieldsProps {
  /** 어느 글을 쓰는지. 빼면 새 방의 첫 우편이다. */
  draftKey?: DraftKey;
}

/**
 * 우편 쓰기의 칸들. PC의 패널과 폰 화면이 함께 쓴다.
 * form이 아니다. 넣은 우편은 되돌릴 수 없어 칸에서 누른 Enter로 들어가면 안 된다.
 */
export function ComposeFields({ draftKey }: ComposeFieldsProps) {
  const { draft, sending, retry } = useCompose(draftKey);
  const edit = (patch: Partial<ComposeDraft>) => editDraft(patch, draftKey);
  // 방의 제목은 첫 우편이 정한다.
  const inRoom = draftKey !== undefined && draftKey !== NEW_ROOM;
  return (
    <div className="orchestra-reply orchestra-compose">
      <fieldset>
        <legend>받는 비서</legend>
        {COMPOSE_ORDER.map((id) => {
          const done = retry?.done.includes(id) ?? false;
          return (
            <label key={id} className="orchestra-check">
              <input
                type="checkbox"
                checked={draft.to.includes(id)}
                disabled={sending || done}
                onChange={(event) =>
                  edit({ to: event.target.checked ? [...draft.to, id] : draft.to.filter((other) => other !== id) })
                }
              />
              <b>{ASSISTANTS[id].name}</b>
              <span>{ASSISTANTS[id].axis}</span>
              {done ? <em>넣음</em> : null}
            </label>
          );
        })}
      </fieldset>
      {inRoom ? null : (
        <label className="orchestra-field">
          제목
          <input
            type="text"
            maxLength={TITLE_LIMIT}
            value={draft.title}
            disabled={sending}
            onChange={(event) => edit({ title: event.target.value })}
            onKeyDown={keepOpen}
          />
        </label>
      )}
      <label className="orchestra-field">
        할 말
        <textarea
          rows={6}
          maxLength={MESSAGE_LIMIT}
          value={draft.message}
          disabled={sending}
          onChange={(event) => edit({ message: event.target.value })}
          onKeyDown={keepOpen}
        />
      </label>
      <label className="orchestra-check">
        <input type="checkbox" checked={draft.urgent} disabled={sending} onChange={(event) => edit({ urgent: event.target.checked })} />
        급함
      </label>
      {inRoom ? (
        <label className="orchestra-check">
          <input type="checkbox" checked={draft.shared} disabled={sending} onChange={(event) => edit({ shared: event.target.checked })} />
          공유 회의록
        </label>
      ) : null}
      {inRoom && draft.shared ? <p className="orchestra-reply-note">{SHARED_COMPOSE_NOTE}</p> : null}
    </div>
  );
}

interface ComposeActionsProps extends ComposeFieldsProps {
  /** 지금 이 우편함에 쓸 수 있다. 화면을 연 뒤에 연결이 끊길 수도 있다. */
  writable: boolean;
  send: SendMail;
  /** 지난 결과보다 먼저 알릴 말. 있으면 그것만 보인다. */
  notice?: string | null;
  onSent(): void;
}

/** 넣기 버튼과 그 결과. */
export function ComposeActions({ draftKey, writable, send, notice, onSent }: ComposeActionsProps) {
  const { draft, sending, retry, error } = useCompose(draftKey);
  const reason = notice ?? error;
  const problems = sending ? [] : reason ? [reason] : (retry?.failed.map(failure) ?? []);
  const submit = async () => {
    if (await sendDraft(send, draftKey)) onSent();
  };
  return (
    <div className="orchestra-reply">
      <p className="orchestra-reply-note">결제, 예약 확정, 외부 발송 승인은 대화창에서 직접 하세요.</p>
      {problems.length > 0 ? (
        <div role="alert">
          {problems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </div>
      ) : null}
      <div className="orchestra-reply-actions">
        <button type="button" className="orchestra-primary" disabled={sending || !writable || !canSend(draft)} onClick={() => void submit()}>
          {sending ? "넣는 중" : "우편 넣기"}
        </button>
      </div>
    </div>
  );
}
