import { movedAt } from "@shared/assistant-attention";
import { ASSISTANTS, type AssistantMail, type AssistantReplyLinks } from "@shared/assistant-types";
import { useMemo, useState } from "react";
import { errorMessage } from "../ipc-error";
import { relativeTime } from "../session-labels";
import { AssistantLogo } from "./AssistantLogo";
import { toggleGroup, useCompose } from "./compose-store";
import { MailSections } from "./MailSections";
import { sentGroups, sentState, type SentItem } from "./sent-model";

const POINTER = "우편함의 이 우편을 읽고 진행해 주세요.";

export interface SentMailProps {
  mails: readonly AssistantMail[];
  links: AssistantReplyLinks;
  now: number;
  /** 보낸 일이 없을 때의 한 줄. */
  empty: string;
  /** 비서에게 줄 문구를 복사한다. 못 하면 이유와 함께 거절한다. */
  onCopy(mail: AssistantMail, text: string, link: string | null): Promise<void>;
  onOpenMail(mail: AssistantMail): void;
}

interface SentCellProps extends Pick<SentMailProps, "now" | "onCopy" | "onOpenMail"> {
  item: SentItem;
  link: string | null;
}

/** 비서 하나에게 간 우편과 그 답. */
function SentCell({ item, link, now, onCopy, onOpenMail }: SentCellProps) {
  const { mail, replies } = item;
  const { name, opensMailbox } = ASSISTANTS[item.assistant];
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const copy = async () => {
    setError(null);
    setCopied(false);
    try {
      await onCopy(mail, POINTER, link);
      setCopied(true);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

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
      {replies.length === 0 ? (
        <>
          <p className="orchestra-sent-note">{opensMailbox ? "정해진 때 스스로 읽습니다" : "깨워야 읽습니다"}</p>
          <button type="button" className="text-button compact" onClick={() => void copy()}>
            {link ? "문구 복사하고 열기" : "문구 복사"}
          </button>
          {copied ? <p role="status">문구를 복사했습니다. 대화창에 붙여 넣어 보내면 됩니다.</p> : null}
          {error ? <p role="alert">{error}</p> : null}
        </>
      ) : null}
    </div>
  );
}

/** 같은 말을 받은 비서들의 상태와 답을 나란히 본다. 한 번에 보낸 우편이 한 묶음이다. */
export function SentMail({ mails, links, now, empty, onCopy, onOpenMail }: SentMailProps) {
  const groups = useMemo(() => sentGroups(mails), [mails]);
  const { openGroup, justSent } = useCompose();
  if (groups.length === 0) return <p className="orchestra-empty">{empty}</p>;
  return (
    <ul className="orchestra-rows orchestra-sent">
      {groups.map(({ group, title, when, items }) => (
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
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
