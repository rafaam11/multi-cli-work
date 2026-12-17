import type { TerminalSessionView } from "@shared/api-types";
import { recentMails } from "@shared/assistant-rooms";
import {
  ASSISTANTS,
  type AssistantId,
  type AssistantMail,
  type AssistantReplyLinks,
  type AssistantSnapshot,
} from "@shared/assistant-types";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePrefersReducedMotion, useStoredFlag } from "../flow/use-flow-data";
import { useElementWidth } from "../use-element-width";
import { useLostFocus } from "../use-lost-focus";
import { useTransientSet } from "../use-transient-set";
import { AssistantDetail, MailDetail } from "./AssistantDetail";
import { AssistantStage, type ReplayElements } from "./AssistantStage";
import { AttentionPanel } from "./AttentionPanel";
import { ComposeMail } from "./ComposeMail";
import type { SendMail } from "./compose-store";
import { copyAndOpen } from "./copy-and-open";
import { MailList } from "./MailList";
import { dialPoint, layoutStage } from "./orchestra-layout";
import { buildStage, mailEvents, mailsFor, replayEvents, type MailEvent } from "./orchestra-model";
import { SentMail } from "./SentMail";
import { useNow, useWindowHidden } from "./use-assistants";
import { markMail, useAttentionQueue } from "./use-attention";

export const ASSISTANTS_MOTION_KEY = "mcw.assistants.motion";
const DAY_MS = 24 * 60 * 60_000;
/** orchestra.css의 비행 시간과 같다. */
const FLIGHT_MS = 1_500;
const ARRIVAL_MS = 1_100;
const REPLAY_MS = 14_000;
const DEFAULT_WIDTH = 1_000;
/** 내가 볼 것과 상세를 무대 안 오른쪽에 둘 수 있는 최소 폭. 이보다 좁으면 무대 위에 연다. */
const SIDE_DOCK_MIN_WIDTH = 820;
/** orchestra.css의 .orchestra-dock-side 폭과 바깥 여백. */
const SIDE_DOCK_WIDTH = 352;
const LIST_LENGTH = 8;

const sendMail: SendMail = (input) => window.multiCliWork.assistants.send(input);

/** 깨우는 말을 복사하고 대화창을 연 뒤, 내가 볼 것에서 내린다. */
const copyPointer = async (mail: AssistantMail, text: string, link: string | null) => {
  await copyAndOpen(mail, text, link);
  markMail(mail, "replied");
};

interface AssistantsViewProps {
  snapshot: AssistantSnapshot;
  sessions: readonly TerminalSessionView[];
  /** 비서에게 답할 때 여는 주소. */
  links: AssistantReplyLinks;
  /** 앱 설정이 움직임을 줄이라고 한다(애니메이션 줄이기, 시각 효과 최소). */
  reduceMotion: boolean;
  /** 보기 전환과 같은 줄에 이 보기의 버튼을 둘 자리. 없으면 무대 위에 그린다. */
  toolbar: HTMLElement | null;
  /** 알림을 눌러 열어 달라고 한 우편. 열고 나면 onRequestShown을 부른다. */
  requestedFile: string | null;
  onRequestShown(): void;
  onOpenFlow(): void;
}

type Replay = { events: ReturnType<typeof replayEvents>; until: number };

export function AssistantsView({
  snapshot,
  sessions,
  links,
  reduceMotion,
  toolbar,
  requestedFile,
  onRequestShown,
  onOpenFlow,
}: AssistantsViewProps) {
  const now = useNow();
  const [viewRef, width] = useElementWidth<HTMLDivElement>(DEFAULT_WIDTH);
  const [selected, setSelected] = useState<AssistantId | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  /** null이면 나설 일이 있을 때만 열려 있다. 내가 여닫은 뒤로는 그대로 둔다. */
  const [queueChoice, setQueueChoice] = useState<boolean | null>(null);
  const [composing, setComposing] = useState(false);
  /** 우편을 넣는 사이에 패널을 닫았는지는 넣기를 누른 때의 값으로 알 수 없다. */
  const composingNow = useRef(composing);
  composingNow.current = composing;
  const sentRef = useRef<HTMLElement>(null);
  const revealSent = useRef(false);
  const [motionOn, setMotionOn] = useStoredFlag(ASSISTANTS_MOTION_KEY, true);
  const [replay, setReplay] = useState<Replay | null>(null);
  const osReducedMotion = usePrefersReducedMotion();
  const paused = useWindowHidden();
  const still = !motionOn || reduceMotion || osReducedMotion;

  const { mails } = snapshot;
  const connection = snapshot.state === "ready" ? "connected" : snapshot.checkedAt === null ? "loading" : "missing";
  /** 보관한 지 오래된 내 우편은 "보낸 일"과 우편 상세에만 나온다. */
  const recent = useMemo(() => recentMails(mails, now), [mails, now]);
  const model = useMemo(() => buildStage(recent, now), [recent, now]);
  const lastDay = useMemo(() => replayEvents(recent, now), [recent, now]);
  const openMail = mails.find((mail) => mail.file === openFile) ?? null;
  const queue = useAttentionQueue(mails, now);
  const queueWanted = connection === "connected" && (queueChoice ?? queue.waiting.length + queue.answered.length > 0);
  const queueOpen = queueWanted && !composing && !openMail && !selected;
  const dockOpen = composing || openMail !== null || selected !== null || queueOpen;
  const sideDock = width >= SIDE_DOCK_MIN_WIDTH;
  const stageWidth = dockOpen && sideDock ? width - SIDE_DOCK_WIDTH : width;
  const layout = useMemo(() => layoutStage(stageWidth), [stageWidth]);

  useEffect(() => {
    if (requestedFile === null) return;
    setComposing(false);
    setOpenFile(requestedFile);
    onRequestShown();
  }, [requestedFile, onRequestShown]);

  const dockRef = useRef<HTMLDivElement>(null);
  const trackFocus = useLostFocus(dockRef);

  const closeDock = () => {
    setComposing(false);
    setOpenFile(null);
    setSelected(null);
    setQueueChoice(false);
  };

  // ── 날아가는 편지 ────────────────────────────────────────────────────────────────────────
  const { map: flights, flash: startFlight } = useTransientSet<string, MailEvent>(FLIGHT_MS);
  const { map: arrivals, flash: arrive } = useTransientSet<AssistantId, number>(ARRIVAL_MS);
  const sequence = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = useCallback((delayMs: number, work: () => void) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      work();
    }, delayMs);
    timers.current.add(timer);
  }, []);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);
  const launch = useCallback(
    (event: MailEvent) => {
      const id = ++sequence.current;
      startFlight(`${event.file}#${id}`, event);
      later(FLIGHT_MS, () => arrive(event.to, id));
    },
    [startFlight, arrive, later],
  );

  const seen = useRef<AssistantSnapshot | null>(null);
  const quiet = still || paused;
  useEffect(() => {
    const shown = { ...snapshot, mails: recentMails(snapshot.mails, Date.now()) };
    const events = mailEvents(seen.current, shown);
    seen.current = shown;
    if (quiet) return;
    events.forEach((event, index) => (index === 0 ? launch(event) : later(index * 260, () => launch(event))));
  }, [snapshot, quiet, launch, later]);

  // ── 지난 24시간 다시 보기 ────────────────────────────────────────────────────────────────
  const replayElements = useRef<ReplayElements>({ clock: null, sweep: null, ticks: [] });
  const replayLayout = useRef(layout);
  replayLayout.current = layout;
  useEffect(() => {
    if (!replay) return undefined;
    const startedAt = Date.now();
    let next = 0;
    let frame = 0;
    const step = () => {
      const progress = Math.min(1, (Date.now() - startedAt) / REPLAY_MS);
      const at = replay.until - DAY_MS * (1 - progress);
      const date = new Date(at);
      const { clock, sweep, ticks } = replayElements.current;
      if (clock) clock.textContent = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
      const [x, y] = dialPoint(replayLayout.current, date.getHours() * 60 + date.getMinutes(), 1.12);
      sweep?.setAttribute("x2", String(x));
      sweep?.setAttribute("y2", String(y));
      while (next < replay.events.length && replay.events[next].at <= at) {
        ticks[next]?.classList.add("passed");
        launch(replay.events[next]);
        next += 1;
      }
      if (progress < 1) frame = requestAnimationFrame(step);
      else later(FLIGHT_MS, () => setReplay(null));
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [replay, launch, later]);
  useEffect(() => {
    if (still) setReplay(null);
  }, [still]);

  const startReplay = () => {
    if (replay) return;
    const until = Date.now();
    closeDock();
    replayElements.current.ticks = [];
    setReplay({ events: replayEvents(recent, until), until });
  };

  const cannotWrite =
    connection !== "connected" ? "우편함을 연결하면 쓸 수 있습니다" : snapshot.writable ? null : "비서들의 우편함이 아닌 것 같습니다";
  const tools = (
    <div className="orchestra-tools">
      <button
        type="button"
        className="text-button"
        aria-pressed={composing}
        disabled={cannotWrite !== null}
        title={cannotWrite ?? undefined}
        onClick={() => {
          closeDock();
          setComposing(!composing);
        }}
      >
        우편 쓰기
      </button>
      <button
        type="button"
        className="text-button"
        disabled={still || lastDay.length === 0}
        title={still ? "움직임을 켜면 볼 수 있습니다" : lastDay.length === 0 ? "지난 24시간에 오간 일감이 없습니다" : undefined}
        onClick={startReplay}
      >
        {replay ? "다시 보는 중" : "지난 24시간 다시 보기"}
      </button>
      <button
        type="button"
        className="text-button"
        aria-pressed={!still}
        disabled={reduceMotion || osReducedMotion}
        title={reduceMotion || osReducedMotion ? "설정에서 움직임을 줄여 두었습니다" : undefined}
        onClick={() => setMotionOn(!motionOn)}
      >
        움직임
      </button>
    </div>
  );

  /** 한 단계 앞으로. 우편에서 비서나 내가 볼 것으로, 거기서 닫힘으로. */
  const stepBack = () => {
    if (composing) setComposing(false);
    else if (openMail) setOpenFile(null);
    else if (selected) setSelected(null);
    else setQueueChoice(false);
    if (openMail && !selected) setQueueChoice(true);
  };
  const showMail = (mail: AssistantMail) => {
    setComposing(false);
    setOpenFile(mail.file);
  };
  const showMailFromList = (mail: AssistantMail) => {
    showMail(mail);
    viewRef.current?.scrollIntoView?.({ block: "start", behavior: still ? "auto" : "smooth" });
  };
  /** 결과는 무대 아래의 보낸 일에 나온다. 그새 다른 것을 열었으면 그것을 그대로 둔다. */
  const showSent = () => {
    if (!composingNow.current) return;
    revealSent.current = true;
    setComposing(false);
  };
  // 쓰기 칸이 닫히고 보낸 일이 그려진 뒤의 자리로 간다. 닫히기 전에 움직이면 페이지가 짧아지면서 엉뚱한 곳에 멈춘다.
  useLayoutEffect(() => {
    if (composing || !revealSent.current) return;
    revealSent.current = false;
    sentRef.current?.scrollIntoView?.({ block: "nearest", behavior: still ? "auto" : "smooth" });
  }, [composing, still]);
  const panel = composing ? (
    <ComposeMail writable={cannotWrite === null} send={sendMail} onSent={showSent} onClose={closeDock} />
  ) : openMail ? (
    <MailDetail
      key={openMail.file}
      mail={openMail}
      attention={[...queue.waiting, ...queue.answered].find((item) => item.mail.file === openMail.file) ?? null}
      answered={queue.answered.some((item) => item.mail.file === openMail.file)}
      next={queue.waiting.find((item) => item.mail.file !== openMail.file)?.mail ?? null}
      links={links}
      now={now}
      onBack={stepBack}
      onOpenMail={showMail}
      onClose={closeDock}
    />
  ) : selected ? (
    <AssistantDetail assistant={selected} mails={mails} now={now} onOpenMail={showMail} onBack={stepBack} onClose={closeDock} />
  ) : queueOpen ? (
    <AttentionPanel queue={queue} now={now} onOpen={showMail} onClose={closeDock} />
  ) : null;
  const dock = panel ? (
    <div ref={dockRef} tabIndex={-1} className={sideDock ? "orchestra-dock-side" : "orchestra-dock-top"}>
      {panel}
    </div>
  ) : null;
  const disconnected = "우편함을 연결하면 보입니다.";

  return (
    <div
      ref={viewRef}
      className="orchestra"
      onFocus={trackFocus}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !dockOpen) return;
        event.stopPropagation();
        stepBack();
      }}
    >
      {toolbar ? createPortal(tools, toolbar) : tools}
      <div className="orchestra-scene">
        {sideDock ? null : dock}
        <AssistantStage
          model={model}
          layout={layout}
          connection={connection}
          sessions={sessions}
          selected={selected}
          waiting={queue.waiting.length}
          queueOpen={queueOpen}
          now={replay?.until ?? now}
          still={still}
          paused={paused}
          flights={flights}
          arrivals={arrivals}
          replay={replay?.events ?? null}
          replayElements={replayElements}
          onSelect={(assistant) => {
            setComposing(false);
            setSelected(selected === assistant && !openMail ? null : assistant);
            setOpenFile(null);
          }}
          onToggleQueue={() => {
            setComposing(false);
            setSelected(null);
            setOpenFile(null);
            setQueueChoice(!queueOpen);
          }}
          onOpenMail={showMail}
          onOpenFlow={onOpenFlow}
        />
        {sideDock ? dock : null}
        {connection === "missing" ? (
          <div className="orchestra-connect">
            <p>
              <b>비서 우편함이 이 PC에 연결되지 않았습니다</b>
              우편함 폴더를 이 PC의 Drive 계정에 편집자로 공유하고 바로가기를 만들면 일감이 나타납니다.
            </p>
            <button type="button" className="orchestra-primary" onClick={() => void window.multiCliWork.assistants.chooseFolder().catch(() => undefined)}>
              폴더 고르기
            </button>
          </div>
        ) : null}
      </div>
      <div className="orchestra-lists">
        <section aria-label={selected ? `${ASSISTANTS[selected].name} 일감` : "오간 일감"}>
          <h2>{selected ? `${ASSISTANTS[selected].name} 일감` : "오간 일감"}</h2>
          <MailList
            mails={mailsFor(recent, selected).slice(0, LIST_LENGTH)}
            now={now}
            empty={connection === "connected" ? "아직 오간 일감이 없습니다." : disconnected}
            onOpen={showMailFromList}
          />
          {snapshot.broken > 0 ? <p className="orchestra-broken">읽지 못한 파일 {snapshot.broken}개</p> : null}
        </section>
        <section ref={sentRef} aria-label="보낸 일">
          <h2>보낸 일</h2>
          <SentMail
            mails={mails}
            links={links}
            now={now}
            empty={connection === "connected" ? "아직 보낸 일이 없습니다." : disconnected}
            onCopy={copyPointer}
            onOpenMail={showMailFromList}
          />
        </section>
      </div>
    </div>
  );
}
