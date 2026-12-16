import { COMPOSE_ORDER, MESSAGE_LIMIT, TITLE_LIMIT, type SendMailResult } from "@shared/assistant-compose";
import { ASSISTANTS } from "@shared/assistant-types";
import { useId, type KeyboardEvent } from "react";
import { Panel } from "./AssistantDetail";
import { canSend, editDraft, sendDraft, useCompose } from "./compose-store";

interface ComposeMailProps {
  /** 지금 이 우편함에 쓸 수 있다. 패널을 연 뒤에 연결이 끊길 수도 있다. */
  writable: boolean;
  onSent(): void;
  onClose(): void;
}

const failure = ({ to, file, error }: SendMailResult) =>
  error === "conflict" ? `쓰다가 끊긴 파일이 있어 넣지 않았습니다: ${file}` : `${ASSISTANTS[to].name}에게 넣지 못했습니다.`;

/** Esc는 쓰던 글을 닫지 않는다. */
const keepOpen = (event: KeyboardEvent) => {
  if (event.key === "Escape") event.stopPropagation();
};

/** 같은 말을 여러 비서에게 한 번에 쓴다. 비서마다 우편 하나가 우편함에 들어가고, 읽는 것은 비서가 한다. */
export function ComposeMail({ writable, onSent, onClose }: ComposeMailProps) {
  const { draft, sending, retry, error } = useCompose();
  const formId = useId();
  const problems = sending ? [] : error ? [error] : (retry?.failed.map(failure) ?? []);

  return (
    <Panel
      title="우편 쓰기"
      onClose={onClose}
      footer={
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
            <button type="submit" form={formId} className="orchestra-primary" disabled={sending || !writable || !canSend(draft)}>
              {sending ? "넣는 중" : "우편 넣기"}
            </button>
          </div>
        </div>
      }
    >
      <form
        id={formId}
        className="orchestra-reply orchestra-compose"
        onSubmit={(event) => {
          event.preventDefault();
          void sendDraft().then((sent) => {
            if (sent) onSent();
          });
        }}
      >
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
                    editDraft({ to: event.target.checked ? [...draft.to, id] : draft.to.filter((other) => other !== id) })
                  }
                />
                <b>{ASSISTANTS[id].name}</b>
                <span>{ASSISTANTS[id].axis}</span>
                {done ? <em>넣음</em> : null}
              </label>
            );
          })}
        </fieldset>
        <label className="orchestra-field">
          제목
          <input
            type="text"
            maxLength={TITLE_LIMIT}
            value={draft.title}
            disabled={sending}
            onChange={(event) => editDraft({ title: event.target.value })}
            onKeyDown={keepOpen}
          />
        </label>
        <label className="orchestra-field">
          할 말
          <textarea
            rows={6}
            maxLength={MESSAGE_LIMIT}
            value={draft.message}
            disabled={sending}
            onChange={(event) => editDraft({ message: event.target.value })}
            onKeyDown={keepOpen}
          />
        </label>
        <label className="orchestra-check">
          <input type="checkbox" checked={draft.urgent} disabled={sending} onChange={(event) => editDraft({ urgent: event.target.checked })} />
          급함
        </label>
      </form>
    </Panel>
  );
}
