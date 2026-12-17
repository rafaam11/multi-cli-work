import { ArrowLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { movedAt, replyDraft } from "@shared/assistant-attention";
import { recentMails } from "@shared/assistant-rooms";
import type { AssistantMail, AssistantReplyLinks } from "@shared/assistant-types";
import type { RemoteAssistantSnapshot } from "@shared/remote-assistant-types";
import { ComposeActions, ComposeFields } from "../../orchestra/ComposeForm";
import type { SendMail } from "../../orchestra/compose-store";
import { MailList } from "../../orchestra/MailList";
import { MailSections } from "../../orchestra/MailSections";
import { mailsFor, personLabel, STATUS_LABEL } from "../../orchestra/orchestra-model";
import { SentMail } from "../../orchestra/SentMail";
import { relativeTime } from "../../session-labels";
import { copyText } from "../copy-text";
import { useModalFocus } from "../use-modal-focus";
import type { AssistantPage } from "./use-assistant-pages";
import "./mobile-assistants.css";

const LIST_LENGTH = 8;

/** 폰에서는 비서의 대화창을 열지 않는다. 문구만 복사한다. */
const NO_LINKS: AssistantReplyLinks = { pickle: null, muse: null, duet: null, dots: null };

const PAGE_TITLE: Record<AssistantPage, string> = { list: "비서", compose: "우편 쓰기", mail: "우편" };

interface MobileAssistantsProps {
  /** 마지막으로 받은 목록. 아직 없으면 null. */
  snapshot: RemoteAssistantSnapshot | null;
  /** 지금 연결에서 목록을 받았다. 다시 붙은 직후의 옛 목록으로는 우편을 넣지 않는다. */
  ready: boolean;
  reconnecting: boolean;
  now: number;
  page: AssistantPage;
  send: SendMail;
  notice: string | null;
  onCompose(): void;
  onOpenMail(): void;
  onBack(): void;
}

/** 우편함을 쓸 수 없는 까닭. 쓸 수 있으면 null. */
function mailboxProblem(snapshot: RemoteAssistantSnapshot | null): string | null {
  if (snapshot === null) return "불러오는 중";
  if (snapshot.state === "off") return "PC 설정에서 비서 우편함이 꺼져 있습니다.";
  if (snapshot.state === "missing") return "우편함을 연결하면 보입니다.";
  return snapshot.writable ? null : "비서들의 우편함이 아닌 것 같습니다";
}

/**
 * 폰의 비서 보기. 한 상자 안에서 목록, 우편 쓰기, 우편 읽기 중 한 쪽만 보인다.
 * 승인 단추, 답장 칸, 폴더 경로는 없다. 쓰던 글은 compose-store에 있어 쪽을 오가도 남는다.
 */
export function MobileAssistants(props: MobileAssistantsProps) {
  const { snapshot, ready, reconnecting, now, page, send, notice, onCompose, onOpenMail, onBack } = props;
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const previousPage = useRef(page);
  /** 우편을 열 때 목록이 내려가 있던 자리. */
  const listTop = useRef(0);
  const shownPage = useRef(page);
  shownPage.current = page;

  const [reading, setReading] = useState<AssistantMail | null>(null);
  // 읽는 우편은 목록에 있는 동안 새것으로 바꾸고, 목록에서 빠지면 마지막으로 본 것을 그대로 둔다.
  const latest = reading && snapshot?.mails.find((mail) => mail.file === reading.file);
  if (latest && latest !== reading) setReading(latest);

  useModalFocus(panel, onBack);

  // 우편을 읽고 돌아오면 보던 자리로, 그 밖에는 맨 위(방금 보낸 일)로 간다.
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = page === "list" && previousPage.current === "mail" ? listTop.current : 0;
    previousPage.current = page;
  }, [page]);
  useEffect(() => back.current?.focus(), [page]);

  const problem = mailboxProblem(snapshot);
  const status = reconnecting ? "PC와 다시 연결하는 중" : problem;

  const openMail = (mail: AssistantMail) => {
    listTop.current = body.current?.scrollTop ?? 0;
    setReading(mail);
    onOpenMail();
  };
  const copy = async (mail: AssistantMail, text: string) => {
    if (!copyText(replyDraft(mail, text))) throw new Error("문구를 복사하지 못했습니다.");
  };

  return (
    <div className="ma-screen" role="dialog" aria-modal="true" aria-label="비서" ref={panel}>
      <header className="ma-bar">
        <button type="button" className="ma-back" aria-label="뒤로" onClick={onBack} ref={back}>
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <h1>{PAGE_TITLE[page]}</h1>
        {page === "list" ? (
          <button type="button" className="ma-compose" disabled={problem !== null} onClick={onCompose}>
            우편 쓰기
          </button>
        ) : null}
      </header>
      <div className="ma-body" ref={body}>
        {page === "list" ? (
          <>
            {status ? <p className="ma-status">{status}</p> : null}
            {snapshot?.state === "ready" ? (
              <>
                {snapshot.broken > 0 ? <p className="orchestra-broken">읽지 못한 파일 {snapshot.broken}개</p> : null}
                <section aria-label="보낸 일">
                  <h2>보낸 일</h2>
                  <SentMail
                    mails={snapshot.mails}
                    links={NO_LINKS}
                    now={now}
                    empty="아직 보낸 일이 없습니다."
                    onCopy={copy}
                    onOpenMail={openMail}
                  />
                </section>
                <section aria-label="오간 일감">
                  <h2>오간 일감</h2>
                  <MailList
                    mails={mailsFor(recentMails(snapshot.mails, now), null).slice(0, LIST_LENGTH)}
                    now={now}
                    empty="아직 오간 일감이 없습니다."
                    onOpen={openMail}
                  />
                </section>
              </>
            ) : null}
          </>
        ) : null}
        {page === "compose" ? (
          <>
            <ComposeFields />
            {status || !ready ? <p className="ma-status">{status ?? "불러오는 중"}</p> : null}
            <ComposeActions
              writable={problem === null && ready && !reconnecting}
              send={send}
              notice={notice}
              // 넣는 동안 뒤로 나갔으면 보고 있는 쪽을 옮기지 않는다.
              onSent={() => {
                if (shownPage.current === "compose") onBack();
              }}
            />
          </>
        ) : null}
        {page === "mail" && reading ? (
          <article className="ma-mail">
            <h2>{reading.title}</h2>
            <p className="ma-mail-route">
              {personLabel(reading.from)}에서 {personLabel(reading.to)}에게
              <span>{relativeTime(movedAt(reading), now)}</span>
              <b className={`mail-${reading.status}`}>{STATUS_LABEL[reading.status]}</b>
            </p>
            <MailSections sections={reading.sections} />
          </article>
        ) : null}
        {page === "mail" && !reading ? <p className="orchestra-empty">목록에서 우편을 골라 주세요.</p> : null}
      </div>
    </div>
  );
}
