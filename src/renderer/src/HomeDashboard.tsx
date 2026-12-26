import type { AgentView } from "@shared/agent-types";
import type { TerminalSessionView } from "@shared/api-types";
import type { SharedProject } from "@shared/project-types";
import type { SharedWorktree } from "@shared/worktree-types";
import type { ProjectCategorySetting } from "@shared/settings-types";
import type { SessionIndicators, SessionProgress, TerminalKind, TerminalStatus } from "@shared/terminal-types";
import type { WorkProject, WorkProjectRole } from "@shared/work-project-types";
import { Briefcase, Waypoints } from "lucide-react";
import { useEffect, useState } from "react";
import { AgentIcon, agentAccentClass } from "./brand-icons";
import { FollowUpMark } from "./FollowUpMark";
import { HomeDuetNotice } from "./HomeDuetNotice";
import { HomePcJobs } from "./HomePcJobs";
import { refreshDuet, useDuetSnapshot } from "./use-duet";
import { duetRepoForPath } from "@shared/duet-types";
import { SessionChips } from "./SessionChips";
import { ControlOverview } from "./ControlOverview";
import { CrossPcCard } from "./CrossPcCard";
import { claimBadge, latestClaim } from "./cross-pc-model";
import { LiveFlowView } from "./flow/LiveFlowView";
import { useAssistantSnapshot } from "./orchestra/use-assistants";
import { recentProjects } from "./recent-folders";
import { TagChips } from "./TagChips";
import { useResumeClaims } from "./use-resume-claims";
import {
  newSessionLabel,
  projectName,
  relativeTime,
  sessionLabel,
  statusLabels,
} from "./session-labels";
import { categoryAccentClass, isWorkProjectDormant } from "./work-project-accent";

/** 흐름을 보고 있었는지만 기억한다. 예전 버전이 남긴 다른 값(비서·단톡방·지도·카드)은 홈으로 읽는다. */
export const HOME_VIEW_KEY = "mcw.home.view.v2";

function readShowFlow(): boolean {
  try {
    return localStorage.getItem(HOME_VIEW_KEY) === "flow";
  } catch {
    return false;
  }
}

export interface ActivityEntry {
  id: string;
  timestamp: string;
  projectId: string | null;
  sessionId: string;
  sessionLabel: string;
  fromStatus: TerminalStatus;
  toStatus: TerminalStatus;
}

const ACTIVE_SESSION_STATUSES = new Set<TerminalStatus>([
  "starting",
  "working",
  "awaiting-input",
  "awaiting-approval",
  "idle",
]);

/** 내 차례인 세션: 승인 대기, 입력 대기, 그다음 이어서 할(🔒) 세션. 한 세션은 한 번만 나온다. */
function sessionsForMe(sessions: TerminalSessionView[]): TerminalSessionView[] {
  const rank = ({ status, followUp }: TerminalSessionView): number =>
    status === "awaiting-approval" ? 0 : status === "awaiting-input" ? 1 : followUp === "continue" ? 2 : 3;
  return sessions
    .filter((session) => rank(session) < 3)
    .sort((left, right) => rank(left) - rank(right) || right.updatedAt.localeCompare(left.updatedAt));
}

function progressText(progress: SessionProgress | null): string {
  if (!progress) return "";
  if (progress.value !== null && progress.state !== "indeterminate") return ` · ${progress.value}%`;
  return progress.state === "indeterminate" ? " · 진행 중" : "";
}

const PROMPT_LINE_LIMIT = 80;
const PROMPT_TITLE_LIMIT = 300;

/** One-line preview of a prompt for a monitor row: whitespace collapsed, cut by code point. Null when empty. */
export function promptPreview(text: string): { line: string; title: string } | null {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  const points = Array.from(collapsed);
  return {
    line: points.length > PROMPT_LINE_LIMIT ? `${points.slice(0, PROMPT_LINE_LIMIT).join("")}…` : collapsed,
    title: points.slice(0, PROMPT_TITLE_LIMIT).join(""),
  };
}


interface HomeDashboardProps {
  projects: SharedProject[];
  workProjects: WorkProject[];
  projectMembership: Record<string, { workProjectId: string; role: WorkProjectRole }>;
  sessions: TerminalSessionView[];
  /** "내 차례"가 세션의 브랜치를 찾는 데 쓴다. 없으면 브랜치 없이 그린다. */
  worktrees?: SharedWorktree[];
  agents: AgentView[];
  pendingAction: boolean;
  /** 설정의 구분 목록 — 카드 색의 근거. 목록에 없는 구분은 회색 카드다. */
  categories: readonly ProjectCategorySetting[];
  /**
   * 업무 프로젝트 id → 붙은 태그. 카드에 얹는 용도라 기본값 `{}`를 둔다 — 이 프롭을 모르는 기존
   * 렌더는 그냥 칩 없는 카드를 그린다.
   */
  tagsByWorkProject?: Record<string, readonly string[]>;
  /** 세션 → 진행률·상태 칩. "내 차례" 행이 패인 머리줄과 같은 칩과 퍼센트를 보인다. */
  sessionIndicators?: Readonly<Record<string, SessionIndicators>>;
  /** 세션 id → 마지막 요청 본문. "내 차례" 행 아래에 한 줄로 보인다. */
  lastPrompts?: Readonly<Record<string, string>>;
  /** 이 폴더에서 아무것도 시작할 수 없는 이유(사라진 폴더 등). 없으면 null — 빈 슬롯 메뉴와 같은 판정이다. */
  disabledReasonFor?(projectId: string): string | null;
  /** Drive 발행에서 뺀 업무 프로젝트 id. 흐름 보기가 자물쇠 표식을 단다. */
  excludedWorkProjects?: readonly string[];
  /** 앱 설정의 "애니메이션 줄이기". 켜져 있으면 흐름 보기가 움직이지 않는다. */
  reduceMotion?: boolean;
  onSelectSession(session: TerminalSessionView): void;
  onSelectWorkProject(workProjectId: string): void;
  onStartSession(project: SharedProject, kind: TerminalKind): void;
  /** 다른 PC 세션을 이 PC에서 이어받아 새 세션이 열렸다. */
  onResumed?(sessionId: string): void;
}

export function HomeDashboard({
  projects,
  workProjects,
  projectMembership,
  sessions,
  worktrees = [],
  agents,
  pendingAction,
  categories,
  tagsByWorkProject = {},
  sessionIndicators,
  lastPrompts,
  disabledReasonFor = () => null,
  excludedWorkProjects = [],
  reduceMotion = false,
  onSelectSession,
  onSelectWorkProject,
  onStartSession,
  onResumed,
}: HomeDashboardProps) {
  const resumeClaims = useResumeClaims();
  const duet = useDuetSnapshot();
  const duetOverlaps = duet.enabled ? duet.repos.filter((repo) => repo.overlap.length > 0) : [];
  const [appVersion, setAppVersion] = useState("");
  const assistants = useAssistantSnapshot();
  const [showFlow, setShowFlow] = useState(readShowFlow);
  const toggleFlow = () => {
    const next = !showFlow;
    setShowFlow(next);
    try {
      localStorage.setItem(HOME_VIEW_KEY, next ? "flow" : "home");
    } catch {
      // 저장소를 못 쓰면 이번 실행에서만 기억한다.
    }
  };

  useEffect(() => {
    void window.multiCliWork.updates.appVersion().then(setAppVersion).catch(() => undefined);
  }, []);

  const mine = sessionsForMe(sessions);
  const launchTargets = recentProjects(projects, sessions);

  return (
    <section className="home-dashboard" aria-label="홈 대시보드">
      <ControlOverview sessions={sessions} onSelectSession={onSelectSession}>
        <button type="button" className="text-button home-flow-toggle" aria-pressed={showFlow} onClick={toggleFlow}>
          <Waypoints size={13} aria-hidden="true" />
          <span>흐름</span>
        </button>
      </ControlOverview>
      {showFlow ? (
        <LiveFlowView
          sessions={sessions}
          projects={projects}
          workProjects={workProjects}
          projectMembership={projectMembership}
          agents={agents}
          sessionIndicators={sessionIndicators}
          excludedWorkProjects={excludedWorkProjects}
          reduceMotion={reduceMotion}
          appVersion={appVersion}
          duet={duet}
          onSelectSession={onSelectSession}
        />
      ) : (
        <>
          <section className="home-card home-card-monitor" aria-label="내 차례">
            <h2>내 차례</h2>
            {mine.length === 0 ? (
              <p className="home-empty">나를 기다리는 세션이 없습니다</p>
            ) : (
              <ul className="monitor-list">
                {mine.map((session) => {
                  const peers = sessions.filter((candidate) => candidate.projectId === session.projectId);
                  const label = sessionLabel(session, peers, agents);
                  const project = projects.find((candidate) => candidate.id === session.projectId) ?? null;
                  const branch = session.worktreeId ? worktrees.find((worktree) => worktree.id === session.worktreeId)?.branch : undefined;
                  const preview = promptPreview(lastPrompts?.[session.id] ?? "");
                  const claim =
                    resumeClaims.ownHostId === null
                      ? null
                      : latestClaim(resumeClaims.claims, resumeClaims.ownHostId, session.id);
                  const badge = claim ? claimBadge(claim, resumeClaims.ownActivity[session.id] ?? null) : null;
                  const duetRepo = duetRepoForPath(duetOverlaps, session.cwd);
                  return (
                    <li key={session.id}>
                      <button
                        type="button"
                        className={`monitor-row status-${session.status}`}
                        onClick={() => onSelectSession(session)}
                        aria-label={`${label} 세션으로 이동`}
                      >
                        <span className={`status-dot status-${session.status}`} aria-hidden="true" />
                        <span className="monitor-copy">
                          <span className="monitor-title">
                            <span className="monitor-name">{label}</span>
                            <FollowUpMark followUp={session.followUp} />
                          </span>
                          <span className="monitor-project">
                            {project ? projectName(project) : "도구"}
                            {branch ? ` · ${branch}` : ""} · {relativeTime(session.updatedAt)}
                          </span>
                          {preview ? (
                            <span className="monitor-last-prompt" title={preview.title}>
                              {preview.line}
                            </span>
                          ) : null}
                          {badge ? (
                            <span className="monitor-claim" title={badge}>
                              {badge}
                            </span>
                          ) : null}
                          {duetRepo ? (
                            <span className="monitor-duet" title={`겹친 파일: ${duetRepo.overlap.join(", ")}`}>
                              Duet 커밋과 겹침 · 파일 {duetRepo.overlap.length}개
                            </span>
                          ) : null}
                        </span>
                        <SessionChips chips={sessionIndicators?.[session.id]?.chips ?? []} />
                        <span className="monitor-status">
                          {statusLabels[session.status]}
                          {progressText(sessionIndicators?.[session.id]?.progress ?? null)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <HomePcJobs mails={assistants.mails} />
          <HomeDuetNotice snapshot={duet} onRefresh={refreshDuet} />
          <div className="home-grid">
          {workProjects.length > 0 ? (
            <section className="home-card home-card-work-projects" aria-label="업무 프로젝트">
              <h2>프로젝트</h2>
              <ul className="work-project-card-list">
                {workProjects.map((workProject) => {
                  const memberIds = new Set(
                    projects
                      .filter((project) => projectMembership[project.id]?.workProjectId === workProject.id)
                      .map((project) => project.id),
                  );
                  const activeSessionCount = sessions.filter(
                    (session) =>
                      session.projectId !== null &&
                      memberIds.has(session.projectId) &&
                      ACTIVE_SESSION_STATUSES.has(session.status),
                  ).length;
                  return (
                    <li key={workProject.id}>
                      <button
                        type="button"
                        className={[
                          "work-project-card",
                          categoryAccentClass(workProject.category, categories),
                          isWorkProjectDormant(workProject.status) ? "dormant" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() => onSelectWorkProject(workProject.id)}
                        aria-label={`${workProject.name} 프로젝트 열기`}
                      >
                        <Briefcase size={14} aria-hidden="true" />
                        <span className="work-project-card-copy">
                          <span className="work-project-card-name">{workProject.name}</span>
                          <span className="work-project-card-meta">
                            <span className="category-chip">{workProject.category}</span>
                            <TagChips tags={tagsByWorkProject[workProject.id] ?? []} />
                            <span className="meta-counts">
                              {workProject.status ? `${workProject.status} · ` : ""}폴더 {memberIds.size}개 · 활성 세션{" "}
                              {activeSessionCount}개
                            </span>
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          <CrossPcCard claims={resumeClaims.claims} onResumed={onResumed} />
          <section className="home-card" aria-label="새 세션">
            <h2>새 세션</h2>
            {launchTargets.length === 0 ? (
              <p className="home-empty">폴더를 열면 여기에 표시됩니다</p>
            ) : (
              <ul className="quick-launch-list">
                {launchTargets.map((project) => (
                  <li key={project.id}>
                    <span className="quick-launch-name" title={project.rootPath}>
                      {projectName(project)}
                    </span>
                    <span className="quick-launch-actions">
                      {agents.map((agent) => (
                        <button
                          key={agent.id}
                          type="button"
                          disabled={!agent.available || pendingAction || disabledReasonFor(project.id) !== null}
                          title={disabledReasonFor(project.id) ?? newSessionLabel(agent)}
                          aria-label={`${projectName(project)}에서 ${agent.label} 시작`}
                          onClick={() => onStartSession(project, agent.id)}
                        >
                          <AgentIcon
                            agent={agent}
                            size={13}
                            className={agent.available ? agentAccentClass(agent) : undefined}
                          />
                        </button>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          </div>
        </>
      )}
    </section>
  );
}
