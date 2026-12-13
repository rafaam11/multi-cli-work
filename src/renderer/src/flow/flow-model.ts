import type { TerminalSessionView } from "@shared/api-types";
import type { LinearFlowSummary } from "@shared/linear-types";
import type { SharedProject } from "@shared/project-types";
import type { TerminalStatus } from "@shared/terminal-types";
import type { WorkProject, WorkProjectRole } from "@shared/work-project-types";
import type { DuetFlowSummary } from "@shared/duet-types";
import { DUET_NODE_ID, LINEAR_NODE_ID, MCW_NODE_ID, USER_NODE_ID, folderNodeId, pcNodeId, sessionNodeId } from "@shared/flow-signals";
import type { CrossPcPcView } from "../cross-pc-model";
import { projectName, sessionLabel, statusLabels, type LabelAgent, type LabelSession } from "../session-labels";

/**
 * 홈 흐름 보기의 그래프 모델. 화면 좌표는 flow-layout.ts가 맡고, 여기서는 무엇을 그리고 어떤 상태로 그릴지만
 * 정한다 — 렌더러가 이미 받는 세션·폴더·인계·Linear 요약만 쓰는 순수 함수다.
 */

export { DUET_NODE_ID, LINEAR_NODE_ID, MCW_NODE_ID, USER_NODE_ID, folderNodeId, pcNodeId, sessionNodeId };
export { latestJkMessageBySession, replyExcerpt, signalsFromBoardMessage, type FlowSignal } from "@shared/flow-signals";

export type FlowNodeKind = "user" | "mcw" | "session" | "folder" | "linear" | "pc" | "duet";

/**
 * 노드·엣지가 그려지는 상태. 세션 상태를 그대로 따르되 starting·idle은 정지(`idle`), exited는 흐림(`off`)이다.
 * 색은 앱 규칙을 따른다: 작업 청록, 입력 대기 보라, 승인 대기 앰버, 오류 레드.
 */
export type FlowTone = "working" | "awaiting-input" | "awaiting-approval" | "error" | "idle" | "off";

export interface FlowNode {
  id: string;
  kind: FlowNodeKind;
  label: string;
  sublabel: string;
  tone: FlowTone;
  /** session 노드의 세션 id. */
  sessionId?: string;
  /** session·folder 노드의 폴더 프로젝트 id. 도구 세션은 null. */
  projectId?: string | null;
  /** folder 노드: 업무 프로젝트에서 맡은 역할. `docs`는 Drive 과제폴더로 그린다. */
  folderRole?: WorkProjectRole;
  workProjectId?: string | null;
  /** 이 노드가 Drive 발행에서 빠진 업무 프로젝트에 속한다. */
  excluded?: boolean;
  /** pc 노드의 host id. */
  hostId?: string;
  /** session 노드의 에이전트 id. */
  agentId?: string;
}

export type FlowEdgeKind = "user-mcw" | "mcw-session" | "session-folder" | "session-linear" | "mcw-pc" | "mcw-duet";

export interface FlowEdge {
  id: string;
  kind: FlowEdgeKind;
  from: string;
  to: string;
  tone: FlowTone;
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** 그래프가 세션에서 읽는 필드만. 폰 원격은 이만큼만 받는다(remote-flow-types.ts). */
export type FlowSessionInput = LabelSession & Pick<TerminalSessionView, "projectId" | "status">;
export type FlowProjectInput = Pick<SharedProject, "id" | "rootPath" | "displayName">;
export type FlowWorkProjectInput = Pick<WorkProject, "id" | "name">;

export interface FlowGraphInput {
  sessions: readonly FlowSessionInput[];
  projects: readonly FlowProjectInput[];
  workProjects: readonly FlowWorkProjectInput[];
  projectMembership: Readonly<Record<string, { workProjectId: string; role: WorkProjectRole }>>;
  agents: readonly LabelAgent[];
  excludedWorkProjects: readonly string[];
  pcs: readonly CrossPcPcView[];
  /** Linear 요약. 아직 모르면 null — Linear 노드는 "확인 중"으로 그린다. */
  linear: LinearFlowSummary | null;
  /** Duet 커밋 수신 요약. 꺼져 있거나 최근 24시간에 Duet 커밋·겹침이 없으면 노드를 그리지 않는다. */
  duet?: DuetFlowSummary | null;
  /** 세션 id → " · 40%" 같은 진행률 꼬리. 없으면 빈 문자열. */
  progressSuffix?(sessionId: string): string;
}

export function toneOfStatus(status: TerminalStatus): FlowTone {
  switch (status) {
    case "working":
    case "awaiting-input":
    case "awaiting-approval":
    case "error":
      return status;
    case "exited":
      return "off";
    default:
      return "idle";
  }
}

/** 나를 부르는 정도: 승인 대기 > 입력 대기 > 오류. 없으면 null. */
function attentionTone(tones: readonly FlowTone[]): FlowTone | null {
  for (const tone of ["awaiting-approval", "awaiting-input", "error"] as const) {
    if (tones.includes(tone)) return tone;
  }
  return null;
}

/** 세션 → 작업 대상 엣지는 작업 중일 때만 흐른다. 대기·오류는 세션 노드와 MCW 쪽 엣지가 알린다. */
function resourceEdgeTone(tone: FlowTone): FlowTone {
  if (tone === "working" || tone === "off") return tone;
  return "idle";
}

function compareSessions(left: FlowSessionInput, right: FlowSessionInput): number {
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

export function buildFlowGraph(input: FlowGraphInput): FlowGraph {
  const projectsById = new Map(input.projects.map((project) => [project.id, project]));
  const workProjectsById = new Map(input.workProjects.map((workProject) => [workProject.id, workProject]));
  const excluded = new Set(input.excludedWorkProjects);
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];

  // 세션은 폴더별로 묶는다(폴더 이름순, 그 안은 만든 순). 폴더 없는 도구 세션은 맨 뒤.
  const groups = new Map<string, FlowSessionInput[]>();
  const tools: FlowSessionInput[] = [];
  for (const session of input.sessions) {
    if (session.projectId !== null && projectsById.has(session.projectId)) {
      const group = groups.get(session.projectId);
      if (group) group.push(session);
      else groups.set(session.projectId, [session]);
    } else {
      tools.push(session);
    }
  }
  const orderedProjectIds = [...groups.keys()].sort((left, right) =>
    projectName(projectsById.get(left)!).localeCompare(projectName(projectsById.get(right)!)) || left.localeCompare(right),
  );
  const orderedSessions = [
    ...orderedProjectIds.flatMap((projectId) => [...groups.get(projectId)!].sort(compareSessions)),
    ...[...tools].sort(compareSessions),
  ];

  const sessionTones = orderedSessions.map((session) => toneOfStatus(session.status));
  const attention = attentionTone(sessionTones);
  const anyWorking = sessionTones.includes("working");
  const waitingCount = orderedSessions.filter(
    (session) => session.status === "awaiting-input" || session.status === "awaiting-approval",
  ).length;
  const workingCount = sessionTones.filter((tone) => tone === "working").length;

  nodes.push({
    id: USER_NODE_ID,
    kind: "user",
    label: "나",
    sublabel: waitingCount > 0 ? `응답 대기 ${waitingCount}` : "대기 없음",
    tone: attention ?? "idle",
  });
  nodes.push({
    id: MCW_NODE_ID,
    kind: "mcw",
    label: "MCW",
    sublabel: `세션 ${orderedSessions.length} · 작업 ${workingCount}`,
    tone: attention ?? (anyWorking ? "working" : "idle"),
  });
  edges.push({ id: "user-mcw", kind: "user-mcw", from: USER_NODE_ID, to: MCW_NODE_ID, tone: attention ?? "idle" });

  const linearProjects = new Set(input.linear?.projects.map((project) => project.prjKey) ?? []);
  const linearKeyOf = (projectId: string | null): string | null => {
    if (!projectId || !input.linear?.configured) return null;
    const prjKey = input.linear.prjKeyByProject[projectId];
    return prjKey && linearProjects.has(prjKey) ? prjKey : null;
  };

  orderedSessions.forEach((session, index) => {
    const tone = sessionTones[index];
    const membership = session.projectId ? input.projectMembership[session.projectId] : undefined;
    const peers = input.sessions.filter((candidate) => candidate.projectId === session.projectId);
    const id = sessionNodeId(session.id);
    nodes.push({
      id,
      kind: "session",
      label: sessionLabel(session, peers, input.agents),
      sublabel: `${statusLabels[session.status]}${input.progressSuffix?.(session.id) ?? ""}`,
      tone,
      sessionId: session.id,
      projectId: session.projectId,
      workProjectId: membership?.workProjectId ?? null,
      excluded: membership ? excluded.has(membership.workProjectId) : false,
      agentId: session.kind,
    });
    edges.push({ id: `mcw-${id}`, kind: "mcw-session", from: MCW_NODE_ID, to: id, tone });
    if (session.projectId && projectsById.has(session.projectId)) {
      edges.push({
        id: `${id}-folder`,
        kind: "session-folder",
        from: id,
        to: folderNodeId(session.projectId),
        tone: resourceEdgeTone(tone),
      });
    }
    if (linearKeyOf(session.projectId)) {
      edges.push({ id: `${id}-linear`, kind: "session-linear", from: id, to: LINEAR_NODE_ID, tone: resourceEdgeTone(tone) });
    }
  });

  for (const projectId of orderedProjectIds) {
    const project = projectsById.get(projectId)!;
    const members = groups.get(projectId)!;
    const tones = members.map((session) => toneOfStatus(session.status));
    const membership = input.projectMembership[projectId];
    const role: WorkProjectRole = membership?.role ?? "repo";
    const workProject = membership ? workProjectsById.get(membership.workProjectId) : undefined;
    nodes.push({
      id: folderNodeId(projectId),
      kind: "folder",
      label: projectName(project),
      sublabel: `${role === "docs" ? "Drive 과제폴더" : "Git 레포"}${workProject ? ` · ${workProject.name}` : ""}`,
      tone: tones.includes("working") ? "working" : tones.every((tone) => tone === "off") ? "off" : "idle",
      projectId,
      folderRole: role,
      workProjectId: membership?.workProjectId ?? null,
      excluded: membership ? excluded.has(membership.workProjectId) : false,
    });
  }

  const linearSessions = orderedSessions.filter((session) => linearKeyOf(session.projectId) !== null);
  const linearTone: FlowTone = !input.linear?.configured
    ? "off"
    : linearSessions.some((session) => session.status === "working")
      ? "working"
      : "idle";
  const openTotal = input.linear?.projects.reduce((sum, project) => sum + project.openCount, 0) ?? 0;
  const anyCapped = input.linear?.projects.some((project) => project.capped) ?? false;
  nodes.push({
    id: LINEAR_NODE_ID,
    kind: "linear",
    label: "Linear",
    sublabel: !input.linear
      ? "확인 중"
      : !input.linear.configured
        ? "연결 안 됨"
        : input.linear.projects.length === 0
          ? "연결된 PRJ 없음"
          : `열린 이슈 ${openTotal}${anyCapped ? "+" : ""}`,
    tone: linearTone,
  });

  for (const pc of input.pcs) {
    const id = pcNodeId(pc.hostId);
    const sessionCount = pc.projects.length + pc.hiddenCount;
    nodes.push({
      id,
      kind: "pc",
      label: pc.pcName,
      sublabel: `${pc.statusLabel}${sessionCount > 0 ? ` · 프로젝트 ${sessionCount}` : ""}`,
      tone: pc.status === "on" ? "idle" : "off",
      hostId: pc.hostId,
    });
    edges.push({ id: `mcw-${id}`, kind: "mcw-pc", from: MCW_NODE_ID, to: id, tone: pc.status === "on" ? "idle" : "off" });
  }

  const duetNode = buildDuetNode(input.duet ?? null);
  if (duetNode) {
    nodes.push(duetNode);
    edges.push({ id: `mcw-${DUET_NODE_ID}`, kind: "mcw-duet", from: MCW_NODE_ID, to: DUET_NODE_ID, tone: duetNode.tone });
  }

  return { nodes, edges };
}

/**
 * Duet 노드: 겹침이 있으면 승인 대기 색(앰버), 받을 커밋이 있으면 작업 색, 이미 반영된 최근 커밋만 있으면 정지.
 * 최근 24시간에 아무것도 없으면 그리지 않는다.
 */
function buildDuetNode(duet: DuetFlowSummary | null): FlowNode | null {
  if (!duet) return null;
  const repos = duet.repos.filter((repo) => repo.recent > 0 || repo.overlap > 0);
  if (repos.length === 0) return null;
  const pending = repos.reduce((sum, repo) => sum + repo.pending, 0);
  const recent = repos.reduce((sum, repo) => sum + repo.recent, 0);
  const overlapRepos = repos.filter((repo) => repo.overlap > 0).length;
  const parts = [pending > 0 ? `받을 커밋 ${pending}` : `최근 커밋 ${recent}`];
  if (overlapRepos > 0) parts.push(`겹침 ${overlapRepos}`);
  return {
    id: DUET_NODE_ID,
    kind: "duet",
    label: "Duet",
    sublabel: parts.join(" · "),
    tone: overlapRepos > 0 ? "awaiting-approval" : pending > 0 ? "working" : "idle",
  };
}
