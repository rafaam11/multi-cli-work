import type { AgentView } from "@shared/agent-types";
import type { TerminalSessionView } from "@shared/api-types";
import type { BoardMessage } from "@shared/board-types";
import type { SharedProject } from "@shared/project-types";
import type { WorkProject } from "@shared/work-project-types";
import type { CrossPcPcView } from "../cross-pc-model";
import type { FlowGraphInput } from "./flow-model";

/** 흐름 보기 테스트들이 같이 쓰는 고정 데이터. 앱 코드는 이 파일을 쓰지 않는다. */

export function agentFixture(id: string, label: string): AgentView {
  return {
    id,
    label,
    commands: [id],
    args: [],
    newSessionArgs: [],
    resumeArgs: [],
    conversationId: "none",
    statusAdapter: "signals",
    titleSource: "none",
    shiftEnter: "enter",
    icon: id,
    accentColor: null,
    builtin: true,
    available: true,
  };
}

export const agents: AgentView[] = [agentFixture("claude", "Claude Code"), agentFixture("codex", "Codex"), agentFixture("powershell", "PowerShell")];

export function projectFixture(id: string, displayName: string): SharedProject {
  return {
    id,
    rootPath: `C:\\dev\\${id}`,
    displayName,
    sources: ["manual"],
    providerRefs: { claude: [], codex: [] },
    status: null,
    memo: "",
    tracks: [],
    hidden: false,
    order: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

export const mcwRepo = projectFixture("mcw", "multi-cli-work");
export const docsFolder = projectFixture("docs", "R_바이브코딩");

export function sessionFixture(overrides: Partial<TerminalSessionView>): TerminalSessionView {
  return {
    id: "s1",
    projectId: mcwRepo.id,
    tool: null,
    title: null,
    name: null,
    kind: "claude",
    cwd: mcwRepo.rootPath,
    providerConversationId: null,
    interruptedByShutdown: false,
    status: "idle",
    pid: 100,
    exitCode: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

export const workProject: WorkProject = {
  id: "wp",
  name: "바이브코딩",
  category: "연구개발",
  status: null,
  memo: "",
  localFolders: [],
  members: [
    { projectId: mcwRepo.id, role: "repo" },
    { projectId: docsFolder.id, role: "docs" },
  ],
  order: 0,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

export const membership = {
  [mcwRepo.id]: { workProjectId: workProject.id, role: "repo" as const },
  [docsFolder.id]: { workProjectId: workProject.id, role: "docs" as const },
};


export function pcFixture(hostId: string, status: CrossPcPcView["status"] = "on"): CrossPcPcView {
  return {
    hostId,
    pcName: `PC-${hostId}`,
    status,
    statusLabel: status === "on" ? "켜져 있음" : "꺼짐",
    remoteRegistered: false,
    remoteConnected: false,
    projects: [],
    hiddenProjects: [],
    hiddenCount: 0,
  };
}

export function graphInput(overrides: Partial<FlowGraphInput> = {}): FlowGraphInput {
  return {
    sessions: [],
    projects: [mcwRepo, docsFolder],
    workProjects: [workProject],
    projectMembership: membership,
    agents,
    excludedWorkProjects: [],
    pcs: [],
    ...overrides,
  };
}

export function boardMessage(overrides: Partial<BoardMessage>): BoardMessage {
  return {
    id: "m1",
    projectId: mcwRepo.id,
    author: { kind: "session", sessionId: "s1", name: "Claude Code", agent: "claude" },
    kind: "direct",
    text: "리뷰 부탁해",
    to: [{ sessionId: "s2", name: "Codex", agent: "codex", delivery: "delivered" }],
    createdAt: "2026-12-06T01:00:00.000Z",
    ...overrides,
  };
}
