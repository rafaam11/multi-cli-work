import type { CrossPcEntry, DriveStatus, PcSessionSummary } from "./cross-pc-types";
import type { DuetFlowSummary } from "./duet-types";
import type { LinearFlowSummary } from "./linear-types";
import type { RemoteHostLink } from "./remote-types";
import type { TerminalKind, TerminalStatus, ToolCommand } from "./terminal-types";
import type { WorkProjectRole } from "./work-project-types";

/**
 * 폰 원격의 흐름 보기(2026-12-11). 호스트가 welcome.capabilities에 이 값을 실으면 원격 화면이 흐름 토글을 보이고,
 * 보기가 열려 있는 동안만 flow-subscribe로 받는다. 구버전 호스트에서는 토글이 숨는다.
 */
export const REMOTE_FLOW_CAPABILITY = "flow-v1";

/** 그래프 이름표·상태에 쓰는 세션 필드만. */
export interface RemoteFlowSession {
  id: string;
  projectId: string | null;
  kind: TerminalKind;
  status: TerminalStatus;
  createdAt: string;
  name: string | null;
  title: string | null;
  tool: ToolCommand | null;
}

/** 인계 기록에서 상세 시트가 보이는 것만. 요청·출력은 잘라서 싣는다. */
export interface RemoteFlowRecord {
  branch: string | null;
  changedCount: number | null;
  ahead: number | null;
  behind: number | null;
  lastPrompt: { text: string; at: string } | null;
  /** 앞 몇 줄만 자른 발췌. */
  lastReply: { text: string; at: string } | null;
}

/** 세션 하나가 보내거나 받은 마지막 jk 메시지. 받는 이는 세션 id와 보드에 적힌 이름만. */
export interface RemoteFlowJk {
  id: string;
  author: { kind: "session"; sessionId: string; name: string } | { kind: "user" } | { kind: "system" };
  to: Array<{ sessionId: string; name: string }>;
  text: string;
  createdAt: string;
}

/** 다른 PC의 세션 요약에서 마지막 요청 문구는 빼고 보낸다. */
export type RemoteFlowPcSession = Omit<PcSessionSummary, "lastPrompt">;
export type RemoteFlowPcEntry = Omit<CrossPcEntry, "sessions"> & { sessions: RemoteFlowPcSession[] };

/**
 * 흐름 보기 한 장. 원격 화면은 데스크톱 흐름 보기와 같은 그래프 모델(buildFlowGraph)에 이것을 넣어 그린다.
 * 바뀔 때마다 통째로 다시 온다(약 1초 간격으로 묶음).
 */
export interface RemoteFlowSnapshot {
  generatedAt: string;
  appVersion: string;
  sessions: RemoteFlowSession[];
  projects: Array<{ id: string; rootPath: string; displayName: string | null }>;
  workProjects: Array<{ id: string; name: string }>;
  projectMembership: Record<string, { workProjectId: string; role: WorkProjectRole }>;
  agents: Array<{ id: string; label: string }>;
  /** Drive 발행에서 빠진 업무 프로젝트 id. 그 노드는 자물쇠로 그린다. */
  excludedWorkProjects: string[];
  pcs: RemoteFlowPcEntry[];
  /** 다른 PC host id → 이 호스트의 원격 연결 상태. 주소는 싣지 않는다. */
  hostLinks: Record<string, RemoteHostLink>;
  /** 아직 모르면 null. */
  linear: LinearFlowSummary | null;
  drive: Pick<DriveStatus, "state" | "lastPublishedAt" | "lastError">;
  /** 세션 id → 인계 기록 요약. */
  records: Record<string, RemoteFlowRecord>;
  /** 세션 id → 마지막 jk 메시지. */
  latestJk: Record<string, RemoteFlowJk>;
  /** Duet 커밋 수신 요약(레포 이름과 개수만). 꺼져 있으면 null, 구버전 호스트는 싣지 않는다. */
  duet?: DuetFlowSummary | null;
}

/** 그래프 위를 한 번 지나가는 신호. 노드 id는 shared/flow-signals.ts를 따른다. */
export interface RemoteFlowSignal {
  from: string;
  to: string;
  tone: "message" | "handoff" | "publish" | "arrive";
  key?: string;
}
