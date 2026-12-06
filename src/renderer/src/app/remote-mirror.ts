import type { AgentView } from "@shared/agent-types";
import type { TerminalSessionView } from "@shared/api-types";
import type { RemoteMirror } from "@shared/remote-types";
import { sessionLabel } from "../session-labels";
import type { ResolvedTheme } from "../theme";

/** 원격 화면이 이 창과 맞추는 데 필요한 것. 모두 App이 이미 가진 값이다. */
export interface RemoteMirrorSources {
  sessions: readonly TerminalSessionView[];
  agents: readonly AgentView[];
  theme: ResolvedTheme;
}

/**
 * 원격 화면에 보내는 호스트 창의 테마와 세션 이름. 원격은 호스트 그리드를 따라 그리지 않는다
 * (2026-12-06 재구성) — 같은 색으로 그리고, 번호 붙은 기본 이름까지 호스트 사이드바와 같게 부를 뿐이다.
 */
export function buildRemoteMirror(sources: RemoteMirrorSources): RemoteMirror {
  const labels: Record<string, string> = {};
  for (const session of sources.sessions) {
    const peers = sources.sessions.filter((peer) => peer.projectId === session.projectId);
    labels[session.id] = sessionLabel(session, peers, sources.agents);
  }
  return { theme: sources.theme, labels };
}
