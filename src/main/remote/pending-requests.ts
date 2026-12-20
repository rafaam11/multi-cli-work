import type { RemotePending, RemoteQuestion } from "../../shared/remote-types";
import type { ProviderStatusEvent } from "../providers/provider-status";

/**
 * Tools that ask through Claude's standard permission dialog, where `1` is "Yes" and Esc is "No"
 * (live check 2026-12-19, design doc "실기 확인"). AskUserQuestion and ExitPlanMode come through the
 * same hook, but there `1` picks their first choice, so they and any tool not listed stay terminal-only.
 */
const CLAUDE_STANDARD_DIALOG_TOOLS = new Set([
  "Bash", "PowerShell", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Read", "Glob", "Grep", "Skill",
]);

/**
 * Codex tools live-verified (codex-cli 0.177.4, 2026-12-20) to use its standard
 * `1. Yes, proceed` / `Esc` (Interrupt) permission dialog. Unverified tools stay summary + terminal-only.
 */
const CODEX_STANDARD_DIALOG_TOOLS = new Set(["Bash"]);

/** Whether a phone card may answer this request with `1` or Esc. */
export function answerable(kind: string, tool: string | null): boolean {
  if (tool === null) return false;
  if (kind === "claude") return CLAUDE_STANDARD_DIALOG_TOOLS.has(tool) || tool.startsWith("mcp__");
  if (kind === "codex") return CODEX_STANDARD_DIALOG_TOOLS.has(tool);
  return false;
}

/** Events after which the agent's own prompt box is open for a typed answer. */
const PROMPT_OPEN_EVENTS = new Set(["Stop", "StopFailure", "Interrupt"]);
/** Terminal focus reports: xterm sends these when a pane gains or loses focus, not a person answering. */
const FOCUS_ONLY = /^(?:\x1b\[[IO])+$/;

interface Request {
  id: number;
  tool: string | null;
  summary: string | null;
  truncated: boolean;
  questions: RemoteQuestion[] | null;
  plan: string | null;
}

/** The dialog behind a request: Claude's question and plan dialogs come through the same hook as permissions. */
function dialogKind(tool: string | null): NonNullable<RemotePending["kind"]> {
  if (tool === "AskUserQuestion") return "question";
  if (tool === "ExitPlanMode") return "plan";
  return "permission";
}

/**
 * The permission request each session is waiting on, from the status hook's PermissionRequest, and
 * whether its prompt box is open. Claude follows a request about six seconds later with a Notification
 * that has no tool, so the request is kept for as long as the session stays in the approval wait. It is
 * dropped as soon as any event says otherwise, or a person types into the session — `1` or Esc at a
 * terminal answers the dialog without any hook, so input is the only sign it was answered.
 */
export class PendingRequests {
  private readonly requests = new Map<string, Request>();
  private readonly openPrompts = new Set<string>();
  /** How many times a person wrote to each session. A card typing several keys checks no one else did meanwhile. */
  private readonly inputs = new Map<string, number>();
  private nextId = 1;

  /** Returns true when what a session is waiting on changed. */
  note(event: ProviderStatusEvent): boolean {
    const open = PROMPT_OPEN_EVENTS.has(event.event) || (event.event === "Notification" && event.notificationType === "idle_prompt");
    if (open) this.openPrompts.add(event.sessionId);
    else this.openPrompts.delete(event.sessionId);
    if (event.event === "PermissionRequest") {
      this.requests.set(event.sessionId, {
        id: this.nextId++,
        tool: event.toolName ?? null,
        summary: event.pendingSummary ?? null,
        truncated: event.pendingTruncated === true,
        questions: event.pendingQuestions ?? null,
        plan: event.pendingPlan ?? null,
      });
      return true;
    }
    if (event.status === "awaiting-approval") return false;
    return this.requests.delete(event.sessionId);
  }

  /** A person (at the PC or on a phone's terminal) wrote to the session. Returns true when a request was dropped. */
  inputSent(sessionId: string, data: string): boolean {
    if (FOCUS_ONLY.test(data)) return false;
    this.inputs.set(sessionId, (this.inputs.get(sessionId) ?? 0) + 1);
    this.openPrompts.delete(sessionId);
    return this.requests.delete(sessionId);
  }

  get(sessionId: string, kind: string): RemotePending | null {
    const request = this.requests.get(sessionId);
    if (!request) return null;
    const dialog = dialogKind(request.tool);
    // A card must show the whole of what it answers: nothing to show, or a cut one, goes to the terminal.
    const whole =
      dialog === "question" ? request.questions !== null : dialog === "plan" ? request.plan !== null : request.summary !== null;
    const allowed = dialog === "permission" ? answerable(kind, request.tool) : kind === "claude";
    return {
      id: request.id,
      kind: dialog,
      tool: request.tool,
      summary: request.summary,
      ...(dialog === "question" && request.questions ? { questions: request.questions } : {}),
      ...(dialog === "plan" && request.plan !== null ? { plan: request.plan } : {}),
      answerable: allowed && whole && !request.truncated,
      ...(request.truncated ? { truncated: true as const } : {}),
    };
  }

  /** The turn ended and nothing has been typed since, so a text answer goes into the prompt box. */
  promptOpen(sessionId: string): boolean {
    return this.openPrompts.has(sessionId);
  }

  /**
   * A card answer went in and the hub moved the session on. The request is answered either way; after a
   * deny (Esc) Claude is back at its prompt box without any hook, so a follow-up text answer may go in.
   */
  settled(sessionId: string, status: string): void {
    this.requests.delete(sessionId);
    if (status === "awaiting-input") this.openPrompts.add(sessionId);
    else this.openPrompts.delete(sessionId);
  }

  /** Writes to the session through the human paths (the PC window, a phone's terminal, card answers). */
  inputCount(sessionId: string): number {
    return this.inputs.get(sessionId) ?? 0;
  }

  forget(sessionId: string): void {
    this.requests.delete(sessionId);
    this.openPrompts.delete(sessionId);
    this.inputs.delete(sessionId);
  }
}
