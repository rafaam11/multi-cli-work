/**
 * An agent is a CLI the app can run in a folder. The three the app ships with are described by the
 * same data as the ones a user adds in `agents.json`, so adding a CLI never means adding a branch.
 */
export type AgentId = string;

/** What an agent id may look like. Checked wherever an id arrives from outside the main process. */
export const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const BUILTIN_AGENT_IDS = ["powershell", "bash", "claude", "codex", "agy", "claude-rc"] as const;
export type BuiltinAgentId = (typeof BUILTIN_AGENT_IDS)[number];

/**
 * The coding CLIs the app integrates with beyond running them: a session brief, repo sync and the
 * Linear brief at start. Kept in one place so a check never names one CLI and forgets another.
 */
export const CODING_AGENT_IDS = ["claude", "codex", "agy"] as const;
export type CodingAgentId = (typeof CODING_AGENT_IDS)[number];

export function isCodingAgentId(id: string): id is CodingAgentId {
  return (CODING_AGENT_IDS as readonly string[]).includes(id);
}

/**
 * How the app learns what a session is doing.
 *
 * - `signals` — process liveness and terminal input only. The fallback every CLI supports, and the
 *   only one a user-defined agent gets by default. It cannot tell "thinking" from "waiting for you".
 * - `osc9` — the CLI emits OSC 9 desktop notifications, which the app reads off the PTY stream.
 *   A user-defined agent may pick this if its CLI emits them; the flags that turn them on belong in
 *   the agent's own `args`.
 * - `osc7501` — the CLI reports `idle`/`working`/`blocked`/`done` and its conversation title as
 *   OSC 7501 terminal status (Antigravity CLI). The app turns the reports on with
 *   `AGY_CLI_OSC7501=on`, since it does not answer the CLI's support query.
 * - `claude-hook` — Claude Code's hook protocol, driven by an app-owned settings overlay. Built-in
 *   only: it depends on `claude --settings` and on the app's own hook script.
 */
export type StatusAdapter = "signals" | "osc9" | "osc7501" | "claude-hook";

/** Status adapters a user-defined agent may choose. `claude-hook` is not one of them. */
export const USER_STATUS_ADAPTERS = ["signals", "osc9", "osc7501"] as const satisfies readonly StatusAdapter[];

/**
 * Where a session's display title comes from. Each transcript format is its own parser, so this is
 * built-in only — a user-defined agent shows its own name until the user renames the session.
 * `osc7501` is read off the PTY stream along with the status, so there is no transcript to poll.
 */
export type TitleSource = "none" | "claude-transcript" | "codex-transcript" | "osc7501";

/** Title sources that are a transcript file the app polls. */
export function isTranscriptTitleSource(source: TitleSource): source is "claude-transcript" | "codex-transcript" {
  return source === "claude-transcript" || source === "codex-transcript";
}

/**
 * Who owns the id that lets a conversation be resumed after a restart.
 *
 * - `none` — the CLI has no conversation to resume. Resuming relaunches it.
 * - `app-generated` — the app mints the id and passes it in (Claude's `--session-id`).
 * - `provider-assigned` — the CLI mints its own id, which the app has to go and find afterwards.
 */
export type ConversationIdOwner = "none" | "app-generated" | "provider-assigned";

/**
 * What Shift+Enter sends to this CLI.
 *
 * xterm.js encodes Enter as CR whether or not Shift is held, and speaks neither the kitty keyboard
 * protocol nor modifyOtherKeys, so a CLI can never see Shift+Enter as a key of its own. The app has
 * to substitute a sequence the CLI already understands.
 *
 * - `enter` — no substitution: Shift+Enter stays an ordinary Enter and submits. The default,
 *   because a CLI that does not recognise the alternative would receive junk instead.
 * - `alt-enter` — ESC CR, which crossterm-based TUIs read as Alt+Enter. Verified against Codex:
 *   each press moves its composer down exactly one row.
 */
export type ShiftEnterSequence = "enter" | "alt-enter";

/** Built from its code point so this file carries no raw control character. */
const ESC = String.fromCharCode(0x1b);

/** What each `ShiftEnterSequence` writes to the PTY. `null` leaves the keypress to xterm. */
export const SHIFT_ENTER_BYTES: Record<ShiftEnterSequence, string | null> = {
  enter: null,
  "alt-enter": `${ESC}\r`,
};

export interface AgentDefinition {
  id: AgentId;
  /** What the UI calls this agent. */
  label: string;
  /** Executable names to look for on PATH, in order. The first one found wins. */
  commands: string[];
  /** Arguments that always apply. They follow the new-session or resume arguments. */
  args: string[];
  /** Prepended when the session starts fresh. */
  newSessionArgs: string[];
  /** Prepended when the session resumes. */
  resumeArgs: string[];
  conversationId: ConversationIdOwner;
  statusAdapter: StatusAdapter;
  titleSource: TitleSource;
  shiftEnter: ShiftEnterSequence;
  /** Key of a built-in brand icon. Null falls back to a monogram tinted with `accentColor`. */
  icon: string | null;
  /** Hex colour for the monogram fallback. Built-ins leave this null and use their icon's own CSS. */
  accentColor: string | null;
  builtin: boolean;
}

/**
 * Placeholders an agent's arguments may contain. Anything else in braces is rejected when the
 * definition is loaded, so a typo in `agents.json` surfaces as an error instead of reaching a PTY.
 */
export const AGENT_ARG_TOKENS = ["cwd", "sessionId", "conversationId", "claudeSettings", "codexProfile"] as const;
export type AgentArgToken = (typeof AGENT_ARG_TOKENS)[number];

export interface AgentRegistryV1 {
  schemaVersion: 1;
  updatedAt: string;
  agents: Record<AgentId, AgentDefinition>;
}

/** What the renderer gets: every known agent, and whether its executable is actually on PATH. */
export interface AgentView extends AgentDefinition {
  available: boolean;
}
