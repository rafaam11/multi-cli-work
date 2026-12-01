import type { TerminalStatus } from "./terminal-types";

export const LOCAL_HANDOFF_FORMAT = "multi-cli-work-local-handoff" as const;
export const LOCAL_HANDOFF_VERSION = 1 as const;

export type TurnProvider = "claude" | "codex";

interface TurnRecordBase {
  sessionId: string;
  provider: TurnProvider;
  providerConversationId: string | null;
  generation: string | null;
  turnKey: string | null;
  at: string;
  truncated: boolean;
}

export interface TurnPromptRecord extends TurnRecordBase {
  prompt: string;
}

export interface TurnReplyRecord extends TurnRecordBase {
  event: string;
  message: string | null;
}

export interface TurnFiles {
  prompt: TurnPromptRecord | null;
  reply: TurnReplyRecord | null;
}

export interface GitChangedFile {
  /** Porcelain XY status, two characters. */
  status: string;
  path: string;
}

export interface GitContext {
  branch: string;
  head: string;
  /** null when `git status` failed (timeout, overflow): unknown, not "no changes". */
  changedFiles: GitChangedFile[] | null;
  changedCount: number | null;
  ahead: number | null;
  behind: number | null;
  remote: string | null;
}

export interface LocalSessionRecord {
  sessionId: string;
  kind: string;
  provider: TurnProvider | null;
  label: string;
  status: TerminalStatus;
  cwd: string;
  projectId: string | null;
  providerConversationId: string | null;
  lastPrompt: { text: string; at: string; turnKey: string | null; truncated: boolean } | null;
  lastReply: {
    text: string | null;
    at: string;
    event: string;
    turnKey: string | null;
    truncated: boolean;
  } | null;
  replyMatchesPrompt: boolean;
  git: GitContext | null;
  updatedAt: string;
  closedAt: string | null;
}

export interface LocalHandoffSnapshot {
  format: typeof LOCAL_HANDOFF_FORMAT;
  version: typeof LOCAL_HANDOFF_VERSION;
  writtenAt: string | null;
  /** Sorted by updatedAt, newest first. */
  sessions: LocalSessionRecord[];
}

export function emptyLocalHandoffSnapshot(): LocalHandoffSnapshot {
  return {
    format: LOCAL_HANDOFF_FORMAT,
    version: LOCAL_HANDOFF_VERSION,
    writtenAt: null,
    sessions: []
  };
}
