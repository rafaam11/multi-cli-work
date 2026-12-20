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
    expect(pending.get("s1", "claude")).toEqual({ id: 1, kind: "permission", tool: "Bash", summary: "npm test", answerable: true });
    // Claude sends Notification(permission_prompt) about six seconds later, without the tool.
    expect(pending.note(event("Notification", "awaiting-approval"))).toBe(false);
    expect(pending.get("s1", "claude")).toEqual({ id: 1, kind: "permission", tool: "Bash", summary: "npm test", answerable: true });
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
    expect(pending.get("s1", "claude")).toMatchObject({ id: 1, kind: "question", tool: "AskUserQuestion", summary: null, answerable: false });
  });
});

describe("PendingRequests ids and input", () => {
  it("numbers each request, so a card can say which one it answers", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "Bash", pendingSummary: "a" }));
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "Bash", pendingSummary: "b" }));
    expect(pending.get("s1", "claude")).toMatchObject({ id: 2, summary: "b" });
  });

  it("drops the request once a person types into the session, but not for focus reports", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "Bash", pendingSummary: "a" }));
    expect(pending.inputSent("s1", "\x1b[I\x1b[O")).toBe(false);
    expect(pending.get("s1", "claude")).not.toBeNull();
    expect(pending.inputSent("s1", "1")).toBe(true);
    expect(pending.get("s1", "claude")).toBeNull();
    expect(pending.inputSent("s1", "1")).toBe(false);
  });

  it("counts what people type into each session, leaving out focus reports", () => {
    const pending = new PendingRequests();
    expect(pending.inputCount("s1")).toBe(0);
    pending.inputSent("s1", "1");
    pending.inputSent("s1", "\x1b[I");
    pending.inputSent("s1", "abc");
    pending.inputSent("s2", "x");
    expect(pending.inputCount("s1")).toBe(2);
    pending.forget("s1");
    expect(pending.inputCount("s1")).toBe(0);
  });

  it("does not offer a card answer for a summary that was cut or is missing", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "Bash", pendingSummary: "a", pendingTruncated: true }));
    expect(pending.get("s1", "claude")).toMatchObject({ answerable: false, truncated: true });
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "mcp__x__y" }));
    expect(pending.get("s1", "claude")).toMatchObject({ answerable: false, summary: null });
  });

  it("after a card answer, drops the request and opens the prompt only for a deny", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "Bash", pendingSummary: "a" }));
    pending.inputSent("s1", "\x1b");
    pending.settled("s1", "awaiting-input");
    expect(pending.get("s1", "claude")).toBeNull();
    expect(pending.promptOpen("s1")).toBe(true);
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "Bash", pendingSummary: "b" }));
    pending.settled("s1", "working");
    expect(pending.get("s1", "claude")).toBeNull();
    expect(pending.promptOpen("s1")).toBe(false);
  });

  it("knows the prompt box is open only after a turn ends", () => {
    const pending = new PendingRequests();
    expect(pending.promptOpen("s1")).toBe(false);
    pending.note(event("Stop", "awaiting-input"));
    expect(pending.promptOpen("s1")).toBe(true);
    pending.note(event("UserPromptSubmit", "working"));
    expect(pending.promptOpen("s1")).toBe(false);
    pending.note(event("Interrupt", "awaiting-input"));
    expect(pending.promptOpen("s1")).toBe(true);
    pending.note(event("Notification", "awaiting-input", { notificationType: "idle_prompt" }));
    expect(pending.promptOpen("s1")).toBe(true);
    pending.note(event("Notification", "awaiting-input", { notificationType: "elicitation_dialog" }));
    expect(pending.promptOpen("s1")).toBe(false);
    pending.note(event("StopFailure", "awaiting-input"));
    expect(pending.promptOpen("s1")).toBe(true);
    pending.inputSent("s1", "x");
    expect(pending.promptOpen("s1")).toBe(false);
    pending.note(event("Stop", "awaiting-input"));
    pending.forget("s1");
    expect(pending.promptOpen("s1")).toBe(false);
  });
});

describe("PendingRequests dialogs", () => {
  const questions = [{ question: "Q", header: "H", multiSelect: false, options: [{ label: "a", description: "" }, { label: "b", description: "" }] }];

  it("carries a question dialog's questions and lets a Claude card answer it", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "AskUserQuestion", pendingQuestions: questions }));
    expect(pending.get("s1", "claude")).toEqual({ id: 1, kind: "question", tool: "AskUserQuestion", summary: null, questions, answerable: true });
    expect(pending.get("s1", "codex")?.answerable).toBe(false);
  });

  it("does not answer a cut question dialog", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "AskUserQuestion", pendingQuestions: questions, pendingTruncated: true }));
    expect(pending.get("s1", "claude")).toMatchObject({ kind: "question", answerable: false, truncated: true });
  });

  it("carries a plan and lets a Claude card answer it unless it was cut", () => {
    const pending = new PendingRequests();
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "ExitPlanMode", pendingPlan: "# 계획" }));
    expect(pending.get("s1", "claude")).toEqual({ id: 1, kind: "plan", tool: "ExitPlanMode", summary: null, plan: "# 계획", answerable: true });
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "ExitPlanMode", pendingPlan: "# 계획", pendingTruncated: true }));
    expect(pending.get("s1", "claude")).toMatchObject({ kind: "plan", answerable: false });
    pending.note(event("PermissionRequest", "awaiting-approval", { toolName: "ExitPlanMode" }));
    expect(pending.get("s1", "claude")).toMatchObject({ kind: "plan", answerable: false });
  });
});

describe("answerable", () => {
  it("allows Claude's standard permission dialog tools and live-verified Codex Bash approvals", () => {
    for (const tool of ["Bash", "PowerShell", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Read", "Glob", "Grep", "Skill", "mcp__jk__board_post"]) {
      expect(answerable("claude", tool)).toBe(true);
    }
    expect(answerable("codex", "Bash")).toBe(true);
  });

  it("never offers card answers for choice dialogs, unknown tools or other agents", () => {
    expect(answerable("claude", "AskUserQuestion")).toBe(false);
    expect(answerable("claude", "ExitPlanMode")).toBe(false);
    expect(answerable("claude", "SomethingNew")).toBe(false);
    expect(answerable("claude", null)).toBe(false);
    expect(answerable("codex", "SomethingNew")).toBe(false);
    expect(answerable("codex", null)).toBe(false);
    expect(answerable("powershell", "Bash")).toBe(false);
  });
});
