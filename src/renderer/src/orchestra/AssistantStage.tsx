import type { TerminalSessionView } from "@shared/api-types";
import { movedAt } from "@shared/assistant-attention";
import { ASSISTANT_IDS, ASSISTANTS, type AssistantId, type AssistantMail } from "@shared/assistant-types";
import { User } from "lucide-react";
import { useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import appIcon from "../../../../build/icon.png";
import { relativeTime } from "../session-labels";
import { AssistantLogo } from "./AssistantLogo";
import {
  DIAL_RADIUS,
  dialPoint,
  letterPoint,
  linkPath,
  STAGE_HEIGHT,
  type StageLayout,
} from "./orchestra-layout";
import {
  personLabel,
  STATUS_LABEL,
  type AssistantLoad,
  type MailEvent,
  type StageLetter,
  type StageModel,
} from "./orchestra-model";

/** 다시 보기가 프레임마다 직접 고치는 요소들. 초당 60번 React를 거치지 않게 한다. */
export interface ReplayElements {
  clock: HTMLElement | null;
  sweep: SVGLineElement | null;
  ticks: (SVGLineElement | null)[];
}

interface AssistantStageProps {
  model: StageModel;
  layout: StageLayout;
  /** connected: 우편함을 읽었다. loading: 아직 읽기 전이다. */
  connection: "connected" | "loading" | "missing";
  sessions: readonly TerminalSessionView[];
  selected: AssistantId | null;
  /** 내가 나설 우편 수. */
  waiting: number;
  queueOpen: boolean;
  now: number;
  still: boolean;
  paused: boolean;
  flights: ReadonlyMap<string, MailEvent>;
  /** 편지가 막 도착한 비서. 값은 같은 비서가 연달아 빛날 때 움직임을 새로 시작하게 하는 번호다. */
  arrivals: ReadonlyMap<AssistantId, number>;
  /** 다시 보는 중이면 그 24시간의 일들. */
  replay: readonly (MailEvent & { at: number })[] | null;
  replayElements: MutableRefObject<ReplayElements>;
  onSelect(assistant: AssistantId): void;
  onToggleQueue(): void;
  onOpenMail(mail: AssistantMail): void;
  onOpenFlow(): void;
}

const who = (id: AssistantId) => `var(--assistant-${id})`;
const minuteOf = (at: number) => {
  const date = new Date(at);
  return date.getHours() * 60 + date.getMinutes();
};

function Envelope() {
  return (
    <svg viewBox="0 0 22 16" aria-hidden="true">
      <rect className="envelope" x="1" y="1" width="20" height="14" rx="3" />
      <path className="flap" d="M2.5 3.2 11 9.4 19.5 3.2" />
    </svg>
  );
}

function loadParts(load: AssistantLoad, opensMailbox: boolean) {
  return [
    load.working > 0 && { key: "working", text: `진행 ${load.working}` },
    // 우편함을 스스로 열지 않는 비서의 안 읽은 우편은 내가 알려 줄 때까지 그대로다.
    load.unread > 0 && (opensMailbox ? { key: "unread", text: `안 읽음 ${load.unread}` } : { key: "wake", text: `깨워야 함 ${load.unread}` }),
    load.blocked > 0 && { key: "blocked", text: `막힘 ${load.blocked}` },
  ].filter((part): part is { key: string; text: string } => part !== false);
}

const SESSION_PARTS = [
  ["working", "작업"],
  ["awaiting-input", "입력 대기"],
  ["awaiting-approval", "승인 대기"],
] as const;

function SessionsBox({ layout, sessions, onOpen }: { layout: StageLayout; sessions: readonly TerminalSessionView[]; onOpen(): void }) {
  const parts = SESSION_PARTS.map(([status, label]) => ({ status, label, count: sessions.filter((session) => session.status === status).length }))
    .filter((part) => part.count > 0);
  const [left, top] = layout.points.sessions;
  return (
    <button type="button" className="orchestra-sessions" style={{ left, top }} onClick={onOpen} title="흐름 보기로">
      {layout.small ? null : <img src={appIcon} alt="" draggable={false} />}
      <span>
        <b>이 PC의 세션 {sessions.length}개</b>
        {parts.length === 0
          ? "작업 중인 세션 없음"
          : parts.map((part, index) => (
              <span key={part.status}>
                {index > 0 ? ", " : ""}
                <i className={part.status}>
                  {part.label} {part.count}
                </i>
              </span>
            ))}
      </span>
    </button>
  );
}

export function AssistantStage({
  model,
  layout,
  connection,
  sessions,
  selected,
  waiting,
  queueOpen,
  now,
  still,
  paused,
  flights,
  arrivals,
  replay,
  replayElements,
  onSelect,
  onToggleQueue,
  onOpenMail,
  onOpenFlow,
}: AssistantStageProps) {
  const { points } = layout;
  const stageRef = useRef<HTMLElement>(null);
  const [tip, setTip] = useState<{ mail: AssistantMail; left: number; top: number } | null>(null);
  const connected = connection === "connected";
  const touches = (...ids: (AssistantId | null)[]) => (selected !== null && ids.includes(selected) ? " sel" : "");

  const showTip = (letter: StageLetter, target: HTMLElement) => {
    const stage = stageRef.current?.getBoundingClientRect();
    if (!stage) return;
    const box = target.getBoundingClientRect();
    const left = Math.max(140, Math.min(layout.width - 140, box.left - stage.left + box.width / 2));
    setTip({ mail: letter.mail, left, top: box.top - stage.top });
  };

  const className = [
    "orchestra-stage",
    connected ? "" : "offline",
    selected ? "focus" : "",
    replay ? "replaying" : "",
    still ? "still" : "",
    paused ? "paused" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section ref={stageRef} className={className} aria-label="비서 무대" style={{ height: STAGE_HEIGHT }}>
      <div className="orchestra-wash" />
      {ASSISTANT_IDS.map((id) => {
        const [x, y] = points[id];
        const load = model.assistants[id];
        const style = { left: x, top: y + 38, "--who": who(id), "--load": Math.min(1, 0.22 + load.held * 0.2) } as CSSProperties;
        const arrival = arrivals.get(id);
        return <div key={`${id}:${arrival ?? 0}`} className={arrival ? "orchestra-pool arrived" : "orchestra-pool"} style={style} />;
      })}

      <svg className="orchestra-floor" aria-hidden="true">
        <defs>
          {model.links.map(({ a, b }) => (
            <linearGradient
              key={`${a}-${b}`}
              id={`orchestra-${a}-${b}`}
              gradientUnits="userSpaceOnUse"
              x1={points[a][0]}
              y1={points[a][1]}
              x2={points[b][0]}
              y2={points[b][1]}
            >
              <stop offset="0" style={{ stopColor: who(a) }} />
              <stop offset="1" style={{ stopColor: who(b) }} />
            </linearGradient>
          ))}
        </defs>
        {replay ? <ReplayDial layout={layout} now={now} events={replay} elements={replayElements} /> : null}
        {model.links.map(({ a, b, traffic }) => (
          <path
            key={`${a}-${b}`}
            className={`orchestra-link${touches(a, b)}`}
            d={linkPath(layout, a, b)}
            stroke={`url(#orchestra-${a}-${b})`}
            strokeWidth={1 + Math.min(traffic, 8) * 0.9}
            opacity={traffic > 0 ? Math.min(0.9, 0.28 + traffic * 0.07) : 0.13}
          />
        ))}
        {model.flows.map(({ from, to }) => (
          <path key={`${from}>${to}`} className={`orchestra-link orchestra-flow${touches(from, to)}`} d={linkPath(layout, from, to)} />
        ))}
        <path className="orchestra-wire" d={`M${points.duet[0]} ${points.duet[1] + 148} L${points.sessions.join(" ")}`} />
        {model.letters
          .filter((letter) => letter.place === "me")
          .map((letter) => (
            <path key={letter.key} className="orchestra-tether" d={`M${points.me.join(" ")} L${points[letter.to].join(" ")}`} />
          ))}
      </svg>

      {ASSISTANT_IDS.map((id) => {
        const { name, nickname, axis, opensMailbox } = ASSISTANTS[id];
        const load = model.assistants[id];
        const parts = connected ? loadParts(load, opensMailbox) : [];
        const idle = connection === "loading" ? "읽는 중" : connected ? "맡은 일 없음" : "알 수 없음";
        const busy = load.working > 0;
        const side = id === "pickle" ? "right up" : id === "dots" ? (layout.small ? "left down" : "right down") : "below";
        return (
          <button
            key={id}
            type="button"
            className={`orchestra-who ${side}${busy ? " busy" : ""}${selected === id ? " sel" : ""}`}
            style={{ left: points[id][0], top: points[id][1], "--who": who(id) } as CSSProperties}
            aria-pressed={selected === id}
            aria-label={`${name}, ${parts.map((part) => part.text).join(", ") || idle}`}
            onClick={() => onSelect(id)}
          >
            <span className="orchestra-tile">
              {/* 물결은 하는 일이 있을 때만 퍼진다. */}
              {(busy ? [0, 1, 2] : [0]).map((index) => (
                <span key={index} className="orchestra-ripple" style={{ animationDelay: `${-index * 1.4}s` }} />
              ))}
              <AssistantLogo person={id} />
              {load.unread > 0 ? <span className="orchestra-badge">{load.unread}</span> : null}
            </span>
            <span className="orchestra-label">
              <strong>{name}</strong>
              <em>
                {nickname}, {axis}
              </em>
              <span className="orchestra-load">
                {parts.length === 0
                  ? idle
                  : parts.map((part, index) => (
                      <span key={part.key}>
                        {index > 0 ? ", " : ""}
                        <i className={part.key}>{part.text}</i>
                      </span>
                    ))}
              </span>
            </span>
          </button>
        );
      })}

      <button
        type="button"
        className={waiting > 0 ? "orchestra-me need" : "orchestra-me"}
        style={{ left: points.me[0], top: points.me[1] }}
        disabled={!connected}
        aria-expanded={queueOpen}
        aria-label={waiting > 0 ? `내가 볼 것 ${waiting}개` : connected ? "내가 볼 것 없음" : undefined}
        onClick={onToggleQueue}
      >
        <User size={22} strokeWidth={1.8} aria-hidden="true" />
        <b>{connected ? waiting : "?"}</b>
        <small>{connection === "loading" ? "읽는 중" : !connected ? "연결 안 됨" : waiting > 0 ? "내가 볼 것" : "볼 것 없음"}</small>
      </button>

      <SessionsBox layout={layout} sessions={sessions} onOpen={onOpenFlow} />

      {model.letters.map((letter) => {
        const { mail } = letter;
        const orbiting = letter.place === "orbit" && !still;
        // 도는 편지는 비서의 자리에 두고 orchestra.css의 궤도가 옮긴다.
        const [left, top] = orbiting ? points[letter.to] : letterPoint(layout, letter);
        const animationDelay = orbiting ? `${-letter.index * 3.6 - ASSISTANT_IDS.indexOf(letter.to) * 2.3}s` : undefined;
        const status = letter.place === "me" ? "review" : mail.status;
        return (
          <button
            // 자리가 바뀌면 새로 그린다. 궤도에서 선으로 옮길 때 무대 구석에서 미끄러져 오지 않게.
            key={`${letter.key}:${letter.place}:${orbiting}`}
            type="button"
            className={`orchestra-letter mail-${status}${orbiting ? " orbit" : ""}${touches(letter.from, letter.to)}`}
            style={{ left, top, animationDelay }}
            aria-label={`${personLabel(mail.from)}에서 ${personLabel(mail.to)}에게, ${mail.title}, ${STATUS_LABEL[status]}`}
            onClick={() => onOpenMail(mail)}
            onMouseEnter={(event) => showTip(letter, event.currentTarget)}
            onMouseLeave={() => setTip(null)}
            onFocus={(event) => showTip(letter, event.currentTarget)}
            onBlur={() => setTip(null)}
          >
            <Envelope />
            {letter.place === "line" ? <span className="orchestra-letter-tag">막힘</span> : null}
          </button>
        );
      })}

      <svg className="orchestra-air" aria-hidden="true">
        {[...flights].map(([key, flight]) => (
          <path
            key={key}
            className="orchestra-streak"
            d={linkPath(layout, flight.from, flight.to)}
            pathLength={1}
            style={{ "--streak": flight.kind === "done" ? "var(--mail-completed)" : who(flight.from) } as CSSProperties}
          />
        ))}
      </svg>
      {[...flights].map(([key, flight]) => (
        <span
          key={key}
          className={`orchestra-letter orchestra-flight mail-${flight.kind === "done" ? "completed" : "pending"}`}
          style={{ offsetPath: `path("${linkPath(layout, flight.from, flight.to)}")`, "--who": who(flight.from) } as CSSProperties}
          aria-hidden="true"
        >
          <Envelope />
        </span>
      ))}

      {replay ? (
        <div className="orchestra-clock">
          <b ref={(element) => void (replayElements.current.clock = element)} />
          지난 24시간 기록
        </div>
      ) : connected && !layout.small ? (
        <div className="orchestra-key" aria-hidden="true">
          <span>
            <span className="orchestra-badge">2</span>안 읽음
          </span>
          {(["in_progress", "review", "blocked"] as const).map((status) => (
            <span key={status} className={`orchestra-key-letter mail-${status}`}>
              <Envelope />
              {STATUS_LABEL[status]}
            </span>
          ))}
        </div>
      ) : null}

      {tip ? (
        <div className="orchestra-tip" style={{ left: tip.left, top: tip.top }} aria-hidden="true">
          <b>{tip.mail.title}</b>
          {personLabel(tip.mail.from)}에서 {personLabel(tip.mail.to)}에게, {relativeTime(movedAt(tip.mail), now)}
        </div>
      ) : null}
    </section>
  );
}

/** 나를 둘러싼 24시간 눈금. 다시 보는 동안에만 보인다. */
function ReplayDial({ layout, now, events, elements }: {
  layout: StageLayout;
  now: number;
  events: readonly (MailEvent & { at: number })[];
  elements: MutableRefObject<ReplayElements>;
}) {
  const [cx, cy] = layout.points.me;
  const [nowX, nowY] = dialPoint(layout, minuteOf(now), 1.06);
  return (
    <g>
      {[1, 1.12].map((scale) => (
        <ellipse key={scale} className="orchestra-dial" cx={cx} cy={cy} rx={DIAL_RADIUS.rx * scale} ry={DIAL_RADIUS.ry * scale} />
      ))}
      {[0, 6, 12, 18].map((hour) => {
        const [x, y] = dialPoint(layout, hour * 60, hour % 12 === 0 ? 1.27 : 1.2);
        return (
          <text key={hour} className="orchestra-hour" x={x} y={y + 4}>
            {hour}
          </text>
        );
      })}
      {events.map((event, index) => {
        const [x1, y1] = dialPoint(layout, minuteOf(event.at), 1);
        const [x2, y2] = dialPoint(layout, minuteOf(event.at), 1.12);
        return (
          <line
            key={`${event.file}:${event.kind}:${event.to}`}
            ref={(element) => void (elements.current.ticks[index] = element)}
            className="orchestra-tick"
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            style={{ stroke: event.kind === "done" ? "var(--mail-completed)" : who(event.from) }}
          />
        );
      })}
      <circle className="orchestra-now" cx={nowX} cy={nowY} r={4} />
      <line ref={(element) => void (elements.current.sweep = element)} className="orchestra-sweep" x1={cx} y1={cy} x2={nowX} y2={nowY} />
    </g>
  );
}
