import { describe, expect, it } from "vitest";
import type { ProviderStatusEvent } from "../providers/provider-status";
import { answerable, PendingRequests } from "./pending-requests";

const event = (name: string, status: ProviderStatusEvent["status"], extra: Partial<ProviderStatusEvent> = {}): ProviderStatusEvent => ({
  sessionId: "s1",
  status,
  event: name,
  at: "2026-12-19T00:00:00.000Z",
  ...extra,
});

describe("PendingRequests", () => {
  it("remembers a permission request until the session leaves the approval wait", () => {
    const pending = new PendingRequests();
    expect(pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "Bash", pendingSummary: "npm test" }))).toBe(true);
    expect(pending.get("s1", "claude")).toEqual({ tool: "Bash", summary: "npm test", answerable: true });
    // Claude sends Notification(permission_prompt) about six seconds later, without the tool.
    expect(pending.note(event("Notification", "awaiting-approval"))).toBe(false);
    expect(pending.get("s1", "claude")).toEqual({ tool: "Bash", summary: "npm test", answerable: true });
    expect(pending.note(event("PostToolUse", "working"))).toBe(true);
    expect(pending.get("s1", "claude")).toBeNull();
  });

  it("keeps sessions apart and forgets a removed one", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "Bash" }));
    pending.note({ ...event("PermissionRequest", "awaiting-approval", { toolName: "Write" }), sessionId: "s2" });
    expect(pending.get("s1", "claude")?.tool).toBe("Bash");
    pending.forget("s1");
    expect(pending.get("s1", "claude")).toBeNull();
    expect(pending.get("s2", "claude")?.tool).toBe("Write");
  });

  it("records a request without a summary as unsummarised", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "AskUserQuestion" }));
    expect(pending.get("s1", "claude")).toEqual({ tool: "AskUserQuestion", summary: null, answerable: false });
  });
});

describe("answerable", () => {
  it("allows Claude's standard permission dialog tools", () => {
    for (const tool of ["Bash", "PowerShell", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Read", "Glob", "Grep", "Skill", "mcp__jk__board_post"]) {
      expect(answerable("claude", tool)).toBe(true);
    }
  });

  it("never offers card answers for choice dialogs, unknown tools or other agents", () => {
    expect(answerable("claude", "AskUserQuestion")).toBe(false);
    expect(answerable("claude", "ExitPlanMode")).toBe(false);
    expect(answerable("claude", "SomethingNew")).toBe(false);
    expect(answerable("claude", null)).toBe(false);
    expect(answerable("codex", "Bash")).toBe(false);
    expect(answerable("powershell", "Bash")).toBe(false);
  });
});
