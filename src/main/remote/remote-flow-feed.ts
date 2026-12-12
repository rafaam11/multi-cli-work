import type { TerminalSessionView } from "../../shared/api-types";
import type { BoardMessage } from "../../shared/board-types";
import type { CrossPcEntry, DriveStatus } from "../../shared/cross-pc-types";
import type { DuetFlowSummary } from "../../shared/duet-types";
import { latestJkMessageBySession, replyExcerpt, signalsFromBoardMessage } from "../../shared/flow-signals";
import type { LocalSessionRecord } from "../../shared/handoff-types";
import type { LinearFlowSummary } from "../../shared/linear-types";
import type {
  RemoteFlowJk,
  RemoteFlowPcEntry,
  RemoteFlowRecord,
  RemoteFlowSignal,
  RemoteFlowSnapshot,
} from "../../shared/remote-flow-types";
import type { RemoteHostLink } from "../../shared/remote-types";
import type { WorkProjectRole } from "../../shared/work-project-types";

/**
 * 폰 원격의 흐름 보기에 보낼 것을 모으는 곳. 데스크톱 흐름 보기가 렌더러에서 따로 받는 세션·폴더·업무 프로젝트·
 * 인계 기록·jk 보드·Drive 상태·다른 PC·Linear 요약을 한 장(RemoteFlowSnapshot)으로 묶는다.
 *
 * - 구독자가 있을 때만 일한다. 마지막 구독자가 떠나면 타이머와 캐시를 놓는다.
 * - 바뀜 알림(notify)은 throttleMs 간격으로 묶어 한 장씩 보낸다. 알림이 빠지는 원천(레지스트리 파일 등)을 위해
 *   refreshMs마다 한 번 더 만든다.
 * - Linear는 비싸므로 폴더 목록이 바뀌었거나 linearMs가 지났을 때만 다시 묻는다.
 * - 보드 메시지는 묶지 않고 곧바로 신호로 보낸다. 폴더 둘을 건넌 전달은 전달 id로 한 번만 보낸다.
 */

export interface RemoteFlowFeedSource {
  sessions(): TerminalSessionView[];
  projects(): Promise<Array<{ id: string; rootPath: string; displayName: string | null }>>;
  workProjects(): Promise<Array<{ id: string; name: string; members: Array<{ projectId: string; role: WorkProjectRole }> }>>;
  agents(): Promise<Array<{ id: string; label: string }>>;
  excludedWorkProjects(): readonly string[];
  records(): readonly LocalSessionRecord[];
  board(projectId: string): Promise<BoardMessage[]>;
  drive(): DriveStatus;
  pcs(): CrossPcEntry[];
  hostLinks(): Promise<Record<string, RemoteHostLink>>;
  linear(projectIds: string[]): Promise<LinearFlowSummary>;
  /** Duet 커밋 수신 요약. 없으면(꺼짐·초기화 전) null. */
  duet?(): DuetFlowSummary | null;
  appVersion: string;
}

export interface RemoteFlowListener {
  snapshot(flow: RemoteFlowSnapshot): void;
  signals(signals: RemoteFlowSignal[]): void;
}

export interface RemoteFlowFeedOptions {
  source: RemoteFlowFeedSource;
  now?: () => number;
  throttleMs?: number;
  refreshMs?: number;
  linearMs?: number;
  log?: (message: string, error?: unknown) => void;
}

/** 폰에 보내는 요청 발췌 길이. 다른 PC 요약(pc.json)과 같다. */
export const FLOW_PROMPT_MAX = 300;
/** 폴더 하나에서 마지막 jk 메시지를 찾을 때 읽는 최근 메시지 수. 데스크톱 흐름 보기와 같다. */
export const FLOW_BOARD_LIMIT = 200;
/** jk 메시지 본문 상한. 상세 시트가 220자에서 자른다. */
const FLOW_JK_MAX = 400;
const SIGNAL_MEMORY = 500;

function cut(text: string, limit: number): string {
  const points = Array.from(text);
  return points.length > limit ? `${points.slice(0, limit).join("")}…` : text;
}

export function flowRecord(record: LocalSessionRecord): RemoteFlowRecord {
  const reply = record.lastReply ? replyExcerpt(record.lastReply.text) : null;
  return {
    branch: record.git?.branch ?? null,
    changedCount: record.git?.changedCount ?? null,
    ahead: record.git?.ahead ?? null,
    behind: record.git?.behind ?? null,
    lastPrompt: record.lastPrompt ? { text: cut(record.lastPrompt.text, FLOW_PROMPT_MAX), at: record.lastPrompt.at } : null,
    lastReply: record.lastReply && reply ? { text: reply, at: record.lastReply.at } : null,
  };
}

export function flowJk(message: BoardMessage): RemoteFlowJk {
  return {
    id: message.id,
    author:
      message.author.kind === "session"
        ? { kind: "session", sessionId: message.author.sessionId, name: message.author.name }
        : { kind: message.author.kind },
    to: message.to.map((recipient) => ({ sessionId: recipient.sessionId, name: recipient.name })),
    text: cut(message.text, FLOW_JK_MAX),
    createdAt: message.createdAt,
  };
}

/** 다른 PC 요약에서 마지막 요청 문구를 뺀다 — 흐름 그래프와 시트는 이름·상태·시각만 쓴다. */
export function flowPcs(entries: readonly CrossPcEntry[]): RemoteFlowPcEntry[] {
  return entries.map((entry) => ({
    ...entry,
    sessions: entry.sessions.map(({ lastPrompt: _lastPrompt, ...session }) => session),
  }));
}

export class RemoteFlowFeed {
  private readonly listeners = new Set<RemoteFlowListener>();
  private snapshot: RemoteFlowSnapshot | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private lastBuiltAt = Number.NEGATIVE_INFINITY;
  private building = false;
  private dirty = false;
  private linear: LinearFlowSummary | null = null;
  private linearKey: string | null = null;
  private linearAt = Number.NEGATIVE_INFINITY;
  private linearInFlight = false;
  private seenSignals = new Set<string>();
  private disposed = false;

  private readonly now: () => number;
  private readonly throttleMs: number;
  private readonly refreshMs: number;
  private readonly linearMs: number;

  constructor(private readonly options: RemoteFlowFeedOptions) {
    this.now = options.now ?? Date.now;
    this.throttleMs = options.throttleMs ?? 1_000;
    this.refreshMs = options.refreshMs ?? 30_000;
    this.linearMs = options.linearMs ?? 5 * 60_000;
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }

  subscribe(listener: RemoteFlowListener): () => void {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.refreshTimer = setInterval(() => this.notify(), this.refreshMs);
    }
    if (this.snapshot) listener.snapshot(this.snapshot);
    this.notify();
    return () => this.unsubscribe(listener);
  }

  /** 무언가 바뀌었다. 구독자가 없으면 아무것도 하지 않는다. */
  notify(): void {
    if (this.disposed || this.listeners.size === 0) return;
    if (this.building) {
      this.dirty = true;
      return;
    }
    if (this.timer) return;
    const delay = Math.max(0, this.lastBuiltAt + this.throttleMs - this.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.build();
    }, delay);
  }

  /** 보드에 새 메시지가 기록됐다. 신호는 곧바로, 마지막 jk 메시지는 다음 한 장에 실린다. */
  boardMessage(message: BoardMessage): void {
    if (this.disposed || this.listeners.size === 0) return;
    const fresh = signalsFromBoardMessage(message).filter((signal) => {
      if (!signal.key) return true;
      if (this.seenSignals.has(signal.key)) return false;
      this.seenSignals.add(signal.key);
      return true;
    });
    if (this.seenSignals.size > SIGNAL_MEMORY) this.seenSignals = new Set([...this.seenSignals].slice(-SIGNAL_MEMORY / 2));
    if (fresh.length > 0) for (const listener of this.listeners) listener.signals(fresh);
    this.notify();
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.stop();
  }

  private unsubscribe(listener: RemoteFlowListener): void {
    if (!this.listeners.delete(listener) || this.listeners.size > 0) return;
    this.stop();
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.timer = null;
    this.refreshTimer = null;
    this.snapshot = null;
    this.dirty = false;
    this.lastBuiltAt = Number.NEGATIVE_INFINITY;
  }

  private async build(): Promise<void> {
    if (this.listeners.size === 0) return;
    this.building = true;
    this.dirty = false;
    try {
      const snapshot = await this.gather();
      this.lastBuiltAt = this.now();
      if (this.listeners.size === 0 || this.disposed) return;
      this.snapshot = snapshot;
      for (const listener of this.listeners) listener.snapshot(snapshot);
    } catch (error) {
      this.lastBuiltAt = this.now();
      this.options.log?.("flow snapshot failed", error);
    } finally {
      this.building = false;
      if (this.dirty) this.notify();
    }
  }

  private async gather(): Promise<RemoteFlowSnapshot> {
    const { source } = this.options;
    const log = (what: string) => (error: unknown) => {
      this.options.log?.(`flow ${what} failed`, error);
    };
    const sessions = source.sessions();
    const folderIds = [...new Set(sessions.flatMap((session) => (session.projectId ? [session.projectId] : [])))].sort();
    const sessionIds = new Set(sessions.map((session) => session.id));
    this.refreshLinear(folderIds);

    const [projects, workProjects, agents, hostLinks, boards] = await Promise.all([
      source.projects().catch((error) => (log("projects")(error), [])),
      source.workProjects().catch((error) => (log("work projects")(error), [])),
      source.agents().catch((error) => (log("agents")(error), [])),
      source.hostLinks().catch((error) => (log("host links")(error), {})),
      Promise.all(
        folderIds.map((projectId) => source.board(projectId).catch((error) => (log("board")(error), [] as BoardMessage[]))),
      ),
    ]);

    // 그래프가 그리는 폴더만 싣는다 — 숨긴 폴더·쓰지 않는 폴더의 경로는 폰에 가지 않는다.
    const wanted = new Set(folderIds);
    const projectMembership: Record<string, { workProjectId: string; role: WorkProjectRole }> = {};
    for (const workProject of workProjects) {
      for (const member of workProject.members) {
        if (wanted.has(member.projectId)) projectMembership[member.projectId] = { workProjectId: workProject.id, role: member.role };
      }
    }
    const usedWorkProjects = new Set(Object.values(projectMembership).map((membership) => membership.workProjectId));

    const records: Record<string, RemoteFlowRecord> = {};
    for (const record of safely(() => source.records(), [], log("records"))) {
      if (sessionIds.has(record.sessionId) && !records[record.sessionId]) records[record.sessionId] = flowRecord(record);
    }
    const latestJk: Record<string, RemoteFlowJk> = {};
    for (const [sessionId, message] of Object.entries(latestJkMessageBySession(boards.flat()))) {
      if (sessionIds.has(sessionId)) latestJk[sessionId] = flowJk(message);
    }
    const drive = safely(() => source.drive(), null, log("drive"));

    return {
      generatedAt: new Date(this.now()).toISOString(),
      appVersion: source.appVersion,
      sessions: sessions.map((session) => ({
        id: session.id,
        projectId: session.projectId,
        kind: session.kind,
        status: session.status,
        createdAt: session.createdAt,
        name: session.name,
        title: session.title,
        tool: session.tool,
      })),
      projects: projects
        .filter((project) => wanted.has(project.id))
        .map((project) => ({ id: project.id, rootPath: project.rootPath, displayName: project.displayName })),
      workProjects: workProjects
        .filter((workProject) => usedWorkProjects.has(workProject.id))
        .map((workProject) => ({ id: workProject.id, name: workProject.name })),
      projectMembership,
      agents: agents.map((agent) => ({ id: agent.id, label: agent.label })),
      excludedWorkProjects: [...safely(() => source.excludedWorkProjects(), [], log("settings"))],
      pcs: flowPcs(safely(() => source.pcs(), [], log("pcs"))),
      hostLinks,
      linear: this.linear,
      drive: drive
        ? { state: drive.state, lastPublishedAt: drive.lastPublishedAt, lastError: drive.lastError }
        : { state: "off", lastPublishedAt: null, lastError: null },
      records,
      latestJk,
      // 감시기가 없는 호스트(테스트·구성 전)는 필드를 싣지 않는다 — 폰은 없으면 Duet 노드를 그리지 않는다.
      ...(source.duet ? { duet: safely(() => source.duet?.() ?? null, null, log("duet")) } : {}),
    };
  }

  /** 폴더 목록이 바뀌었거나 오래됐으면 Linear를 다시 묻는다. 답이 오면 한 장을 더 만든다. */
  private refreshLinear(folderIds: string[]): void {
    const key = folderIds.join("\n");
    if (this.linearInFlight) return;
    if (key === this.linearKey && this.now() - this.linearAt < this.linearMs) return;
    this.linearInFlight = true;
    this.linearKey = key;
    this.linearAt = this.now();
    void this.options.source
      .linear(folderIds)
      .then((summary) => {
        this.linear = summary;
      })
      .catch((error) => {
        this.options.log?.("flow linear failed", error);
      })
      .finally(() => {
        this.linearInFlight = false;
        this.notify();
      });
  }
}

function safely<T>(read: () => T, fallback: T, onError: (error: unknown) => void): T {
  try {
    return read();
  } catch (error) {
    onError(error);
    return fallback;
  }
}
