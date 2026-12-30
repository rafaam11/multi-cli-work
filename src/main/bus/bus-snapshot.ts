import type { BusNoteView, BusSnapshot } from "../../shared/bus-types";
import type { PeerCard, PeerScope } from "./peer-directory";
import type { TopicSample } from "./topic-bus";

/** Where the snapshot's pieces come from — the services `runtime.ts` already holds. */
export interface BusSnapshotSources {
  enabled(): boolean;
  cards(): Promise<Array<{ card: PeerCard; scope: PeerScope | null }>>;
  /** Ids of the sessions this one waits on. */
  waitingOn(sessionId: string): string[];
  subscriptions(sessionId: string): Array<{ id: string; pattern: string; once: boolean }>;
  overlaps(sessionId: string): Array<{ path: string; with: string }>;
  /** The remembered `note/…` samples. */
  notes(): TopicSample[];
}

function noteView(sample: TopicSample): BusNoteView {
  const value = sample.value as { text?: unknown; from?: unknown } | null;
  return {
    topic: sample.topic,
    text: value && typeof value.text === "string" ? value.text : JSON.stringify(sample.value) ?? "",
    from: value && typeof value.from === "string" ? value.from : null,
    at: new Date(sample.at).toISOString(),
  };
}

/** One look at the bus: every live agent session with what it does, waits on and listens to. */
export async function buildBusSnapshot(sources: BusSnapshotSources): Promise<BusSnapshot> {
  if (!sources.enabled()) return { enabled: false, sessions: [], notes: [] };
  const entries = await sources.cards();
  const labels = new Map(entries.map(({ card }) => [card.sessionId, card.label]));
  return {
    enabled: true,
    sessions: entries.map(({ card, scope }) => ({
      sessionId: card.sessionId,
      label: card.label,
      kind: card.kind,
      status: card.status,
      scopeKey: scope?.key ?? null,
      scopeName: scope?.name ?? null,
      folder: card.folder,
      doing: card.doing,
      since: card.since,
      waitingOn: sources.waitingOn(card.sessionId).map((sessionId) => ({ sessionId, label: labels.get(sessionId) ?? sessionId.slice(0, 8) })),
      subscriptions: sources.subscriptions(card.sessionId),
      overlaps: sources.overlaps(card.sessionId).map(({ path, with: other }) => ({ path, with: other })),
    })),
    notes: sources
      .notes()
      .sort((left, right) => right.at - left.at)
      .map(noteView),
  };
}
