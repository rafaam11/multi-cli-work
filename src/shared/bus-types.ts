import type { TerminalStatus } from "./terminal-types";

/** What the session bus knows, laid out for the person watching it (도구 › 세션 버스 현황). */
export interface BusSessionView {
  sessionId: string;
  label: string;
  kind: string;
  status: TerminalStatus;
  /** Sessions with the same key see each other; null for a session outside every folder. */
  scopeKey: string | null;
  /** The work project's name; null when the scope is a single folder. */
  scopeName: string | null;
  folder: string | null;
  /** First line of the session's last prompt. */
  doing: string | null;
  since: string | null;
  /** The sessions whose answer this one is waiting for. */
  waitingOn: Array<{ sessionId: string; label: string }>;
  subscriptions: Array<{ id: string; pattern: string; once: boolean }>;
  /** Files this session and a peer are both editing. */
  overlaps: Array<{ path: string; with: string }>;
}

export interface BusNoteView {
  topic: string;
  text: string;
  /** The session that left it. */
  from: string | null;
  at: string;
}

export interface BusSnapshot {
  /** The `general.peerAwareness` setting. */
  enabled: boolean;
  sessions: BusSessionView[];
  notes: BusNoteView[];
}
