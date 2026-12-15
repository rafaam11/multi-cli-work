import { ATTENTION_REASON, replyTarget, type AttentionQueue, type MailAttention } from "@shared/assistant-attention";
import type { AssistantMail } from "@shared/assistant-types";
import { relativeTime } from "../session-labels";
import { Panel } from "./AssistantDetail";
import { AssistantLogo } from "./AssistantLogo";
import { personLabel } from "./orchestra-model";

function Rows({ items, now, onOpen }: { items: readonly MailAttention[]; now: number; onOpen(mail: AssistantMail): void }) {
  return (
    <ul className="orchestra-rows">
      {items.map(({ mail, kind, since, answeredAt }) => {
        const target = replyTarget(mail);
        return (
          <li key={mail.file}>
            <button type="button" className={`orchestra-row need-${kind}`} onClick={() => onOpen(mail)}>
              <AssistantLogo person={target} />
              <span className="orchestra-row-copy">
                <span className="orchestra-row-title" title={mail.title}>
                  {mail.title}
                </span>
                <span className="orchestra-row-reason">
                  {personLabel(target)}, {ATTENTION_REASON[kind]}
                </span>
              </span>
              <span className="orchestra-row-state">
                {mail.priority === "high" ? <b>급함</b> : null}
                <span>{answeredAt ? `${relativeTime(answeredAt, now)} 답함` : relativeTime(since, now)}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** 내가 나설 우편을 급한 순서로. 답한 것은 비서가 반영할 때까지 아래에 남는다. */
export function AttentionPanel({ queue, now, onOpen, onClose }: {
  queue: AttentionQueue;
  now: number;
  onOpen(mail: AssistantMail): void;
  onClose(): void;
}) {
  return (
    <Panel title="내가 볼 것" onClose={onClose}>
      {queue.waiting.length > 0 ? (
        <Rows items={queue.waiting} now={now} onOpen={onOpen} />
      ) : (
        <p className="orchestra-empty">지금은 내가 나설 일이 없습니다.</p>
      )}
      {queue.answered.length > 0 ? (
        <section aria-label="답하고 기다리는 것" className="orchestra-answered">
          <h4>답하고 기다리는 것</h4>
          <Rows items={queue.answered} now={now} onOpen={onOpen} />
        </section>
      ) : null}
    </Panel>
  );
}
