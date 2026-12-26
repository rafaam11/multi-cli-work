import type { AgentId, AgentView } from "@shared/agent-types";
import type { TerminalSessionView, UpdaterStatus } from "@shared/api-types";
import type { SharedProject } from "@shared/project-types";
import type { TerminalStatus, ToolCommand } from "@shared/terminal-types";

export type IconComponent = (props: { size?: number; className?: string }) => JSX.Element;

/**
 * A session outlives the agent that started it: removing an agent from `agents.json` must not take
 * its sessions' scrollback with it. So every lookup here tolerates an agent that is no longer known.
 */
export function findAgent<T extends Pick<AgentView, "id">>(agents: readonly T[], agentId: AgentId): T | undefined {
  return agents.find((agent) => agent.id === agentId);
}

/** 이름표에 쓰는 에이전트 필드만. 폰 원격의 흐름 보기도 같은 이름표를 쓴다. */
export type LabelAgent = Pick<AgentView, "id" | "label">;

export function agentLabel(agents: readonly LabelAgent[], agentId: AgentId): string {
  return findAgent(agents, agentId)?.label ?? agentId;
}

export function isUnknownAgent(agents: readonly AgentView[], agentId: AgentId): boolean {
  return findAgent(agents, agentId) === undefined;
}

export function newSessionLabel(agent: AgentView): string {
  return `새 ${agent.label} 세션`;
}

/** Maintenance commands update a built-in CLI, so each one is tied to that agent's executable. */
const TOOL_AGENT_ID: Record<Exclude<ToolCommand, "all-update">, AgentId> = {
  "claude-update": "claude",
  "codex-update": "codex",
  "agy-update": "agy",
};

/** 모두 업데이트는 설치된 CLI만 돌리므로 하나라도 있으면 쓸 수 있다. */
export function toolAvailable(agents: readonly AgentView[], tool: ToolCommand): boolean {
  const ids = tool === "all-update" ? Object.values(TOOL_AGENT_ID) : [TOOL_AGENT_ID[tool]];
  return ids.some((id) => Boolean(findAgent(agents, id)?.available));
}

export const toolDetails: Record<ToolCommand, { label: string; menuLabel: string }> = {
  "all-update": { label: "CLI 모두 업데이트", menuLabel: "CLI 모두 업데이트" },
  "claude-update": { label: "Claude Code 업데이트", menuLabel: "Claude Code 업데이트" },
  "codex-update": { label: "Codex 업데이트", menuLabel: "Codex 업데이트" },
  "agy-update": { label: "Antigravity 업데이트", menuLabel: "Antigravity 업데이트" },
};

export const statusLabels: Record<TerminalStatus, string> = {
  starting: "시작 중",
  working: "작업 중",
  "awaiting-input": "입력 대기",
  "awaiting-approval": "승인 대기",
  idle: "대기",
  exited: "종료됨",
  error: "오류",
};

export function projectName(project: Pick<SharedProject, "rootPath" | "displayName">): string {
  const fallback = project.rootPath.split(/[\\/]/).filter(Boolean).at(-1);
  return project.displayName?.trim() || fallback || project.rootPath;
}

export function relativeTime(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "방금 전";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.round(hours / 24)}일 전`;
}

export function updaterStatusLabel(status: UpdaterStatus): string {
  switch (status.state) {
    case "checking":
      return "업데이트 확인 중";
    case "available":
      return `${status.version} 업데이트 가능`;
    case "downloading":
      return `다운로드 중 ${status.percent}%`;
    case "downloaded":
      return `${status.version} 업데이트 설치 준비 완료`;
    case "installFailed":
      return `${status.version} 설치 실패`;
    case "error":
      return "업데이트 확인 실패";
    default:
      return "최신 버전";
  }
}

/** 세션 이름표에 쓰는 필드만. 폰 원격의 흐름 보기는 세션 전체가 아니라 이것만 받는다. */
export type LabelSession = Pick<TerminalSessionView, "id" | "kind" | "createdAt" | "name" | "title" | "tool">;

/** A session shows what it is working on: the name the user gave it, else the provider's title. */
function ownName(session: LabelSession): string | null {
  const name = session.name?.trim();
  if (name) return name;
  if (session.tool) return toolDetails[session.tool].label;
  return session.title?.trim() || null;
}

/**
 * Sessions with nothing to show fall back to the agent's name, and those are numbered so they stay
 * tellable apart. Numbering only counts the other fallbacks, so it stays contiguous as titles arrive.
 */
export function sessionLabel(
  session: LabelSession,
  peers: readonly LabelSession[],
  agents: readonly LabelAgent[],
): string {
  const own = ownName(session);
  if (own) return own;
  const base = agentLabel(agents, session.kind);
  const unnamed = peers
    .filter((candidate) => candidate.kind === session.kind && ownName(candidate) === null)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
  if (unnamed.length < 2) return base;
  return `${base} ${unnamed.findIndex((candidate) => candidate.id === session.id) + 1}`;
}
