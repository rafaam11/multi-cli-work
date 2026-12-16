import { approvalNeed, ATTENTION_REASON, movedAt, type AttentionKind, type MailAttention } from "@shared/assistant-attention";
import { ASSISTANTS, ME, type AssistantId, type AssistantMail, type AssistantReplyLinks } from "@shared/assistant-types";
import { ArrowLeft, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { errorMessage } from "../ipc-error";
import { relativeTime } from "../session-labels";
import { MailList } from "./MailList";
import { inboxOf, personLabel, STATUS_LABEL } from "./orchestra-model";
import { COPIED_NOTE, ReplyBox } from "./ReplyBox";
import { markMail } from "./use-attention";

/** 우편의 문단. 남이 쓴 글이므로 마크다운으로 풀지 않고 글자 그대로 보인다. */
export function MailSections({ sections }: { sections: AssistantMail["sections"] }) {
  if (sections.length === 0) return null;
  return (
    <dl className="orchestra-sections">
      {sections.map((section, index) => (
        <div key={index}>
          {section.heading ? <dt>{section.heading}</dt> : null}
          {section.body ? <dd>{section.body}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

export function Panel({ title, meta, onBack, onClose, footer, children }: {
  title: string;
  meta?: ReactNode;
  /** 앞 화면으로. 없으면 닫기만 있다. */
  onBack?(): void;
  onClose(): void;
  /** 늘 보이는 아래 칸. 본문만 스크롤된다. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <aside className="orchestra-detail" aria-label={title}>
      <header>
        {onBack ? (
          <button type="button" className="orchestra-icon-button" onClick={onBack} aria-label="목록으로">
            <ArrowLeft size={15} aria-hidden="true" />
          </button>
        ) : null}
        <h3>{title}</h3>
        <button type="button" className="orchestra-icon-button" onClick={onClose} aria-label="상세 닫기">
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <div className="orchestra-detail-body">
        {meta ? <p className="orchestra-detail-meta">{meta}</p> : null}
        {children}
      </div>
      {footer ? <footer>{footer}</footer> : null}
    </aside>
  );
}

/** 비서 하나가 받은 일감 가운데 아직 끝나지 않은 것. 승인을 기다리는 것도 들어 있다. */
export function AssistantDetail({ assistant, mails, now, onOpenMail, onBack, onClose }: {
  assistant: AssistantId;
  mails: readonly AssistantMail[];
  now: number;
  onOpenMail(mail: AssistantMail): void;
  onBack(): void;
  onClose(): void;
}) {
  const { name, nickname, axis, opensMailbox } = ASSISTANTS[assistant];
  const inbox = inboxOf(mails, assistant);
  return (
    <Panel
      title={name}
      meta={
        <>
          {nickname}, {axis}
          <br />
          받은 일감 {inbox.length}건
          {opensMailbox ? null : (
            <>
              <br />
              우편함을 스스로 열지 않아, 새 일감은 내가 알려 줘야 시작합니다.
            </>
          )}
        </>
      }
      onBack={onBack}
      onClose={onClose}
    >
      <MailList mails={inbox} now={now} empty="열려 있는 일감이 없습니다." senderOnly onOpen={onOpenMail} />
    </Panel>
  );
}

/** 내가 판단할 때 먼저 볼 문단을 앞으로. 막힌 사유는 요청 사항에 적는 것이 비서들의 규칙이다. */
function sectionsFor(mail: AssistantMail, kind: AttentionKind | null): AssistantMail["sections"] {
  const first = kind === "blocked" ? "요청 사항" : approvalNeed(mail) !== "none" || kind === "approve" ? "승인" : null;
  if (!first) return mail.sections;
  const isFirst = (section: { heading: string }) => section.heading.includes(first);
  return [...mail.sections.filter(isFirst), ...mail.sections.filter((section) => !isFirst(section))];
}

interface MailDetailProps {
  mail: AssistantMail;
  /** 내가 나서야 하는 이유와 때. 답했으면 그때까지 함께 온다. */
  attention: MailAttention | null;
  /** 답했고 비서의 반영을 기다린다. */
  answered: boolean;
  /** 이 우편 말고 내가 나설 다음 것. */
  next: AssistantMail | null;
  links: AssistantReplyLinks;
  now: number;
  onBack(): void;
  onOpenMail(mail: AssistantMail): void;
  onClose(): void;
}

/** 우편 하나. 본문은 비서가 쓴 자료라 마크다운으로 해석하지 않고 글자 그대로 보인다. */
export function MailDetail({ mail, attention, answered, next, links, now, onBack, onOpenMail, onClose }: MailDetailProps) {
  const [error, setError] = useState<string | null>(null);
  // 나에게 온 답장은 답하면 목록에서 바로 빠진다. 복사했다는 말과 되돌리기는 이 화면이 열린 동안만 보인다.
  const [copied, setCopied] = useState(false);
  const openFile = () => {
    setError(null);
    void window.multiCliWork.assistants.open(mail.file).catch((reason: unknown) => {
      setError(errorMessage(reason));
    });
  };
  const kind = attention?.kind ?? null;
  const finished = mail.status === "completed" || mail.status === "archived";

  const putBack = () => {
    markMail(mail, null);
    setCopied(false);
  };
  const closed = copied && mail.to === ME && !kind;

  const footer = answered || closed ? (
    <div className="orchestra-after" role="status">
      <p>
        {COPIED_NOTE}
        {closed ? null : " 비서가 우편을 고치면 목록에서 빠지고, 하루가 지나도 그대로면 다시 올라옵니다."}
      </p>
      <div className="orchestra-reply-actions">
        {next ? (
          <button type="button" className="orchestra-primary" onClick={() => onOpenMail(next)}>
            다음 것 보기
          </button>
        ) : null}
        <button type="button" className="orchestra-quiet" onClick={putBack}>
          다시 올리기
        </button>
      </div>
    </div>
  ) : !finished || kind ? (
    <ReplyBox
      mail={mail}
      kind={kind}
      links={links}
      onReplied={() => {
        markMail(mail, "replied");
        setCopied(true);
      }}
      onSeen={
        kind
          ? () => {
              markMail(mail, "seen");
              if (next) onOpenMail(next);
              else onBack();
            }
          : undefined
      }
    />
  ) : null;

  return (
    <Panel
      title={mail.title}
      meta={
        <>
          {personLabel(mail.from)}에서 {personLabel(mail.to)}에게, {relativeTime(movedAt(mail), now)}
          <br />
          <b className={kind ? `need-${kind}` : `mail-${mail.status}`}>{kind ? ATTENTION_REASON[kind] : STATUS_LABEL[mail.status]}</b>
          {kind === "wake" && approvalNeed(mail) === "partial" ? ". 일부 단계는 승인 대상입니다" : null}
          {attention?.answeredAt && !answered ? `. ${relativeTime(attention.answeredAt, now)} 답했지만 그대로입니다` : null}
        </>
      }
      onBack={onBack}
      onClose={onClose}
      footer={footer}
    >
      <MailSections sections={sectionsFor(mail, kind)} />
      <button type="button" className="orchestra-quiet" onClick={openFile}>
        파일 열기
      </button>
      {error ? <p role="alert">파일을 열지 못했습니다. {error}</p> : null}
    </Panel>
  );
}
