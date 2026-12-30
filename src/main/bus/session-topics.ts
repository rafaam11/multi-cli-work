import type { LocalSessionRecord } from "../../shared/handoff-types";
import type { TerminalStatus } from "../../shared/terminal-types";
import type { TopicBus } from "./topic-bus";

/** The topics the app itself publishes about a session. */
export const statusTopic = (sessionId: string): string => `session/${sessionId}/status`;
export const turnTopic = (sessionId: string): string => `session/${sessionId}/turn`;

/** `session/<id>/...` → the id; null for any other topic. */
export function sessionOfTopic(topic: string): string | null {
  const parts = topic.split("/");
  return parts[0] === "session" && parts.length >= 2 && parts[1] !== "*" ? parts[1] : null;
}

export type StatusSample = TerminalStatus | "removed";

/** One half of a turn: the prompt a session received, or the reply it ended the turn with. */
export interface TurnSample {
  phase: "prompt" | "reply";
  at: string;
  /** Null for a reply without text: an interrupted turn, or a stop the CLI gave no message for. */
  text: string | null;
  /** The hook event that ended the turn (`Stop`, `StopFailure`, `Interrupt`). */
  event?: string;
}

type TurnRecord = Pick<LocalSessionRecord, "sessionId" | "lastPrompt" | "lastReply">;

/**
 * Turns the turn record (re-read on every refresh, changed or not) into samples: a prompt or a reply
 * is published once, when its timestamp is new.
 */
export class TurnPublisher {
  private readonly seen = new Map<string, { prompt: string | null; reply: string | null }>();

  constructor(private readonly bus: TopicBus) {}

  publish(record: TurnRecord): void {
    const seen = this.seen.get(record.sessionId) ?? { prompt: null, reply: null };
    const samples: TurnSample[] = [];
    if (record.lastPrompt && record.lastPrompt.at !== seen.prompt) {
      samples.push({ phase: "prompt", at: record.lastPrompt.at, text: record.lastPrompt.text });
    }
    if (record.lastReply && record.lastReply.at !== seen.reply) {
      samples.push({ phase: "reply", at: record.lastReply.at, text: record.lastReply.text, event: record.lastReply.event });
    }
    this.seen.set(record.sessionId, { prompt: record.lastPrompt?.at ?? null, reply: record.lastReply?.at ?? null });
    // In the order they happened, so the remembered value is the later one.
    samples.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
    for (const sample of samples) this.bus.publish(turnTopic(record.sessionId), sample);
  }

  forget(sessionId: string): void {
    this.seen.delete(sessionId);
  }
}
