import type { AgentView } from "@shared/agent-types";
import type { TerminalSessionView } from "@shared/api-types";
import type { SharedProject } from "@shared/project-types";
import type { SharedWorktree } from "@shared/worktree-types";
import { FollowUpMark } from "./FollowUpMark";
import { projectName, relativeTime, sessionLabel } from "./session-labels";

/**
 * 홈 맨 위의 "이어서 할 세션" 묶음 — 🔒를 단 세션만 최근 순으로 모은다. 앱을 닫았다 열거나 재부팅한 뒤
 * 어디서부터 다시 할지 한눈에 보이게 하는 자리다. 누르면 App의 `selectSession`으로 이어져 첫 attach에서
 * 기존 자동 재개가 돈다. 🔒 세션이 없으면 아무것도 그리지 않는다.
 */
export function HomeFollowUp({
  sessions,
  projects,
  worktrees,
  agents,
  onSelectSession,
}: {
  sessions: readonly TerminalSessionView[];
  projects: readonly SharedProject[];
  worktrees: readonly SharedWorktree[];
  agents: readonly AgentView[];
  onSelectSession(session: TerminalSessionView): void;
}) {
  const marked = sessions
    .filter((session) => session.followUp === "continue")
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  if (marked.length === 0) return null;

  return (
    <section className="home-follow-up" aria-label="이어서 할 세션">
      <h2>이어서 할 세션</h2>
      <ul>
        {marked.map((session) => {
          const peers = sessions.filter((candidate) => candidate.projectId === session.projectId);
          const label = sessionLabel(session, peers, agents);
          const project = projects.find((candidate) => candidate.id === session.projectId) ?? null;
          const branch = session.worktreeId ? worktrees.find((worktree) => worktree.id === session.worktreeId)?.branch : undefined;
          return (
            <li key={session.id}>
              <button type="button" className="home-follow-up-row" aria-label={`${label} 이어서 하기`} onClick={() => onSelectSession(session)}>
                <FollowUpMark followUp="continue" />
                <span className="home-follow-up-name">{label}</span>
                <span className="home-follow-up-where">
                  {project ? projectName(project) : "도구"}
                  {branch ? ` · ${branch}` : ""}
                </span>
                <span className="home-follow-up-time">{relativeTime(session.updatedAt)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
