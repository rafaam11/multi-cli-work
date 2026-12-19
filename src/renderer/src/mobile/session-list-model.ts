import type { TerminalStatus } from "@shared/terminal-types";
import type { RemoteSessionSummary } from "@shared/remote-types";

export { applySessionMessage } from "@shared/remote-session-list";

/** 사람이 답해야 다음으로 넘어가는 상태 — 입력 대기와 승인 대기. */
export function isAwaiting(status: TerminalStatus): boolean {
  return status === "awaiting-input" || status === "awaiting-approval";
}

/** 지금 세션 다음부터 한 바퀴 돌며 찾은 대기 세션. 지금 세션은 빼고, 없으면 null. */
export function nextAwaiting(sessions: RemoteSessionSummary[], currentId: string | null): RemoteSessionSummary | null {
  const start = sessions.findIndex((session) => session.id === currentId);
  for (let step = 1; step <= sessions.length; step += 1) {
    const candidate = sessions[(start + step + sessions.length) % sessions.length];
    if (candidate.id !== currentId && isAwaiting(candidate.status)) return candidate;
  }
  return null;
}

/** 지금 세션을 뺀 대기 세션 수. */
export function awaitingCount(sessions: RemoteSessionSummary[], currentId: string | null): number {
  return sessions.filter((session) => session.id !== currentId && isAwaiting(session.status)).length;
}

/** 원격 세션의 에이전트 아이콘. 원격에는 호스트의 에이전트 색이 오지 않으므로 종류만으로 그린다. */
export function remoteAgent(session: Pick<RemoteSessionSummary, "kind">) {
  return { id: session.kind, label: session.kind, icon: REMOTE_KIND_ICONS[session.kind] ?? session.kind, accentColor: null };
}

/** Built-ins whose brand mark is not named after the agent id. */
const REMOTE_KIND_ICONS: Record<string, string> = { agy: "antigravity", "claude-rc": "claude" };
