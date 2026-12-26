import type { AgentId, StatusAdapter } from "./agent-types";
import type { TerminalSessionView } from "./api-types";

/** The size a session starts at before any pane has measured itself against it. */
export const DEFAULT_TERMINAL_SIZE = { cols: 80, rows: 24 } as const;

/**
 * Which agent a session runs. Sessions record the agent's id rather than a closed union, so a CLI
 * the user adds in `agents.json` is a first-class session and an agent they later remove leaves its
 * sessions readable instead of taking the whole state file down with it.
 */
export type TerminalKind = AgentId;
/** Maintenance commands that run in a session which belongs to no folder. */
/** `all-update`는 설치된 CLI의 업데이트를 한 터미널에서 차례로 돌린다. */
export type ToolCommand = "all-update" | "claude-update" | "codex-update" | "agy-update";
/**
 * A progress report from the session (ConEmu `OSC 9;4`, also emitted by Windows Terminal-aware
 * tools and Claude Code) or from `jk progress`. `value` is 0–100, or null when there is none.
 */
export interface SessionProgress {
  state: "normal" | "indeterminate" | "error" | "warning";
  value: number | null;
}

export type StatusChipColor = "green" | "amber" | "red" | "blue" | "gray";

/** A short label a script or agent pins to its pane header with `jk status set`. */
export interface StatusChip {
  key: string;
  text: string;
  color: StatusChipColor;
}

/** What a pane shows beside its status: a progress report and the chips pinned to it. Not persisted. */
export interface SessionIndicators {
  progress: SessionProgress | null;
  chips: StatusChip[];
}

export interface SessionIndicatorsUpdate {
  sessionId: string;
  indicators: SessionIndicators;
}

export type TerminalStatus =
  | "starting"
  | "working"
  | "awaiting-input"
  | "awaiting-approval"
  | "idle"
  | "exited"
  | "error";

export interface TerminalSession {
  id: string;
  projectId: string | null;
  tool: ToolCommand | null;
  kind: TerminalKind;
  cwd: string;
  providerConversationId: string | null;
  status: TerminalStatus;
  pid: number;
  createdAt: string;
  updatedAt: string;
  exitCode: number | null;
}

export interface TerminalLaunchSpec {
  sessionId: string;
  /** Ephemeral launch identity; never persisted to the app-state schema. */
  generation?: string;
  projectId: string | null;
  tool: ToolCommand | null;
  kind: TerminalKind;
  /** How the PTY worker should read this session's status off its own output. */
  statusAdapter: StatusAdapter;
  cwd: string;
  executable: string;
  args: string[];
  env: Record<string, string>;
  cols: number;
  rows: number;
  createdAt: string;
  providerConversationId?: string | null;
  /** Historical scrollback restored by main when replacing an interrupted PTY. */
  initialReplay?: string;
}

export interface TerminalAttachment {
  session: TerminalSession;
  replay: string;
  sequence: number;
}

export type TerminalWorkerEvent = (
  | { type: "data"; sessionId: string; data: string; sequence: number }
  | { type: "status"; sessionId: string; status: TerminalStatus }
  | { type: "exit"; sessionId: string; exitCode: number; signal?: number }
  // The CLI named its conversation in its own output (OSC 7501). Main decides whether to show it.
  | { type: "title"; sessionId: string; title: string }
  // The PTY took this size. Only the session log needs it, to record it in order with the output.
  | { type: "size"; sessionId: string; cols: number; rows: number }
  // Shell-only OSC 9;9 / OSC 7 working directory update. Main validates and persists it.
  | { type: "cwd"; sessionId: string; cwd: string }
) & { generation?: string };

/**
 * What the renderer subscribes to. The PTY worker only knows about the events above; the title is
 * read from the provider's transcript, and `created` announces sessions the renderer did not start
 * itself (a lazy auto-resume in the split pane, a jk-coding-cli spawn) so its list stays complete.
 */
export type TerminalEvent =
  | Exclude<TerminalWorkerEvent, { type: "size" | "cwd" }>
  | { type: "title"; sessionId: string; title: string }
  | { type: "created"; sessionId: string; session: TerminalSessionView }
  // The session is gone for good — removed here, from a folder teardown, or by a remote client.
  | { type: "removed"; sessionId: string }
  | { type: "workspace"; sessionId: string; session: TerminalSessionView }
  // The user's name for the session changed — here, or from a remote screen.
  | { type: "renamed"; sessionId: string; session: TerminalSessionView }
  // The user's follow-up mark (continue / done) on the session changed.
  | { type: "follow-up"; sessionId: string; session: TerminalSessionView }
  // No paths on this one — the renderer never handles absolute paths; it re-fetches the changed set.
  | { type: "agent-edits"; sessionId: string };

export type TerminalWorkerRequest =
  | { requestId: string; type: "create"; spec: TerminalLaunchSpec }
  | { requestId: string; type: "attach"; sessionId: string }
  | { requestId: string; type: "write"; sessionId: string; data: string }
  | { requestId: string; type: "resize"; sessionId: string; cols: number; rows: number }
  | { requestId: string; type: "stop"; sessionId: string }
  | { requestId: string; type: "release"; sessionId: string; generation?: string; force: boolean };

export type TerminalWorkerResponse =
  | { requestId: string; ok: true; result?: TerminalSession | TerminalAttachment }
  | { requestId: string; ok: false; error: string };
