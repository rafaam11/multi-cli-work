import { movedAt } from "@shared/assistant-attention";
import type { AssistantMail } from "@shared/assistant-types";
import { ArrowRight } from "lucide-react";
import { relativeTime } from "../session-labels";
import { AssistantLogo } from "./AssistantLogo";
import { personLabel, STATUS_LABEL } from "./orchestra-model";

interface MailListProps {
  mails: readonly AssistantMail[];
  now: number;
  /** 목록이 비었을 때의 한 줄. */
  empty: string;
  /** 받는 쪽이 이미 화면에 있으면(비서 상세) 보낸 쪽 로고만 그린다. */
  senderOnly?: boolean;
  onOpen(mail: AssistantMail): void;
}

export function MailList({ mails, now, empty, senderOnly = false, onOpen }: MailListProps) {
  if (mails.length === 0) return <p className="orchestra-empty">{empty}</p>;
  return (
    <ul className={senderOnly ? "orchestra-rows sender-only" : "orchestra-rows"}>
      {mails.map((mail) => (
        <li key={mail.file}>
          <button type="button" className="orchestra-row" onClick={() => onOpen(mail)}>
            <span className="orchestra-pair">
              <AssistantLogo person={mail.from} />
              {senderOnly ? null : (
                <>
                  <ArrowRight size={12} aria-hidden="true" />
                  <AssistantLogo person={mail.to} />
                </>
              )}
            </span>
            <span className="orchestra-row-copy">
              <span className="orchestra-row-title" title={mail.title}>
                {mail.title}
              </span>
              <span className="orchestra-row-route">
                {senderOnly ? `${personLabel(mail.from)}에게서` : `${personLabel(mail.from)}에서 ${personLabel(mail.to)}에게`}
              </span>
            </span>
            <span className="orchestra-row-state">
              <b className={`mail-${mail.status}`}>{STATUS_LABEL[mail.status]}</b>
              <span>{relativeTime(movedAt(mail), now)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
