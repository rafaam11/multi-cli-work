import type { TerminalSessionView } from "../../shared/api-types";
import type { DeliveryRecord } from "../../shared/delivery-types";
import type { StatusChip } from "../../shared/terminal-types";
import { sessionLabel, type DeliveryQueue } from "../control/delivery-queue";
import { isLivePeer } from "./peer-directory";
import { sessionOfTopic, type StatusSample, type TurnSample } from "./session-topics";
import type { TopicBus, TopicSample } from "./topic-bus";

/**
 * Follows the work one session handed to another. When a session sends a prompt to a peer (`send`,
 * `spawn`, a board post addressed to it), it is subscribed — once — to the end of that peer's next
 * turn; when the turn ends, the reply comes back to the sender as a prompt of its own, so a sender
 * that stopped to wait is woken up and one that kept working hears of it at its next pause.
 *
 * A watch fires once and is gone, and a notice never creates a watch: two sessions cannot keep
 * waking each other without one of them sending again on purpose.
 */
export interface TaskWatcherOptions {
  bus: TopicBus;
  sessions(): TerminalSessionView[];
  delivery: Pick<DeliveryQueue, "enqueue" | "edit" | "held" | "onChange">;
  enabled(): boolean;
  /** Only an agent can be woken by a prompt, and only an agent ends a turn. */
  isAgent(kind: string): boolean;
  setChip(sessionId: string, chip: StatusChip): void;
  clearChips(sessionId: string, key: string): void;
  /** The set of watches changed — the peer digest mentions who a session waits on. */
  onChange?(): void;
  now?(): number;
  /** How long to wait for the reply's text after the status says the turn ended. */
  replyGraceMs?: number;
  expireMs?: number;
}

interface Watch {
  subscriber: string;
  target: string;
  /** The delivery that handed the work over; the watch is live once it is delivered. */
  deliveryId: string;
  createdAt: number;
  /** When the prompt reached the target; null while it is still held. */
  since: number | null;
  sawWorking: boolean;
  timer: NodeJS.Timeout | null;
}

export const WAIT_CHIP_KEY = "jk-wait";
const MAX_WATCHES_PER_SUBSCRIBER = 20;
const MAX_REPLY = 600;

function clip(text: string, limit: number): { text: string; cut: boolean } {
  const points = [...text.trim()];
  return points.length > limit ? { text: `${points.slice(0, limit).join("")}…`, cut: true } : { text: points.join(""), cut: false };
}

export class TaskWatcher {
  private readonly watches = new Set<Watch>();
  /** Notices still held for a subscriber: a second one is added to the first instead of queued. */
  private readonly notices = new Map<string, string>();
  private readonly unsubscribers: Array<() => void>;
  private readonly now: () => number;

  constructor(private readonly options: TaskWatcherOptions) {
    this.now = options.now ?? Date.now;
    this.unsubscribers = [
      options.bus.subscribe("session/*/status", (sample) => this.onStatus(sample)),
      options.bus.subscribe("session/*/turn", (sample) => this.onTurn(sample)),
      options.delivery.onChange((record) => this.onDelivery(record)),
    ];
  }

  /** `subscriber` handed work to `target` with this delivery. */
  watch(subscriber: string, record: DeliveryRecord): void {
    if (!this.options.enabled() || record.state === "failed" || record.state === "dropped") return;
    const target = record.to;
    if (subscriber === target) return;
    const sessions = this.options.sessions();
    const from = sessions.find((session) => session.id === subscriber);
    const to = sessions.find((session) => session.id === target);
    if (!from || !to || !isLivePeer(from) || !this.options.isAgent(from.kind) || !this.options.isAgent(to.kind)) return;
    // One watch per pair: a second send to the same peer waits for the turn that answers the latest.
    for (const existing of [...this.watches]) {
      if (existing.subscriber === subscriber && existing.target === target) this.remove(existing);
    }
    const mine = [...this.watches].filter((existing) => existing.subscriber === subscriber);
    if (mine.length >= MAX_WATCHES_PER_SUBSCRIBER) this.remove(mine[0]);
    this.watches.add({
      subscriber,
      target,
      deliveryId: record.id,
      createdAt: this.now(),
      since: record.state === "delivered" ? record.settledAt ?? this.now() : null,
      sawWorking: false,
      timer: null,
    });
    this.changed(subscriber);
  }

  /**
   * A session sent something itself. If the receiver was waiting on the sender, that message is the
   * answer — the automatic notice would only repeat it.
   */
  noteDirectSend(from: string, to: string): void {
    for (const watch of [...this.watches]) {
      if (watch.target === from && watch.subscriber === to && watch.since !== null) {
        this.remove(watch);
        this.changed(to);
      }
    }
  }

  /** Labels of the sessions this one is waiting on. */
  waitingOn(subscriber: string): string[] {
    const sessions = this.options.sessions();
    return [...this.watches]
      .filter((watch) => watch.subscriber === subscriber)
      .map((watch) => sessions.find((session) => session.id === watch.target))
      .filter((session): session is TerminalSessionView => session !== undefined)
      .map((session) => sessionLabel(session));
  }

  /** Ids of the sessions this one is waiting on. */
  targetsOf(subscriber: string): string[] {
    return [...this.watches].filter((watch) => watch.subscriber === subscriber).map((watch) => watch.target);
  }

  /** The person called it off: `subscriber` no longer hears when `target` finishes. */
  cancel(subscriber: string, target: string): boolean {
    const found = [...this.watches].filter((watch) => watch.subscriber === subscriber && watch.target === target);
    for (const watch of found) this.remove(watch);
    if (found.length > 0) this.changed(subscriber);
    return found.length > 0;
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    for (const watch of this.watches) if (watch.timer) clearTimeout(watch.timer);
    this.watches.clear();
  }

  private onDelivery(record: DeliveryRecord): void {
    if (record.state === "held") return;
    this.notices.forEach((id, subscriber) => {
      if (id === record.id) this.notices.delete(subscriber);
    });
    for (const watch of [...this.watches]) {
      if (watch.deliveryId !== record.id || watch.since !== null) continue;
      if (record.state === "delivered") watch.since = record.settledAt ?? this.now();
      else {
        // The work never reached the target; the sender already sees that outcome on its send.
        this.remove(watch);
        this.changed(watch.subscriber);
      }
    }
  }

  private onStatus(sample: TopicSample): void {
    const sessionId = sessionOfTopic(sample.topic);
    const status = sample.value as StatusSample;
    if (sessionId === null) return;
    this.expire();
    const gone = status === "exited" || status === "error" || status === "removed";
    for (const watch of [...this.watches]) {
      if (watch.subscriber === sessionId && gone) {
        this.remove(watch);
        this.changed(watch.subscriber);
        continue;
      }
      if (watch.target !== sessionId) continue;
      if (gone) {
        this.fire(watch, { kind: "gone", status });
        continue;
      }
      if (watch.since === null) continue;
      if (status === "working") {
        watch.sawWorking = true;
        if (watch.timer) clearTimeout(watch.timer);
        watch.timer = null;
      } else if ((status === "awaiting-input" || status === "idle") && watch.sawWorking && watch.timer === null) {
        // The turn ended. Its text arrives a moment later on the turn topic; without turn recording
        // it never does, and the notice goes out without it.
        watch.timer = setTimeout(() => this.fire(watch, { kind: "done", reply: this.latchedReply(watch) }), this.options.replyGraceMs ?? 4000);
        watch.timer.unref?.();
      }
    }
  }

  private onTurn(sample: TopicSample): void {
    const sessionId = sessionOfTopic(sample.topic);
    const turn = sample.value as TurnSample;
    if (sessionId === null || turn.phase !== "reply") return;
    for (const watch of [...this.watches]) {
      if (watch.target !== sessionId || watch.since === null) continue;
      // A reply from before the hand-over belongs to the turn the target was already in.
      if (Date.parse(turn.at) < watch.since) continue;
      this.fire(watch, { kind: "done", reply: turn });
    }
  }

  private latchedReply(watch: Watch): TurnSample | null {
    const sample = this.options.bus.last(`session/${watch.target}/turn`)[0]?.value as TurnSample | undefined;
    if (!sample || sample.phase !== "reply" || watch.since === null || Date.parse(sample.at) < watch.since) return null;
    return sample;
  }

  private fire(watch: Watch, outcome: { kind: "done"; reply: TurnSample | null } | { kind: "gone"; status: StatusSample }): void {
    if (!this.watches.has(watch)) return;
    this.remove(watch);
    this.changed(watch.subscriber);
    if (!this.options.enabled()) return;
    const sessions = this.options.sessions();
    const subscriber = sessions.find((session) => session.id === watch.subscriber);
    if (!subscriber || !isLivePeer(subscriber)) return;
    const target = sessions.find((session) => session.id === watch.target);
    const name = target ? `${sessionLabel(target)} (${target.kind})` : watch.target.slice(0, 8);
    let text: string;
    if (outcome.kind === "gone") {
      text = `[exit ${name}] 맡긴 세션이 끝났습니다 (${outcome.status}). 답변을 받지 못했을 수 있습니다.`;
    } else if (outcome.reply?.event === "Interrupt") {
      text = `[stopped ${name}] 맡긴 턴이 중단됐습니다. jk_read ${watch.target} 로 화면을 확인하세요.`;
    } else if (outcome.reply?.text) {
      const reply = clip(outcome.reply.text, MAX_REPLY);
      text = `[done ${name}] ${reply.text}${reply.cut || outcome.reply.text.includes("\n") ? `\n(전체 화면: jk_read ${watch.target})` : ""}`;
    } else {
      text = `[done ${name}] 맡긴 턴을 마쳤습니다. jk_read ${watch.target} 로 결과를 확인하세요.`;
    }
    void this.notify(watch.subscriber, text).catch((error) => console.error("Failed to deliver a task notice", error));
  }

  /** One held notice per subscriber: a later one joins it, so a busy session gets a single prompt. */
  private async notify(subscriber: string, text: string): Promise<void> {
    const pending = this.notices.get(subscriber);
    const held = pending ? this.options.delivery.held(subscriber).find((record) => record.id === pending) : undefined;
    if (held && (await this.options.delivery.edit(held.id, `${held.text}\n\n${text}`))) return;
    const record = await this.options.delivery.enqueue({ to: subscriber, text, raw: true });
    if (record.state === "held") this.notices.set(subscriber, record.id);
    else this.notices.delete(subscriber);
  }

  private expire(): void {
    const limit = this.now() - (this.options.expireMs ?? 6 * 60 * 60_000);
    for (const watch of [...this.watches]) {
      if (watch.createdAt >= limit) continue;
      this.remove(watch);
      this.changed(watch.subscriber);
    }
  }

  private remove(watch: Watch): void {
    if (watch.timer) clearTimeout(watch.timer);
    watch.timer = null;
    this.watches.delete(watch);
  }

  private changed(subscriber: string): void {
    const count = [...this.watches].filter((watch) => watch.subscriber === subscriber).length;
    if (count > 0) this.options.setChip(subscriber, { key: WAIT_CHIP_KEY, text: `대기 ${count}`, color: "blue" });
    else this.options.clearChips(subscriber, WAIT_CHIP_KEY);
    this.options.onChange?.();
  }
}
