import type { TerminalSessionView } from "../../shared/api-types";
import { sessionLabel, type DeliveryQueue } from "../control/delivery-queue";
import { isLivePeer } from "./peer-directory";
import { sessionOfTopic, type TurnSample } from "./session-topics";
import { isTopicPattern, type TopicBus, type TopicSample } from "./topic-bus";

/**
 * The subscriptions agents make themselves (`jk_sub`). A sample on a subscribed topic is typed
 * into the subscriber's prompt through the delivery queue, so it arrives when the session is free.
 *
 * The cost of a subscription is the subscriber's context, so the defaults are frugal: a subscription
 * fires once unless asked otherwise, a lasting one delivers at most one sample per interval (the
 * latest wins), and a session holds only a handful.
 */
export interface TopicSubscriptionsOptions {
  bus: TopicBus;
  sessions(): TerminalSessionView[];
  delivery: Pick<DeliveryQueue, "enqueue">;
  isAgent(kind: string): boolean;
  /** Whether this session may hear about that one — the same scope as the peer digest. */
  sameScope(subscriber: string, other: string): boolean;
  idFactory(): string;
  now?(): number;
  /** Shortest gap between two deliveries of a lasting subscription. */
  minIntervalMs?: number;
}

export interface TopicSubscriptionView {
  id: string;
  pattern: string;
  once: boolean;
}

interface Entry extends TopicSubscriptionView {
  sessionId: string;
  stop(): void;
  lastAt: number | null;
  pending: TopicSample | null;
  timer: NodeJS.Timeout | null;
}

export const MAX_SUBSCRIPTIONS = 10;
const MAX_VALUE = 400;

export function renderSampleValue(value: unknown, limit = MAX_VALUE): string {
  const turn = value as Partial<TurnSample> | null;
  let text: string;
  if (typeof value === "string") text = value;
  else if (turn && typeof turn === "object" && (turn.phase === "prompt" || turn.phase === "reply")) {
    text = `${turn.phase === "prompt" ? "프롬프트 받음" : "턴 끝남"}: ${turn.text ?? "(내용 없음)"}`;
  } else if (value && typeof value === "object" && Array.isArray((value as { paths?: unknown }).paths)) {
    text = `고친 파일: ${(value as { paths: unknown[] }).paths.map(String).join(", ")}`;
  } else if (value && typeof value === "object" && typeof (value as { text?: unknown }).text === "string") {
    const note = value as { text: string; from?: unknown };
    text = typeof note.from === "string" ? `${note.text} (from ${note.from})` : note.text;
  } else text = JSON.stringify(value) ?? "";
  const points = [...text.replace(/\s+/g, " ").trim()];
  return points.length > limit ? `${points.slice(0, limit).join("")}…` : points.join("");
}

export class TopicSubscriptions {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;

  constructor(private readonly options: TopicSubscriptionsOptions) {
    this.now = options.now ?? Date.now;
  }

  subscribe(sessionId: string, pattern: string, once: boolean): TopicSubscriptionView {
    if (!isTopicPattern(pattern)) throw new Error(`토픽 패턴이 올바르지 않습니다: ${pattern}`);
    const session = this.options.sessions().find((candidate) => candidate.id === sessionId);
    if (!session || !isLivePeer(session) || !this.options.isAgent(session.kind)) {
      throw new Error("에이전트 세션만 토픽을 구독할 수 있습니다.");
    }
    const mine = this.list(sessionId);
    const same = mine.find((entry) => entry.pattern === pattern);
    if (same) this.remove(same.id);
    else if (mine.length >= MAX_SUBSCRIPTIONS) {
      throw new Error(`구독은 세션마다 ${MAX_SUBSCRIPTIONS}개까지입니다. jk_unsub로 정리하세요.`);
    }
    const id = this.options.idFactory();
    const entry: Entry = {
      id,
      sessionId,
      pattern,
      once,
      stop: this.options.bus.subscribe(pattern, (sample) => this.onSample(entry, sample)),
      lastAt: null,
      pending: null,
      timer: null,
    };
    this.entries.set(id, entry);
    return { id, pattern, once };
  }

  /** By subscription id or by pattern; returns how many were removed. */
  unsubscribe(sessionId: string, idOrPattern: string): number {
    const matching = [...this.entries.values()].filter(
      (entry) => entry.sessionId === sessionId && (entry.id === idOrPattern || entry.pattern === idOrPattern),
    );
    for (const entry of matching) this.remove(entry.id);
    return matching.length;
  }

  list(sessionId: string): TopicSubscriptionView[] {
    return [...this.entries.values()]
      .filter((entry) => entry.sessionId === sessionId)
      .map(({ id, pattern, once }) => ({ id, pattern, once }));
  }

  /** A session that ended hears nothing more. */
  dropSession(sessionId: string): void {
    for (const entry of [...this.entries.values()]) if (entry.sessionId === sessionId) this.remove(entry.id);
  }

  dispose(): void {
    for (const id of [...this.entries.keys()]) this.remove(id);
  }

  private remove(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.stop();
    if (entry.timer) clearTimeout(entry.timer);
    this.entries.delete(id);
  }

  private onSample(entry: Entry, sample: TopicSample): void {
    if (!this.entries.has(entry.id)) return;
    const about = sessionOfTopic(sample.topic);
    // Nobody needs news of itself, and a session outside the subscriber's scope stays out of sight.
    if (about !== null && (about === entry.sessionId || !this.options.sameScope(entry.sessionId, about))) return;
    if (entry.once) {
      this.remove(entry.id);
      this.deliver(entry, sample);
      return;
    }
    const interval = this.options.minIntervalMs ?? 30_000;
    const wait = entry.lastAt === null ? 0 : entry.lastAt + interval - this.now();
    if (wait <= 0) {
      this.deliver(entry, sample);
      return;
    }
    entry.pending = sample;
    if (entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      const pending = entry.pending;
      entry.pending = null;
      if (pending && this.entries.has(entry.id)) this.deliver(entry, pending);
    }, wait);
    entry.timer.unref?.();
  }

  private deliver(entry: Entry, sample: TopicSample): void {
    entry.lastAt = this.now();
    const sessions = this.options.sessions();
    const subscriber = sessions.find((session) => session.id === entry.sessionId);
    if (!subscriber || !isLivePeer(subscriber)) {
      this.remove(entry.id);
      return;
    }
    const about = sessionOfTopic(sample.topic);
    const peer = about === null ? undefined : sessions.find((session) => session.id === about);
    const who = peer ? ` ${sessionLabel(peer)} (${peer.kind})` : "";
    const text = `[topic ${sample.topic}${who}] ${renderSampleValue(sample.value)}`;
    void this.options.delivery
      .enqueue({ to: entry.sessionId, text, raw: true })
      .catch((error) => console.error("Failed to deliver a topic sample", error));
  }
}
