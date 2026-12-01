import { describe, expect, it } from "vitest";
import type { TurnFiles, TurnPromptRecord, TurnReplyRecord } from "../../shared/handoff-types";
import { buildSessionRecord, hasTurns, type SnapshotSession } from "./session-snapshot";

const NOW = "2026-12-01T10:00:00.000Z";

function session(overrides: Partial<SnapshotSession> = {}): SnapshotSession {
  return {
    id: "abcd1234-0000-0000-0000-000000000000",
    kind: "claude",
    name: "main",
    title: null,
    status: "idle",
    cwd: "D:/work",
    projectId: null,
    providerConversationId: null,
    ...overrides,
  } as SnapshotSession;
}

function prompt(overrides: Partial<TurnPromptRecord> = {}): TurnPromptRecord {
  return {
    sessionId: "s",
    provider: "claude",
    providerConversationId: null,
    generation: null,
    turnKey: null,
    at: "2026-12-01T09:00:00.000Z",
    truncated: false,
    prompt: "do it",
    ...overrides,
  };
}

function reply(overrides: Partial<TurnReplyRecord> = {}): TurnReplyRecord {
  return {
    sessionId: "s",
    provider: "claude",
    providerConversationId: null,
    generation: null,
    turnKey: null,
    at: "2026-12-01T09:01:00.000Z",
    truncated: false,
    event: "Stop",
    message: "done",
    ...overrides,
  };
}

function build(
  turns: TurnFiles,
  sessionOverrides: Partial<SnapshotSession> = {},
) {
  return buildSessionRecord(session(sessionOverrides), turns, null, NOW);
}

describe("hasTurns", () => {
  it("is true when either turn file is present", () => {
    expect(hasTurns({ prompt: null, reply: null })).toBe(false);
    expect(hasTurns({ prompt: prompt(), reply: null })).toBe(true);
    expect(hasTurns({ prompt: null, reply: reply() })).toBe(true);
  });
});

describe("buildSessionRecord", () => {
  it("matches a reply to its prompt by turn key", () => {
    const same = build({ prompt: prompt({ turnKey: "p-1" }), reply: reply({ turnKey: "p-1" }) });
    expect(same.replyMatchesPrompt).toBe(true);
    const other = build({ prompt: prompt({ turnKey: "p-2" }), reply: reply({ turnKey: "p-1" }) });
    expect(other.replyMatchesPrompt).toBe(false);
  });

  it("falls back to conversation and time without a turn key", () => {
    const ok = build({
      prompt: prompt({ providerConversationId: "A" }),
      reply: reply({ providerConversationId: "A" }),
    });
    expect(ok.replyMatchesPrompt).toBe(true);

    const early = build({
      prompt: prompt({ at: "2026-12-01T09:05:00.000Z" }),
      reply: reply({ at: "2026-12-01T09:01:00.000Z" }),
    });
    expect(early.replyMatchesPrompt).toBe(false);

    const oneSideNull = build({
      prompt: prompt({ providerConversationId: "A" }),
      reply: reply({ providerConversationId: null }),
    });
    expect(oneSideNull.replyMatchesPrompt).toBe(true);
    const oneSideNullEarly = build({
      prompt: prompt({ providerConversationId: null, at: "2026-12-01T09:05:00.000Z" }),
      reply: reply({ providerConversationId: "B", at: "2026-12-01T09:01:00.000Z" }),
    });
    expect(oneSideNullEarly.replyMatchesPrompt).toBe(false);

    const differentConversations = build({
      prompt: prompt({ providerConversationId: "A" }),
      reply: reply({ providerConversationId: "B" }),
    });
    expect(differentConversations.replyMatchesPrompt).toBe(false);
  });

  it("compares timestamps by instant, not by string, across fractional precisions", () => {
    const record = build({
      prompt: prompt({ at: "2026-12-01T09:00:00.1234567Z" }),
      reply: reply({ at: "2026-12-01T09:00:00.123Z" }),
    });
    expect(record.replyMatchesPrompt).toBe(true);
    expect(record.lastPrompt?.at).toBe("2026-12-01T09:00:00.1234567Z");
    expect(record.lastReply?.at).toBe("2026-12-01T09:00:00.123Z");
  });

  it("is false when the prompt or the reply is missing", () => {
    expect(build({ prompt: prompt(), reply: null }).replyMatchesPrompt).toBe(false);
    expect(build({ prompt: null, reply: reply() }).replyMatchesPrompt).toBe(false);
    expect(build({ prompt: null, reply: null }).replyMatchesPrompt).toBe(false);
  });

  it("ignores another conversation's turn files but takes a shell pane's as they are", () => {
    const foreign = build(
      {
        prompt: prompt({ providerConversationId: "B" }),
        reply: reply({ providerConversationId: "B" }),
      },
      { providerConversationId: "A" },
    );
    expect(foreign.lastPrompt).toBeNull();
    expect(foreign.lastReply).toBeNull();

    const shell = build(
      {
        prompt: prompt({ providerConversationId: "C" }),
        reply: reply({ providerConversationId: "C" }),
      },
      { kind: "powershell", providerConversationId: null },
    );
    expect(shell.provider).toBe("claude");
    expect(shell.providerConversationId).toBe("C");
    expect(shell.lastPrompt?.text).toBe("do it");
    expect(shell.lastReply?.text).toBe("done");
  });

  it("labels like the delivery queue and keeps an earlier reply after an interrupted prompt", () => {
    const record = build(
      { prompt: prompt({ turnKey: "p-2" }), reply: reply({ turnKey: "p-1" }) },
      { kind: "powershell", name: null, title: null },
    );
    expect(record.label).toBe("powershell-abcd");
    expect(record.lastReply?.text).toBe("done");
    expect(record.lastReply?.turnKey).toBe("p-1");
    expect(record.replyMatchesPrompt).toBe(false);
  });

  it("resolves provider and conversation id by precedence and fills fixed fields", () => {
    const record = build(
      { prompt: prompt({ provider: "codex" }), reply: reply({ provider: "claude" }) },
      { kind: "claude", providerConversationId: "S" },
    );
    expect(record.provider).toBe("codex");
    expect(record.providerConversationId).toBe("S");
    expect(record.closedAt).toBeNull();
    expect(record.updatedAt).toBe(NOW);
    expect(record.git).toBeNull();

    expect(build({ prompt: null, reply: null }, { kind: "codex" }).provider).toBe("codex");
    expect(build({ prompt: null, reply: null }, { kind: "bash" }).provider).toBeNull();
  });
});
