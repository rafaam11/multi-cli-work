import type { AgentView } from "@shared/agent-types";
import type { TerminalSessionView, UpdaterStatus } from "@shared/api-types";
import type { SharedProject } from "@shared/project-types";
import type { SharedWorktree } from "@shared/worktree-types";
import type { ProjectCategorySetting } from "@shared/settings-types";
import type { SessionIndicators, SessionProgress, TerminalKind, TerminalStatus, ToolCommand } from "@shared/terminal-types";
import type { WorkProject, WorkProjectRole } from "@shared/work-project-types";
import { Briefcase, Clock, Info, LayoutGrid, Waypoints, Wrench } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { AgentIcon, GitHubIcon, agentAccentClass } from "./brand-icons";
import { motionDuration, motionEase } from "./motion-tokens";
import { FollowUpMark } from "./FollowUpMark";
import { HomeFollowUp } from "./HomeFollowUp";
import { HomeDuetNotice } from "./HomeDuetNotice";
import { refreshDuet, useDuetSnapshot } from "./use-duet";
import { duetRepoForPath } from "@shared/duet-types";
import { SessionChips } from "./SessionChips";
import { ControlOverview } from "./ControlOverview";
import { CrossPcCard } from "./CrossPcCard";
import { claimBadge, latestClaim } from "./cross-pc-model";
import { LiveFlowView } from "./flow/LiveFlowView";
import { UsageHistoryPanel } from "./UsageHistoryPanel";
import { recentProjects } from "./recent-folders";
import { TagChips } from "./TagChips";
import { useResumeClaims } from "./use-resume-claims";
import {
  TOOL_AGENT_ID,
  findAgent,
  newSessionLabel,
  projectName,
  relativeTime,
  sessionLabel,
  statusLabels,
  toolDetails,
  updaterStatusLabel,
} from "./session-labels";
import { categoryAccentClass, isWorkProjectDormant } from "./work-project-accent";

/** 홈이 카드 그리드를 보일지 흐름 그래프를 보일지. 마지막 선택을 localStorage에 남긴다. */
export type HomeViewMode = "cards" | "flow";
export const HOME_VIEW_KEY = "mcw.home.view";

function readHomeView(): HomeViewMode {
  try {
    return localStorage.getItem(HOME_VIEW_KEY) === "flow" ? "flow" : "cards";
  } catch {
    return "cards";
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

const STATUS_PRIORITY: Record<TerminalStatus, number> = {
  "awaiting-approval": 0,
  "awaiting-input": 1,
  working: 2,
  starting: 3,
  idle: 4,
  exited: 5,
  error: 5,
};

const TOOL_COMMANDS: ToolCommand[] = ["claude-update", "codex-update"];

function sortedSessionMonitor(sessions: TerminalSessionView[]): TerminalSessionView[] {
  return [...sessions].sort(
    (left, right) => STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status] || right.updatedAt.localeCompare(left.updatedAt),
  );
}

const ACTIVE_SESSION_STATUSES = new Set<TerminalStatus>([
  "starting",
  "working",
  "awaiting-input",
  "awaiting-approval",
  "idle",
]);

/** " · 40%" for a reported value, " · 진행 중" for a busy bar, nothing otherwise. */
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
  showUsageHistory?: boolean;
  projects: SharedProject[];
  workProjects: WorkProject[];
  projectMembership: Record<string, { workProjectId: string; role: WorkProjectRole }>;
  sessions: TerminalSessionView[];
  /** 🔒 묶음이 세션의 브랜치를 찾는 데 쓴다. 없으면 브랜치 없이 그린다. */
  worktrees?: SharedWorktree[];
  agents: AgentView[];
  activityLog: ActivityEntry[];
  pendingAction: boolean;
  /** 설정의 구분 목록 — 카드 색의 근거. 목록에 없는 구분은 회색 카드다. */
  categories: readonly ProjectCategorySetting[];
  /**
   * 업무 프로젝트 id → 붙은 태그. 카드에 얹는 용도라 기본값 `{}`를 둔다 — 이 프롭을 모르는 기존
   * 렌더는 그냥 칩 없는 카드를 그린다.
   */
  tagsByWorkProject?: Record<string, readonly string[]>;
  /** 세션 → 진행률·상태 칩. 모니터 행이 패인 머리줄과 같은 칩과 퍼센트를 보인다. */
  sessionIndicators?: Readonly<Record<string, SessionIndicators>>;
  /** 세션 id → 마지막 요청 본문. 모니터 행 아래에 한 줄로 보인다. */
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
  onStartTool(tool: ToolCommand): void;
  /** 다른 PC 세션을 이 PC에서 이어받아 새 세션이 열렸다. */
  onResumed?(sessionId: string): void;
}

export function HomeDashboard({
  showUsageHistory = true,
  projects,
  workProjects,
  projectMembership,
  sessions,
  worktrees = [],
  agents,
  activityLog,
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
  onStartTool,
  onResumed,
}: HomeDashboardProps) {
  const resumeClaims = useResumeClaims();
  const duet = useDuetSnapshot();
  const duetOverlaps = duet.enabled ? duet.repos.filter((repo) => repo.overlap.length > 0) : [];
  const [appVersion, setAppVersion] = useState("");
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus>({ state: "idle" });
  const [viewMode, setViewMode] = useState<HomeViewMode>(readHomeView);
  const chooseView = (next: HomeViewMode) => {
    setViewMode(next);
    try {
      localStorage.setItem(HOME_VIEW_KEY, next);
    } catch {
      // 저장소를 못 쓰면 이번 실행에서만 기억한다.
    }
  };

  useEffect(() => {
    // The first update check starts before this component mounts, so read the current state
    // instead of waiting for an event that may already have fired (same as UpdateBadge).
    void window.multiCliWork.updates.appVersion().then(setAppVersion).catch(() => undefined);
    void window.multiCliWork.updates.status().then(setUpdaterStatus).catch(() => undefined);
    return window.multiCliWork.updates.onEvent(setUpdaterStatus);
  }, []);

  const monitored = sortedSessionMonitor(sessions);
  const launchTargets = recentProjects(projects, sessions);
  const updaterBusy = updaterStatus.state === "checking" || updaterStatus.state === "downloading";
  const updaterDownloaded = updaterStatus.state === "downloaded";

  return (
    <section className="home-dashboard" aria-label="홈 대시보드">
      <HomeFollowUp sessions={sessions} projects={projects} worktrees={worktrees} agents={agents} onSelectSession={onSelectSession} />
      <HomeDuetNotice snapshot={duet} onRefresh={refreshDuet} />
      <ControlOverview sessions={sessions} onSelectSession={onSelectSession} />
      <div className="home-view-toggle" role="group" aria-label="홈 보기 방식">
        <button type="button" aria-pressed={viewMode === "cards"} onClick={() => chooseView("cards")}>
          <LayoutGrid size={13} aria-hidden="true" />
          <span>카드</span>
        </button>
        <button type="button" aria-pressed={viewMode === "flow"} onClick={() => chooseView("flow")}>
          <Waypoints size={13} aria-hidden="true" />
          <span>흐름</span>
        </button>
      </div>
      {viewMode === "flow" ? (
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
          <section className="home-card home-card-monitor" aria-label="세션 모니터">
            <h2>세션 모니터</h2>
            {monitored.length === 0 ? (
              <p className="home-empty">아직 세션이 없습니다</p>
            ) : (
              <ul className="monitor-list">
                {monitored.map((session) => {
                  const peers = sessions.filter((candidate) => candidate.projectId === session.projectId);
                  const label = sessionLabel(session, peers, agents);
                  const project = projects.find((candidate) => candidate.id === session.projectId) ?? null;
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
                          <span className="monitor-project">{project ? projectName(project) : "도구"}</span>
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

          <CrossPcCard claims={resumeClaims.claims} onResumed={onResumed} />

          <section className="home-card" aria-label="CLI 및 업데이트 상태">
            <h2>CLI &amp; 업데이트</h2>
            <ul className="cli-status-list">
              {agents.map((agent) => (
                <li key={agent.id} className={agent.available ? "installed" : "missing"}>
                  <AgentIcon agent={agent} size={14} className={agent.available ? agentAccentClass(agent) : undefined} />
                  <span>{agent.label}</span>
                  <span className="cli-status-value">{agent.available ? "설치됨" : "찾을 수 없음"}</span>
                </li>
              ))}
            </ul>
            <div className="tool-update-row">
              {TOOL_COMMANDS.map((tool) => {
                const installed = Boolean(findAgent(agents, TOOL_AGENT_ID[tool])?.available);
                return (
                  <button key={tool} type="button" className="text-button" disabled={!installed || pendingAction} onClick={() => onStartTool(tool)}>
                    <Wrench size={13} />
                    <span>{toolDetails[tool].menuLabel}</span>
                  </button>
                );
              })}
            </div>
            <div className="app-update-row">
              <span className={`update-status ${updaterStatus.state}`}>{updaterStatusLabel(updaterStatus)}</span>
              {updaterStatus.state === "installFailed" ? (
                <button type="button" className="text-button compact" title="자동 설치가 적용되지 않았습니다 — 릴리스 페이지에서 Setup.exe를 받아 실행하세요" onClick={() => void window.multiCliWork.updates.openReleases()}>
                  수동 설치
                </button>
              ) : (
                <button
                  type="button"
                  className="text-button compact"
                  disabled={updaterBusy}
                  onClick={() =>
                    void (updaterDownloaded ? window.multiCliWork.updates.install() : window.multiCliWork.updates.check())
                  }
                >
                  {updaterDownloaded ? "재시작" : "확인"}
                </button>
              )}
            </div>
          </section>

          <section className="home-card" aria-label="빠른 실행">
            <h2>빠른 실행</h2>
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

          <section className="home-card" aria-label="최근 활동">
            <h2>최근 활동</h2>
            {activityLog.length === 0 ? (
              <p className="home-empty">아직 이 세션에 활동이 없습니다</p>
            ) : (
              <ul className="activity-feed">
                {/* New entries drop in at the top; the ones already on screen at load just sit there. */}
                <AnimatePresence initial={false}>
                {activityLog.map((entry) => {
                  const session = sessions.find((candidate) => candidate.id === entry.sessionId);
                  const label = session
                    ? sessionLabel(
                        session,
                        sessions.filter((candidate) => candidate.projectId === session.projectId),
                        agents,
                      )
                    : entry.sessionLabel;
                  return (
                    <motion.li
                      key={entry.id}
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: motionDuration.base, ease: motionEase.out }}
                    >
                      <button
                        type="button"
                        className={`activity-row status-${entry.toStatus}`}
                        onClick={() => {
                          if (session) onSelectSession(session);
                        }}
                      >
                        <Clock size={12} aria-hidden="true" />
                        <span className="activity-copy">
                          <span className="activity-name">{label}</span>
                          <span className="activity-transition">
                            {statusLabels[entry.fromStatus]} &rarr; {statusLabels[entry.toStatus]}
                          </span>
                        </span>
                        <span className="activity-time">{relativeTime(entry.timestamp)}</span>
                      </button>
                    </motion.li>
                  );
                })}
                </AnimatePresence>
              </ul>
            )}
          </section>

          {showUsageHistory ? <UsageHistoryPanel /> : null}
          <section className="home-card home-card-app" aria-label="앱 및 시스템 바로가기">
            <h2>멀티 터미널 작업기</h2>
            <p className="app-version-line">
              <Info size={13} aria-hidden="true" />
              <span>v{appVersion}</span>
            </p>
            <div className="app-shortcut-row">
              <button type="button" className="text-button" onClick={() => void window.multiCliWork.updates.openReleases()}>
                <GitHubIcon size={13} />
                <span>릴리스 노트</span>
              </button>
              <button type="button" className="text-button" onClick={() => void window.multiCliWork.updates.openRepository()}>
                <GitHubIcon size={13} />
                <span>GitHub 저장소</span>
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
