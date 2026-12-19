import type {
  GitContext,
  LocalSessionRecord,
  TurnFiles,
  TurnPromptRecord,
  TurnProvider,
  TurnReplyRecord,
} from "../../shared/handoff-types";
import type { TerminalSessionView } from "../../shared/api-types";
import { sessionLabel } from "../control/delivery-queue";

export type SnapshotSession = Pick<
  TerminalSessionView,
  "id" | "kind" | "name" | "title" | "status" | "cwd" | "projectId" | "providerConversationId"
>;

export function hasTurns(turns: TurnFiles): boolean {
  return turns.prompt !== null || turns.reply !== null;
}

/** A turn file from another conversation counts as absent; a missing id on either side lets it through. */
function sameConversationOrUnknown<T extends { providerConversationId: string | null }>(
  record: T | null,
  sessionConversationId: string | null,
): T | null {
  if (!record) return null;
  if (sessionConversationId && record.providerConversationId && sessionConversationId !== record.providerConversationId) {
    return null;
  }
  return record;
}

function replyMatchesPrompt(prompt: TurnPromptRecord | null, reply: TurnReplyRecord | null): boolean {
  if (!prompt || !reply) return false;
  if (prompt.turnKey !== null && reply.turnKey !== null) return prompt.turnKey === reply.turnKey;
  const conversationsAgree =
    prompt.providerConversationId === null ||
    reply.providerConversationId === null ||
    prompt.providerConversationId === reply.providerConversationId;
  // Hook timestamps differ in fractional precision, so compare instants, never strings.
  return conversationsAgree && Date.parse(reply.at) >= Date.parse(prompt.at);
}

function fallbackProvider(kind: string): TurnProvider | null {
  return kind === "claude" || kind === "codex" || kind === "agy" ? kind : null;
}

export function buildSessionRecord(
  session: SnapshotSession,
  turns: TurnFiles,
  git: GitContext | null,
  now: string,
): LocalSessionRecord {
  const prompt = sameConversationOrUnknown(turns.prompt, session.providerConversationId);
  const reply = sameConversationOrUnknown(turns.reply, session.providerConversationId);
  return {
    sessionId: session.id,
    kind: session.kind,
    provider: prompt?.provider ?? reply?.provider ?? fallbackProvider(session.kind),
    label: sessionLabel(session),
    status: session.status,
    cwd: session.cwd,
    projectId: session.projectId,
    providerConversationId:
      session.providerConversationId ?? prompt?.providerConversationId ?? reply?.providerConversationId ?? null,
    lastPrompt: prompt
      ? { text: prompt.prompt, at: prompt.at, turnKey: prompt.turnKey, truncated: prompt.truncated }
      : null,
    lastReply: reply
      ? { text: reply.message, at: reply.at, event: reply.event, turnKey: reply.turnKey, truncated: reply.truncated }
      : null,
    replyMatchesPrompt: replyMatchesPrompt(prompt, reply),
    git,
    updatedAt: now,
    closedAt: null,
  };
}
