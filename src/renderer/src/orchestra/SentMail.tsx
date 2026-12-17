import { movedAt } from "@shared/assistant-attention";
import { ASSISTANTS, type AssistantMail, type AssistantReplyLinks } from "@shared/assistant-types";
import { useMemo } from "react";
import { relativeTime } from "../session-labels";
import { AssistantLogo } from "./AssistantLogo";
import { toggleGroup, useCompose } from "./compose-store";
import { MailSections } from "./MailSections";
import { sentGroups, sentState, type SentItem } from "./sent-model";
import { WakeCopy } from "./WakeCopy";

export interface SentMailProps {
  mails: readonly AssistantMail[];
  links: AssistantReplyLinks;
  now: number;
  /** 보낸 일이 없을 때의 한 줄. */
  empty: string;
  /** 비서에게 줄 문구를 복사한다. 못 하면 이유와 함께 거절한다. */
  onCopy(mail: AssistantMail, text: string, link: string | null): Promise<void>;
  onOpenMail(mail: AssistantMail): void;
  /** 이 일을 나눈 방을 연다. 단톡방이 없는 화면에서는 주지 않는다. */
  onOpenRoom?(room: string): void;
}

interface SentCellProps extends Pick<SentMailProps, "now" | "onCopy" | "onOpenMail"> {
  item: SentItem;
  link: string | null;
}

/** 비서 하나에게 간 우편과 그 답. */
function SentCell({ item, link, now, onCopy, onOpenMail }: SentCellProps) {
  const { mail, replies } = item;
  const { name } = ASSISTANTS[item.assistant];
  return (
    <div className="orchestra-sent-cell" role="group" aria-label={name}>
      <p className="orchestra-sent-who">
        <AssistantLogo person={item.assistant} />
        <span>{name}</span>
        <b className={replies.length > 0 ? "need-answer" : `mail-${mail.status}`}>{sentState(item)}</b>
      </p>
      {replies.map((reply) => (
        <article key={reply.file}>
          <button type="button" className="orchestra-sent-reply" onClick={() => onOpenMail(reply)}>
            <span>{reply.title}</span>
            <time dateTime={movedAt(reply)}>{relativeTime(movedAt(reply), now)}</time>
          </button>
          <MailSections sections={reply.sections} />
        </article>
      ))}
      {replies.length === 0 ? <WakeCopy assistant={item.assistant} mail={mail} link={link} onCopy={onCopy} /> : null}
    </div>
  );
}

/** 같은 말을 받은 비서들의 상태와 답을 나란히 본다. 한 번에 보낸 우편이 한 묶음이다. */
export function SentMail({ mails, links, now, empty, onCopy, onOpenMail, onOpenRoom }: SentMailProps) {
  const groups = useMemo(() => sentGroups(mails), [mails]);
  const { openGroup, justSent } = useCompose();
  if (groups.length === 0) return <p className="orchestra-empty">{empty}</p>;
  return (
    <ul className="orchestra-rows orchestra-sent">
      {groups.map(({ group, title, when, room, items }) => (
        <li key={group}>
          <button type="button" className="orchestra-row" aria-expanded={group === openGroup} onClick={() => toggleGroup(group)}>
            <span className="orchestra-pair">
              {items.map((item) => (
                <AssistantLogo key={item.mail.file} person={item.assistant} />
              ))}
            </span>
            <span className="orchestra-row-copy">
              <span className="orchestra-row-title" title={title}>
                {title}
              </span>
              <span className="orchestra-row-route">
                {room === null ? null : "이어 말함. "}
                {items.map((item) => `${ASSISTANTS[item.assistant].name} ${sentState(item)}`).join(", ")}
              </span>
            </span>
            <span className="orchestra-row-state">{when}</span>
          </button>
          {group === openGroup ? (
            <div className="orchestra-sent-open">
              {group === justSent ? <p role="status">우편함 폴더에 넣었습니다. Drive 동기화 뒤 비서가 읽을 수 있습니다.</p> : null}
              <div className="orchestra-sent-cells">
                {items.map((item) => (
                  <SentCell key={item.mail.file} item={item} link={links[item.assistant]} now={now} onCopy={onCopy} onOpenMail={onOpenMail} />
                ))}
              </div>
              {onOpenRoom ? (
                <button type="button" className="orchestra-quiet" onClick={() => onOpenRoom(room ?? group)}>
                  방에서 보기
                </button>
              ) : null}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
