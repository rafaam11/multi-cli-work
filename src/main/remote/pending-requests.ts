import type { RemotePending } from "../../shared/remote-types";
import type { ProviderStatusEvent } from "../providers/provider-status";

/**
 * Tools that ask through Claude's standard permission dialog, where `1` is "Yes" and Esc is "No"
 * (live check 2026-12-19, design doc "실기 확인"). AskUserQuestion and ExitPlanMode come through the
 * same hook, but there `1` picks their first choice, so they and any tool not listed stay terminal-only.
 */
const CLAUDE_STANDARD_DIALOG_TOOLS = new Set([
  "Bash", "PowerShell", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Read", "Glob", "Grep", "Skill",
]);

/** Whether a phone card may answer this request with `1` or Esc. Codex is not checked live yet. */
export function answerable(kind: string, tool: string | null): boolean {
  if (kind !== "claude" || tool === null) return false;
  return CLAUDE_STANDARD_DIALOG_TOOLS.has(tool) || tool.startsWith("mcp__");
}

/**
 * The permission request each session is waiting on, from the status hook's PermissionRequest. Claude
 * follows it about six seconds later with a Notification that has no tool, so the request is kept for as
 * long as the session stays in the approval wait and dropped as soon as any event says otherwise.
 */
export class PendingRequests {
  private readonly requests = new Map<string, { tool: string | null; summary: string | null }>();

  /** Returns true when what a session is waiting on changed. */
  note(event: ProviderStatusEvent): boolean {
    if (event.event === "PermissionRequest") {
      const next = { tool: event.toolName ?? null, summary: event.pendingSummary ?? null };
      const previous = this.requests.get(event.sessionId);
      this.requests.set(event.sessionId, next);
      return previous?.tool !== next.tool || previous?.summary !== next.summary;
    }
    if (event.status === "awaiting-approval") return false;
    return this.requests.delete(event.sessionId);
  }

  get(sessionId: string, kind: string): RemotePending | null {
    const request = this.requests.get(sessionId);
    return request ? { ...request, answerable: answerable(kind, request.tool) } : null;
  }

  forget(sessionId: string): void {
    this.requests.delete(sessionId);
  }
}
