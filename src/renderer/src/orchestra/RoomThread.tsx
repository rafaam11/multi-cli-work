import { attentionFor } from "@shared/assistant-attention";
import { groupOfTask } from "@shared/assistant-compose";
import type { Room, RoomAnswer, RoomDelivery, RoomSaying } from "@shared/assistant-rooms";
import { ASSISTANTS, type AssistantMail, type AssistantReplyLinks } from "@shared/assistant-types";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { answerPreview } from "./answer-preview";
import { AssistantLogo } from "./AssistantLogo";
import { MailSections } from "./MailSections";
import { dayAndTime, sentState } from "./sent-model";
import { useSeen } from "./use-seen";
import { WakeCopy } from "./WakeCopy";

/** 이 안에 있으면 맨 아래를 보고 있는 것으로 친다. */
const BOTTOM_GAP = 40;

export interface RoomThreadProps {
  room: Room;
  now: number;
  /** 비서의 대화창. 하나도 없으면 문구 복사만 된다. */
  links: AssistantReplyLinks;
  onCopy(mail: AssistantMail, text: string, link: string | null): Promise<void>;
  onOpenMail(mail: AssistantMail): void;
  /** 답 말풍선이 화면에 보이면 한 번 부른다. 없으면 지켜보지 않는다. */
  onSeen?(mail: AssistantMail): void;
  /** 방금 모두 들어간 묶음. */
  justSent: string | null;
  /** 대화를 담아 스크롤하는 상자. 폰은 화면 전체가 한 상자로 움직인다. 없으면 대화 칸이 스스로 스크롤한다. */
  scroller?: RefObject<HTMLElement>;
}

interface DeliveryProps extends Pick<RoomThreadProps, "onCopy"> {
  delivery: RoomDelivery;
  link: string | null;
}

/** 같은 말을 받은 비서 하나의 상태. */
function Delivery({ delivery, link, onCopy }: DeliveryProps) {
  const { assistant, mail, replies, followedUp } = delivery;
  const { name } = ASSISTANTS[assistant];
  const answered = replies.length > 0;
  const passed = !answered && followedUp;
  return (
    <div className="orchestra-delivery" role="group" aria-label={name}>
      <p className="orchestra-sent-who">
        <AssistantLogo person={assistant} />
        <span>{name}</span>
        <b className={answered ? "need-answer" : passed ? undefined : `mail-${mail.status}`}>
          {passed ? "이어 말함" : sentState(delivery)}
        </b>
      </p>
      {answered || passed ? null : (
        <>
          {mail.status === "review" ? <p className="orchestra-sent-note">승인은 대화창에서</p> : null}
          <WakeCopy assistant={assistant} mail={mail} link={link} onCopy={onCopy} />
        </>
      )}
    </div>
  );
}

interface SayingProps extends Pick<RoomThreadProps, "links" | "onCopy"> {
  saying: RoomSaying;
  sentNow: boolean;
}

function Saying({ saying, sentNow, links, onCopy }: SayingProps) {
  return (
    <article className="orchestra-bubble is-mine" aria-label="나">
      <header>
        {saying.urgent ? <b className="orchestra-bubble-urgent">급함</b> : null}
        {saying.shared ? <b className="orchestra-bubble-shared">공유</b> : null}
        <time dateTime={saying.sentAt}>{dayAndTime(saying.sentAt, true)}</time>
      </header>
      <p className="orchestra-bubble-words">{saying.message}</p>
      {sentNow ? <p role="status">우편함 폴더에 넣었습니다. Drive 동기화 뒤 비서가 읽을 수 있습니다.</p> : null}
      <div className="orchestra-deliveries">
        {saying.deliveries.map((delivery) => (
          <Delivery key={delivery.mail.file} delivery={delivery} link={links[delivery.assistant]} onCopy={onCopy} />
        ))}
      </div>
    </article>
  );
}

/** 답이 어느 말에 대한 것인지. 우편함에서 사라진 첫 우편의 답이면 그렇게 적는다. */
function quoteOf({ saying, mail }: RoomAnswer, room: Room): string {
  if (saying) return saying.message.trim().split("\n")[0];
  return room.cut && groupOfTask(mail.parentTask) === room.id
    ? "지금은 보이지 않는 말의 답입니다."
    : "어느 말의 답인지 적혀 있지 않습니다.";
}

interface AnswerProps extends Pick<RoomThreadProps, "room" | "now" | "onOpenMail" | "onSeen"> {
  answer: RoomAnswer;
  /** 접거나 펼쳐 높이가 달라진 뒤. */
  onFold(): void;
}

function Answer({ answer, room, now, onOpenMail, onSeen, onFold }: AnswerProps) {
  const { assistant, mail } = answer;
  const { name } = ASSISTANTS[assistant];
  const [open, setOpen] = useState(false);
  const bubble = useRef<HTMLElement>(null);
  useSeen(bubble, mail, onSeen);

  const preview = answerPreview(mail.sections);
  const need = attentionFor(mail, now)?.kind;
  const fold = () => {
    flushSync(() => setOpen(!open));
    onFold();
  };

  return (
    <article ref={bubble} className="orchestra-bubble" aria-label={`${name}의 답`}>
      <header>
        <AssistantLogo person={assistant} />
        <span>{name}</span>
        <time dateTime={mail.sentAt}>{dayAndTime(mail.sentAt, mail.sentAtExact)}</time>
      </header>
      <p className={answer.saying ? "orchestra-bubble-quote" : "orchestra-bubble-quote is-missing"}>{quoteOf(answer, room)}</p>
      {need === "approve" || need === "next-step" ? <p className="orchestra-bubble-need">승인은 대화창에서</p> : null}
      {need === "blocked" ? <p className="orchestra-bubble-need is-blocked">막힘</p> : null}
      {preview.sections.length === 0 ? (
        <p className="orchestra-sent-note">본문이 없습니다. 우편에서 확인하세요.</p>
      ) : (
        <MailSections sections={open ? mail.sections : preview.sections} />
      )}
      <footer>
        {preview.more ? (
          <button type="button" className="text-button compact" aria-expanded={open} onClick={fold}>
            {open ? "접기" : "더 보기"}
          </button>
        ) : null}
        <button type="button" className="text-button compact" onClick={() => onOpenMail(mail)}>
          우편 열기
        </button>
      </footer>
    </article>
  );
}

const keyOf = (entry: RoomSaying | RoomAnswer) => (entry.kind === "mine" ? entry.group : entry.mail.file);

/** 방 하나의 대화. 내 말은 오른쪽, 비서의 답은 왼쪽에 시간순으로 놓인다. */
export function RoomThread({ room, now, links, onCopy, onOpenMail, onSeen, justSent, scroller }: RoomThreadProps) {
  const log = useRef<HTMLDivElement>(null);
  const scrolling = scroller ?? log;
  const atBottom = useRef(true);
  const followed = useRef<string | null>(null);

  const measure = useCallback(() => {
    const box = scrolling.current;
    if (box) atBottom.current = box.scrollHeight - box.clientHeight - box.scrollTop <= BOTTOM_GAP;
  }, [scrolling]);

  useEffect(() => {
    const box = scrolling.current;
    box?.addEventListener("scroll", measure, { passive: true });
    return () => box?.removeEventListener("scroll", measure);
  }, [measure, scrolling]);

  const shown = room.entries.map(keyOf).join("\n");
  const arrived = justSent !== null && room.entries.some((entry) => entry.kind === "mine" && entry.group === justSent);
  // 읽던 자리는 그대로 두고, 맨 아래를 보고 있었거나 내가 방금 넣은 말이 나타났을 때만 내려간다.
  useLayoutEffect(() => {
    const box = scrolling.current;
    if (!box) return;
    const mineJustArrived = arrived && followed.current !== justSent;
    if (arrived) followed.current = justSent;
    if (!atBottom.current && !mineJustArrived) return;
    box.scrollTop = box.scrollHeight;
    atBottom.current = true;
  }, [shown, arrived, justSent, scrolling]);

  return (
    <div ref={log} className="orchestra-thread" role="log" aria-label={`${room.title} 대화`} tabIndex={scroller ? undefined : 0}>
      {room.cut ? <p className="orchestra-thread-cut">앞부분은 30일이 지나 보이지 않습니다.</p> : null}
      {room.entries.map((entry) =>
        entry.kind === "mine" ? (
          <Saying key={keyOf(entry)} saying={entry} sentNow={entry.group === justSent} links={links} onCopy={onCopy} />
        ) : (
          <Answer key={keyOf(entry)} answer={entry} room={room} now={now} onOpenMail={onOpenMail} onSeen={onSeen} onFold={measure} />
        ),
      )}
    </div>
  );
}
