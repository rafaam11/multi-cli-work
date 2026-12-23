import { ArrowLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { movedAt, replyDraft } from "@shared/assistant-attention";
import { recentMails, roomsOf } from "@shared/assistant-rooms";
import type { AssistantMail, AssistantReplyLinks } from "@shared/assistant-types";
import type { RemoteAssistantSnapshot } from "@shared/remote-assistant-types";
import { ComposeActions, ComposeFields } from "../../orchestra/ComposeForm";
import { NEW_ROOM, type DraftKey, type SendMail } from "../../orchestra/compose-store";
import { MailList } from "../../orchestra/MailList";
import { MailSections } from "../../orchestra/MailSections";
import { mailsFor, personLabel, STATUS_LABEL } from "../../orchestra/orchestra-model";
import { RoomList } from "../../orchestra/RoomList";
import { SentMail } from "../../orchestra/SentMail";
import { relativeTime } from "../../session-labels";
import { copyText } from "../copy-text";
import { useModalFocus } from "../use-modal-focus";
import { MobileRoom } from "./MobileRoom";
import type { AssistantPage } from "./use-assistant-pages";
import "./mobile-assistants.css";

const LIST_LENGTH = 8;

/** 폰에서는 비서의 대화창을 열지 않는다. 문구만 복사한다. */
const NO_LINKS: AssistantReplyLinks = { pickle: null, muse: null, duet: null, dots: null };

/** 본 답은 PC에서만 기록하므로 폰의 방 목록에는 점을 찍지 않는다. */
const NO_MARKS: ReadonlySet<string> = new Set();

const PAGE_TITLE: Record<AssistantPage, string> = {
  list: "비서",
  compose: "우편 쓰기",
  room: "단톡방",
  mail: "우편",
};

interface MobileAssistantsProps {
  /** 마지막으로 받은 목록. 아직 없으면 null. */
  snapshot: RemoteAssistantSnapshot | null;
  /** 지금 연결에서 목록을 받았다. 다시 붙은 직후의 옛 목록으로는 우편을 넣지 않는다. */
  ready: boolean;
  /** 보기 전용 기기 — 읽기만 하고 우편을 쓰지 않는다. */
  readOnly?: boolean;
  reconnecting: boolean;
  now: number;
  page: AssistantPage;
  /** 열어 둔 방의 번호. */
  room: string | null;
  /** 방마다 쓰던 글이 따로라 보내기도 방마다 다르다. 방을 말하지 않으면 새 방이다. */
  send(key?: DraftKey): SendMail;
  noticeOf(key: DraftKey): string | null;
  onCompose(): void;
  onOpenRoom(id: string): void;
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
 * 폰의 비서 보기. 한 상자 안에서 목록, 우편 쓰기, 방, 우편 읽기 중 한 쪽만 보인다.
 * 승인 단추, 답장 칸, 폴더 경로는 없다. 쓰던 글은 compose-store에 있어 쪽을 오가도 남는다.
 */
export function MobileAssistants(props: MobileAssistantsProps) {
  const { snapshot, ready, readOnly = false, reconnecting, now, page, room: roomId, send, noticeOf } = props;
  const { onCompose, onOpenRoom, onOpenMail, onBack } = props;
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const previousPage = useRef(page);
  /** 목록과 방이 내려가 있던 자리. 그 위에 열린 쪽이 닫히면 그 자리로 돌아온다. */
  const tops = useRef({ list: 0, room: 0 });
  const shownPage = useRef(page);
  shownPage.current = page;

  const [reading, setReading] = useState<AssistantMail | null>(null);
  // 읽는 우편은 목록에 있는 동안 새것으로 바꾸고, 목록에서 빠지면 마지막으로 본 것을 그대로 둔다.
  const latest = reading && snapshot?.mails.find((mail) => mail.file === reading.file);
  if (latest && latest !== reading) setReading(latest);

  useModalFocus(panel, onBack);

  // 방은 맨 아래(마지막 말)부터 보이고, 그 위에 연 쪽을 닫으면 보던 자리로 돌아온다. 그 밖에는 맨 위로 간다.
  useLayoutEffect(() => {
    const from = previousPage.current;
    previousPage.current = page;
    const box = body.current;
    if (!box) return;
    if (page === "room" && from !== "mail") box.scrollTop = box.scrollHeight;
    else if ((page === "list" || page === "room") && (from === "mail" || from === "room"))
      box.scrollTop = tops.current[page];
    else box.scrollTop = 0;
  }, [page]);
  useEffect(() => back.current?.focus(), [page]);

  const problem = mailboxProblem(snapshot);
  const status = reconnecting ? "PC와 다시 연결하는 중" : problem;
  const waiting =
    status ?? (!ready ? "불러오는 중" : readOnly ? "보기 전용 기기라 우편을 쓸 수 없습니다" : null);
  const writable = waiting === null;

  const mails = snapshot?.mails;
  const rooms = useMemo(() => roomsOf(mails ?? []), [mails]);
  const room = rooms.find(({ id }) => id === roomId) ?? null;

  const keepPlace = () => {
    if (page === "list" || page === "room") tops.current[page] = body.current?.scrollTop ?? 0;
  };
  const openRoom = (id: string) => {
    keepPlace();
    onOpenRoom(id);
  };
  const openMail = (mail: AssistantMail) => {
    keepPlace();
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
        <h1>{page === "room" && room ? room.title : PAGE_TITLE[page]}</h1>
        {page === "list" && !readOnly ? (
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
                <section aria-label="단톡방" className="ma-rooms">
                  <h2>단톡방</h2>
                  {rooms.length === 0 ? (
                    <p className="orchestra-empty">아직 방이 없습니다. 우편을 쓰면 방이 생깁니다.</p>
                  ) : (
                    <RoomList
                      rooms={rooms}
                      current={null}
                      now={now}
                      marked={NO_MARKS}
                      limit={LIST_LENGTH}
                      onOpen={openRoom}
                    />
                  )}
                </section>
                <section aria-label="보낸 일">
                  <h2>보낸 일</h2>
                  <SentMail
                    mails={snapshot.mails}
                    links={NO_LINKS}
                    now={now}
                    empty="아직 보낸 일이 없습니다."
                    onCopy={copy}
                    onOpenMail={openMail}
                    onOpenRoom={openRoom}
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
            {waiting ? <p className="ma-status">{waiting}</p> : null}
            <ComposeActions
              writable={writable}
              send={send()}
              notice={noticeOf(NEW_ROOM)}
              // 넣는 동안 뒤로 나갔으면 보고 있는 쪽을 옮기지 않는다.
              onSent={() => {
                if (shownPage.current === "compose") onBack();
              }}
            />
          </>
        ) : null}
        {page === "room" && roomId !== null ? (
          <MobileRoom
            key={roomId}
            id={roomId}
            room={room}
            now={now}
            links={NO_LINKS}
            status={waiting}
            writable={writable}
            send={send(roomId)}
            notice={noticeOf(roomId)}
            scroller={body}
            onCopy={copy}
            onOpenMail={openMail}
          />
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
