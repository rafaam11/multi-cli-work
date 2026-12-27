import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { type AgentDefinition, type AgentId, isTranscriptTitleSource } from "../../shared/agent-types";
import {
  MAX_VISIBLE_SESSIONS,
  type AppStateV1,
  type PersistedTerminalSession,
  type SlotViewState,
} from "../../shared/app-state-types";
import type {
  CreateTerminalInput,
  ForkTerminalInput,
  CreateToolTerminalInput,
  ResumeTerminalInput,
  SlotViewsInput,
  TerminalAttachResult,
  TerminalSessionView,
} from "../../shared/api-types";
import type { SessionFollowUp } from "../../shared/follow-up";
import { REMOTE_CONTROL_AGENT_ID } from "../../shared/remote-control-types";
import type { SharedProject } from "../../shared/project-types";
import type { SharedWorktree } from "../../shared/worktree-types";
import type {
  TerminalAttachment,
  TerminalEvent,
  TerminalLaunchSpec,
  TerminalSession,
  TerminalStatus,
  TerminalWorkerEvent,
  ToolCommand,
} from "../../shared/terminal-types";
import { buildAgentLaunch } from "../agents/agent-launch";
import { parseCodexExitConversationId } from "../providers/codex-resume";
import { parseAgyExitConversationId } from "../providers/agy-conversation";
import { isLaunchProfileAgent } from "../../shared/launch-profile";
import { agentExecutable, buildToolLaunch, type ProviderExecutables } from "../providers/provider-launch";
import { cleanupProviderStatusFiles, deleteProviderStatusFile } from "../providers/provider-status";
import type { ProviderStatusEvent } from "../providers/provider-status";
import {
  appendSessionLog,
  deleteSessionLog,
  readAppState,
  readSessionLog,
  sweepStaleStateTemps,
  updateAppState,
} from "../state/app-state";
import { lastReplaySize, sizeMarker } from "../../shared/terminal-replay";
import { DEFAULT_TERMINAL_SIZE } from "../../shared/terminal-types";
import { stripTerminalControls } from "../../shared/terminal-text";

/**
 * 지난 저장본과 비교해, 숨김에서 작업공간으로 나왔거나 어느 폴더 그리드에도 없다가 새로 놓인 ✓ 세션.
 * 폴더 그리드 조건은 "새로 놓임"만 본다. 표시를 붙이는 순간에는 세션이 이미 그리드에 있으니,
 * 렌더러가 치우기 전에 도착한 저장이 ✓를 지우지 않는다.
 */
function doneSessionsPutBack(
  previous: Pick<AppStateV1, "folderViews" | "hiddenPanes">,
  next: { folderViews: Record<string, SlotViewState>; workspace: SlotViewState },
  done: ReadonlySet<string>,
): string[] {
  const wasHidden = new Set(previous.hiddenPanes?.slots ?? []);
  const wasOnFolder = new Set(Object.values(previous.folderViews ?? {}).flatMap((view) => view.slots));
  const putBack = new Set<string>();
  for (const id of next.workspace.slots) if (id !== null && wasHidden.has(id)) putBack.add(id);
  for (const view of Object.values(next.folderViews)) {
    for (const id of view.slots) if (id !== null && !wasOnFolder.has(id)) putBack.add(id);
  }
  return [...putBack].filter((id) => done.has(id));
}

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const LOG_TRIM_SLACK_BYTES = 256 * 1024;
const DEFAULT_LOG_FLUSH_MS = 100;
/**
 * How many interrupted sessions may resume at the same time. A grid attaches up to six panes in one
 * breath, and each interrupted one would otherwise spawn its CLI right then — six `claude --resume`
 * processes starting together. The rest wait their turn; nothing is dropped.
 */
const MAX_CONCURRENT_AUTO_RESUMES = 2;

/**
 * Every saved view with this session replaced by an empty slot. Keys the state file never had stay
 * absent, so removing a session from a state file that predates saved views leaves its shape alone.
 */
function clearSessionFromViews(state: AppStateV1, sessionId: string): Partial<AppStateV1> {
  const clear = (view: SlotViewState): SlotViewState => ({
    layoutId: view.layoutId,
    slots: view.slots.map((id) => (id === sessionId ? null : id)),
  });
  return {
    ...(state.folderViews
      ? {
          folderViews: Object.fromEntries(
            Object.entries(state.folderViews).map(([projectId, view]) => [projectId, clear(view)]),
          ),
        }
      : {}),
    ...(state.workspace ? { workspace: clear(state.workspace) } : {}),
    ...(state.hiddenPanes ? { hiddenPanes: clear(state.hiddenPanes) } : {}),
  };
}

/** Written into the session log before an auto-resume, so the boundary survives later re-reads. */
export function resumeSeparatorText(nowIso: string): string {
  const stamp = nowIso.replace("T", " ").slice(0, 16);
  return `\r\n\x1b[2m── 세션 재개됨 (앱 재시작) · ${stamp} ──\x1b[0m\r\n\r\n`;
}

export interface TerminalWorkerGateway {
  create(spec: TerminalLaunchSpec): Promise<TerminalSession>;
  attach(sessionId: string): Promise<TerminalAttachment>;
  write(sessionId: string, data: string): Promise<void>;
  resize(sessionId: string, cols: number, rows: number): Promise<void>;
  stop(sessionId: string): Promise<void>;
  release(sessionId: string, generation?: string, force?: boolean): Promise<void>;
  onEvent(listener: (event: TerminalWorkerEvent) => void): () => void;
  onExit(listener: (code: number) => void): () => void;
}

/** 세션별 "계속"·"끝" 표시의 저장소. state.json과 별개 파일이라 코디네이터가 view에만 얹는다. */
export interface SessionMarksGateway {
  /** knownIds에 있는 표시만 돌려준다. 나머지는 파일에서도 지우되, prune이 false면 그대로 둔다. */
  load(knownIds: ReadonlySet<string>, options?: { prune?: boolean }): Promise<Record<string, SessionFollowUp>>;
  set(sessionId: string, followUp: SessionFollowUp | null): Promise<void>;
}

export interface TerminalCoordinatorOptions {
  /** 없으면 표시는 메모리에만 산다(테스트용). */
  marks?: SessionMarksGateway;
  worker: TerminalWorkerGateway;
  statePath: string;
  logDir: string;
  statusDir?: string;
  claudeSettingsPath: string;
  codexProfileName?: string;
  getProject(projectId: string): Promise<SharedProject | null>;
  getLaunchProfile?(agentId: string, profileId?: string | null): Promise<import("../../shared/launch-profile").LaunchProfile | null>;
  /** Null when the worktree was removed (from the app or by hand). Absent in tests without worktrees. */
  getWorktree?(worktreeId: string): Promise<SharedWorktree | null>;
  resolveWorkspace?(projectId: string, cwd: string): Promise<{ cwd: string; worktreeId?: string } | null>;
  readWorkspace?(transcriptPath: string, since?: string): Promise<string | null>;
  shellIntegrationPath?: string;
  getExecutables(): Promise<ProviderExecutables>;
  /**
   * Path of the work-project brief for a folder's owning 업무 프로젝트, or null when the folder is
   * 미분류. Written fresh per launch by the provider; the coordinator only forwards the path via
   * the MULTI_CLI_WORK_PROJECT_BRIEF env variable. Absent in tests without work projects.
   * `launch` says which session and agent asked — the provider only syncs repos for Claude·Codex.
   */
  getWorkProjectBrief?(projectId: string, launch: { sessionId: string; agentId: AgentId }): Promise<string | null>;
  /** Arguments the app adds to an agent session's launch — the jk MCP server's config. */
  extraLaunchArgs?(agent: AgentDefinition, sessionId: string): Promise<string[]>;
  /**
   * Environment the app adds to an agent session — for Antigravity, which takes no per-session MCP
   * config, where the jk MCP server is (read by the app's agy plugin).
   */
  extraLaunchEnv?(agent: AgentDefinition): Record<string, string>;
  /** Null when a session names an agent the user has since removed from `agents.json`. */
  getAgent(agentId: AgentId): AgentDefinition | null;
  toolSessionCwd(): string;
  env: Record<string, string>;
  idFactory(): string;
  now(): string;
  /** Reads what the provider currently calls this session. Absent in tests that do not need titles. */
  readTitle?(session: TerminalSessionView, agent: AgentDefinition, transcriptPath?: string): Promise<string | null>;
  /**
   * Scans a session's transcript for files the agent edited since the last poll, folding any new
   * ones into a shared index. Returns whether anything new was found. Absent in tests that don't
   * need this; driven by the same timer as `readTitle`.
   */
  readAgentEdits?(session: TerminalSessionView, agent: AgentDefinition, transcriptPath?: string): Promise<boolean>;
  titlePollMs?: number;
  appendLog?: typeof appendSessionLog;
  logFlushMs?: number;
  /** 없으면 켬 — 설정 도입 전과 동일. 꺼지면 lazy auto-resume만 죽고 수동 재개는 그대로다. */
  autoResumeEnabled?(): boolean;
  /** Shell OSC cwd 검증용 디렉터리 존재 확인. 테스트에서 주입할 수 있다. */
  isDirectory?(dirPath: string): Promise<boolean>;
  /**
   * Whether the provider saved this conversation, so it can be resumed. Absent, or for a provider
   * whose transcripts we cannot locate, every conversation is taken to exist.
   */
  hasProviderConversation?(session: TerminalSessionView, agent: AgentDefinition, conversationId: string): Promise<boolean>;
  onCodexStatus?(sessionId: string, event: ProviderStatusEvent): void;
  /**
   * For a CLI that mints its own conversation id and reports it by no hook (Antigravity): the id of
   * the conversation a live session is having, read from what the CLI wrote since `since` (epoch ms).
   * `claimed` are the ids other sessions hold. Polled on the title timer until it answers.
   */
  findConversation?(
    session: TerminalSessionView,
    agent: AgentDefinition,
    since: number,
    claimed: ReadonlySet<string>,
  ): Promise<string | null>;
}

/** Ids that agents with no hook print on exit, read back from the session log. */
const EXIT_FOOTER_PARSERS: Partial<Record<AgentId, (output: string) => string | null>> = {
  codex: parseCodexExitConversationId,
  agy: parseAgyExitConversationId,
};

/** A built-in whose conversation the app has to find by itself, without a hook naming it. */
function findsConversationItself(agent: AgentDefinition): boolean {
  return agent.builtin && agent.conversationId === "provider-assigned" && agent.id !== "codex";
}

const DEFAULT_TITLE_POLL_MS = 2_000;

export interface LaunchOptions {
  /** False for background launches that must not steal the user's current selection. Default true. */
  updateSelection?: boolean;
  /** Main-owned history to seed into a replacement worker's bounded replay buffer. */
  initialReplay?: string;
  /** Durable prefix for a successful replacement, before any output its worker emitted. */
  logPrefix?: string;
  /** Lazy auto-resume must not open an interactive conversation picker. Manual resume may. */
  allowConversationPicker?: boolean;
}

function persistedSession(view: TerminalSessionView): PersistedTerminalSession {
  return {
    id: view.id,
    projectId: view.projectId,
    tool: view.tool,
    title: view.title,
    name: view.name,
    kind: view.kind,
    cwd: view.cwd,
    // Omitted, not null, for root sessions — a state file without worktrees must not change shape.
    ...(view.worktreeId !== undefined ? { worktreeId: view.worktreeId } : {}),
    providerConversationId: view.providerConversationId,
    interruptedByShutdown: view.interruptedByShutdown,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  };
}

function exitedView(session: PersistedTerminalSession): TerminalSessionView {
  return { ...session, status: "exited", pid: null, exitCode: null };
}

/** Main owns session metadata and provider status; the worker only wins when it proves the PTY exited. */
function mergeWorkerAttachment(view: TerminalSessionView, worker: TerminalSession): TerminalSessionView {
  if (view.status === "exited" || view.status === "error") return { ...view };
  if (worker.status !== "exited") {
    return {
      ...view,
      status: view.status === "starting" ? worker.status : view.status,
      pid: worker.pid,
    };
  }
  return {
    ...view,
    status: "exited",
    pid: null,
    updatedAt: worker.updatedAt,
    exitCode: worker.exitCode,
  };
}

export class TerminalCoordinator {
  private readonly views = new Map<string, TerminalSessionView>();
  private readonly subscribers = new Set<(event: TerminalEvent) => void>();
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly pendingLogChunks = new Map<string, string[]>();
  private readonly launchingLogChunks = new Map<string, string[]>();
  private readonly logFlushTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly logWrites = new Map<string, Promise<void>>();
  private readonly generations = new Map<string, string>();
  private readonly pendingReleases = new Map<string, string>();
  private readonly removedSessionIds = new Set<string>();
  private readonly pendingResumes = new Map<string, Promise<string | null>>();
  /** Auto-resumes running right now, and the attaches waiting for one of those slots to free up. */
  private activeAutoResumes = 0;
  private readonly autoResumeQueue: Array<() => void> = [];
  private readonly transcriptPaths = new Map<string, string>();
  private readonly shellProviders = new Map<string, { provider: "codex" | "claude"; conversationId: string; transcriptPath?: string; startedAt: string }>();
  private readonly transcriptStartedAt = new Map<string, string>();
  /** When each session's current process was launched (epoch ms), for `findConversation`. */
  private readonly launchedAt = new Map<string, number>();
  private conversationPoll: Promise<void> | null = null;
  private readonly workspaceEventTimes = new Map<string, number>();
  private workspacePoll: Promise<void> | null = null;
  private readonly pendingProviderStarts = new Map<string, ProviderStatusEvent>();
  private readonly pendingCodexStatuses = new Map<string, ProviderStatusEvent>();
  private readonly pendingWorkerEvents = new Map<string, Exclude<TerminalWorkerEvent, { type: "data" | "size" }>>();
  private readonly launchingSessionIds = new Set<string>();
  private eventChain: Promise<void> = Promise.resolve();
  private titleTimer: ReturnType<typeof setInterval> | null = null;
  /** Sessions on the renderer's 숨김 shelf, as of its last save. The remote list shows them apart. */
  private hiddenIds = new Set<string>();
  private readonly shelfListeners = new Set<() => void>();

  constructor(private readonly options: TerminalCoordinatorOptions) {
    options.worker.onEvent((event) => {
      if (event.type === "data") this.handleDataEvent(event);
      else if (event.type === "size") this.handleSizeEvent(event);
      else this.enqueueEvent(() => this.handleWorkerEvent(event));
    });
    options.worker.onExit((code) => {
      this.enqueueEvent(() => this.handleWorkerExit(code));
    });
  }

  async initialize(): Promise<void> {
    await sweepStaleStateTemps(this.options.statePath).catch((error) =>
      this.reportAsyncError("State temp cleanup failed", error),
    );
    const snapshot = await readAppState({ statePath: this.options.statePath });
    for (const session of Object.values(snapshot.state.sessions)) this.views.set(session.id, exitedView(session));
    this.hiddenIds = this.knownSessionIds(snapshot.state.hiddenPanes?.slots ?? []);
    if (this.options.marks) {
      // 표시 파일을 못 읽어도 세션은 뜬다 — 표시만 없는 채로 시작한다.
      // 세션 목록이 state.json 본 파일에서 왔을 때만 목록에 없는 표시를 파일에서 지운다. 백업이나 빈
      // 상태에서 왔으면 그보다 새 세션의 표시가 목록에 없을 뿐이라, 지우면 되돌릴 수 없다.
      try {
        const marks = await this.options.marks.load(new Set(this.views.keys()), {
          prune: snapshot.source === "primary",
        });
        for (const [id, followUp] of Object.entries(marks)) {
          const view = this.views.get(id);
          if (view) view.followUp = followUp;
        }
      } catch (error) {
        this.reportAsyncError("Session marks load failed", error);
      }
    }
    if (this.options.statusDir) {
      await cleanupProviderStatusFiles(this.options.statusDir, new Set(this.views.keys())).catch((error) =>
        this.reportAsyncError("Provider status cleanup failed", error),
      );
    }
  }

  list(): TerminalSessionView[] {
    return [...this.views.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  ownsActivity(event: import("../../shared/activity-types").ProviderActivity): boolean {
    return !this.removedSessionIds.has(event.sessionId) && this.generations.get(event.sessionId) === event.generation &&
      (this.views.get(event.sessionId)?.kind === event.provider || this.launchingSessionIds.has(event.sessionId));
  }

  state() {
    return readAppState({ statePath: this.options.statePath });
  }

  async create(input: CreateTerminalInput, options: LaunchOptions = {}): Promise<TerminalSessionView> {
    this.validateDimensions(input.cols, input.rows);
    const project = await this.options.getProject(input.projectId);
    if (!project) throw new Error(`Unknown project: ${input.projectId}`);
    const worktree = input.worktreeId ? await this.requireWorktree(input.worktreeId, project.id) : null;
    const agent = this.requireAgent(input.kind);
    const profiled = agent.builtin && isLaunchProfileAgent(agent.id);
    if (input.launchProfileId && !profiled) throw new Error("이 CLI에는 시작 프로필을 적용할 수 없습니다");
    if (input.launchProfileId && !this.options.getLaunchProfile) throw new Error("시작 프로필을 사용할 수 없습니다");
    const launchProfile = profiled
      ? await this.options.getLaunchProfile?.(agent.id, input.launchProfileId) : null;
    return this.launch({
      launchProfile,
      sessionId: this.options.idFactory(),
      projectId: project.id,
      tool: null,
      cwd: worktree ? worktree.path : project.rootPath,
      ...(worktree ? { worktreeId: worktree.id } : {}),
      kind: input.kind,
      cols: input.cols,
      rows: input.rows,
      createdAt: this.options.now(),
      resumeConversationId: null,
      ...(input.name ? { name: input.name } : {}),
      updateSelection: options.updateSelection,
    });
  }

  /** Maintenance sessions run a fixed CLI command in the home directory and belong to no folder. */
  async createTool(input: CreateToolTerminalInput): Promise<TerminalSessionView> {
    this.validateDimensions(input.cols, input.rows);
    return this.launch({
      sessionId: this.options.idFactory(),
      projectId: null,
      tool: input.tool,
      cwd: this.options.toolSessionCwd(),
      kind: "powershell",
      cols: input.cols,
      rows: input.rows,
      createdAt: this.options.now(),
      resumeConversationId: null,
    });
  }

  async fork(input: ForkTerminalInput): Promise<TerminalSessionView> {
    this.validateDimensions(input.cols, input.rows);
    const source = this.views.get(input.sourceSessionId);
    if (!source || !source.projectId || source.tool) throw new Error("분기할 프로젝트 세션을 찾을 수 없습니다");
    const agent = this.requireAgent(source.kind);
    if (!agent.builtin || !["claude", "codex"].includes(agent.id)) throw new Error("이 CLI는 대화 분기를 지원하지 않습니다");
    if (["starting", "working", "awaiting-approval"].includes(source.status)) throw new Error("현재 응답이나 승인을 마친 뒤 분기해 주세요");
    if (!source.providerConversationId) throw new Error("대화 ID가 확인된 세션만 분기할 수 있습니다");
    const project = await this.options.getProject(source.projectId);
    if (!project) throw new Error("분기할 폴더를 찾을 수 없습니다");
    const worktree = source.worktreeId ? await this.requireWorktree(source.worktreeId, source.projectId) : null;
    return this.launch({ sessionId: randomUUID(), projectId: source.projectId, tool: null,
      cwd: worktree?.path ?? project.rootPath, ...(worktree ? { worktreeId: worktree.id } : {}),
      kind: source.kind, cols: input.cols, rows: input.rows, createdAt: this.options.now(),
      resumeConversationId: null, forkConversationId: source.providerConversationId, name: input.name });
  }

  async resume(input: ResumeTerminalInput, options: LaunchOptions = {}): Promise<TerminalSessionView> {
    this.validateDimensions(input.cols, input.rows);
    const saved = this.views.get(input.sessionId);
    if (!saved) throw new Error(`Unknown terminal session: ${input.sessionId}`);
    const agent = this.requireAgent(saved.kind);
    const isCodex = agent.builtin && agent.id === "codex" && agent.conversationId === "provider-assigned";
    if (agent.builtin && EXIT_FOOTER_PARSERS[agent.id] && !saved.providerConversationId) {
      await this.flushSessionLog(saved.id);
      await this.recoverExitConversation(saved);
    }
    // An unknown Codex id requires explicit selection in its native picker, never --last or a
    // fresh conversation. Background auto-resume cannot make that selection for the user.
    const codexResumePicker = isCodex && !saved.providerConversationId && options.allowConversationPicker !== false;
    // Antigravity writes nothing before the first prompt, and keeps every conversation in its own
    // `/resume` list, so one the app never linked starts afresh rather than refusing to start.
    const startsAfresh = findsConversationItself(agent) && !saved.providerConversationId;
    if (agent.conversationId !== "none" && !saved.providerConversationId && !codexResumePicker && !startsAfresh) {
      throw new Error(isCodex
        ? "Codex 대화 ID가 없습니다. 재개 버튼에서 이어갈 대화를 선택하세요."
        : `${saved.kind} session does not have a resumable conversation id`);
    }
    // Folder sessions re-read the project so a relinked folder resumes at its new root; a worktree
    // session re-reads its worktree the same way — and refuses if the worktree is gone, because
    // resuming it at the project root would put the agent in the wrong tree.
    // Maintenance sessions have no project, so their recorded cwd is authoritative.
    let cwd = saved.cwd;
    let baseRoot: string | null = null;
    if (saved.worktreeId !== undefined) {
      const worktree = await this.requireWorktree(saved.worktreeId, saved.projectId);
      baseRoot = worktree.path;
      cwd = worktree.path;
    } else if (saved.projectId !== null) {
      const project = await this.options.getProject(saved.projectId);
      if (!project) throw new Error(`Unknown project: ${saved.projectId}`);
      baseRoot = project.rootPath;
      cwd = project.rootPath;
    }
    // Claude saves nothing before the first prompt, so `--resume` of a session closed before one
    // exits with "No conversation found" — on every retry. There is nothing to lose: start it fresh,
    // under the session id unless an earlier conversation (one /clear left behind) already holds it.
    if (
      baseRoot !== null &&
      this.isPlainShell(saved) &&
      path.isAbsolute(saved.cwd) &&
      (await this.isExistingDirectory(saved.cwd))
    ) {
      const rebased = await this.rebaseOntoBaseRoot(baseRoot, saved.cwd);
      if (rebased) cwd = rebased;
    }
    let resumeConversationId = saved.providerConversationId;
    let newConversationId: string | undefined;
    const hasConversation = this.options.hasProviderConversation;
    if (agent.conversationId === "app-generated" && resumeConversationId && hasConversation &&
      !(await hasConversation(saved, agent, resumeConversationId))) {
      if (resumeConversationId !== saved.id && await hasConversation(saved, agent, saved.id)) newConversationId = randomUUID();
      resumeConversationId = null;
    }
    return this.launch({
      sessionId: saved.id,
      projectId: saved.projectId,
      tool: saved.tool,
      title: saved.title,
      name: saved.name,
      cwd,
      ...(saved.worktreeId !== undefined ? { worktreeId: saved.worktreeId } : {}),
      kind: saved.kind,
      cols: input.cols,
      rows: input.rows,
      createdAt: saved.createdAt,
      resumeConversationId,
      newConversationId,
      codexResumePicker,
      updateSelection: options.updateSelection,
      initialReplay: options.initialReplay,
      logPrefix: options.logPrefix,
    });
  }

  /**
   * What the renderer's attach goes through. A session that only exited because the app shut down
   * is resumed here, on first view — the lazy half of session persistence — and its replay stitches
   * the saved scrollback, a dated separator, and whatever the fresh PTY has said so far. Everything
   * else falls through to the side-effect-free attach() below.
   *
   * The size is the pane the replay is about to be read in. It reaches the resumed PTY so the
   * separator and everything after it are written at that width; without it the process would start
   * at a default no later resize can retroactively re-wrap.
   */
  async attachForRenderer(sessionId: string, size?: { cols: number; rows: number }): Promise<TerminalAttachResult> {
    const restoredReplay = await this.maybeAutoResume(sessionId, size);
    if (restoredReplay === null) return this.attach(sessionId);
    const view = this.views.get(sessionId);
    if (!view) throw new Error(`Unknown terminal session: ${sessionId}`);
    try {
      const live = await this.options.worker.attach(sessionId);
      return {
        session: {
          ...mergeWorkerAttachment(view, live.session),
          title: view.title,
          name: view.name,
          interruptedByShutdown: view.interruptedByShutdown,
          ...(view.worktreeId !== undefined ? { worktreeId: view.worktreeId } : {}),
        },
        replay: live.replay,
        sequence: live.sequence,
      };
    } catch {
      // Release follows durable output, so a PTY that exited before attach may have added a final
      // burst beyond the pre-resume snapshot. Read that latest log instead of losing the burst.
      const replay = await readSessionLog(this.options.logDir, sessionId, MAX_LOG_BYTES);
      return { session: { ...view }, replay: replay || restoredReplay, sequence: 0 };
    }
  }

  /**
   * Resolves to the replay prefix (saved scrollback + separator) when this attach resumed the
   * session, or null when there was nothing to resume. Concurrent attaches — several grid panes ask
   * at the same time — share one attempt per session instead of spawning two PTYs, and at most
   * MAX_CONCURRENT_AUTO_RESUMES of them run at once.
   */
  private maybeAutoResume(sessionId: string, size?: { cols: number; rows: number }): Promise<string | null> {
    const view = this.views.get(sessionId);
    if (!view?.interruptedByShutdown) return Promise.resolve(null);
    // 끝낸 세션은 처음 봐도 다시 띄우지 않는다. 수동 재개는 그대로 된다.
    if (view.followUp === "done") return Promise.resolve(null);
    // 원격 제어 서버는 이 폴더를 claude.ai·Claude 앱에 여는 것이라, 앱을 다시 켜 패인이 보이는 것만으로 켜지
    // 않는다. 꺼진 채로 두고 원격 버튼의 "다시 켜기"(수동 재개)로만 켠다.
    if (view.kind === REMOTE_CONTROL_AGENT_ID) return Promise.resolve(null);
    if (this.options.autoResumeEnabled?.() === false) return Promise.resolve(null);
    if (view.pid !== null || (view.status !== "exited" && view.status !== "error")) return Promise.resolve(null);
    const pending = this.pendingResumes.get(sessionId);
    if (pending) return pending;
    const attempt = (async () => {
      await this.acquireAutoResumeSlot();
      try {
        // Snapshot the old scrollback before the replacement PTY can emit output. The separator is
        // committed only after create() succeeds, so failed retries leave the durable log intact.
        const replay = await readSessionLog(this.options.logDir, sessionId, MAX_LOG_BYTES);
        const initialSize = size ?? lastReplaySize(replay) ?? DEFAULT_TERMINAL_SIZE;
        const separator = resumeSeparatorText(this.options.now());
        const restored = replay + separator;
        await this.resume(
          {
            sessionId,
            ...initialSize,
          },
          { updateSelection: false, initialReplay: restored, logPrefix: separator, allowConversationPicker: false },
        );
        await this.flushSessionLog(sessionId);
        return restored;
      } catch (error) {
        // The marking stays, so the next attach — or the manual resume button — can retry.
        this.reportAsyncError("Lazy auto-resume failed", error);
        return null;
      } finally {
        this.releaseAutoResumeSlot();
      }
    })();
    this.pendingResumes.set(sessionId, attempt);
    void attempt.finally(() => this.pendingResumes.delete(sessionId));
    return attempt;
  }

  /** Resolves once this auto-resume may spawn its PTY — immediately, or when a slot frees up. */
  private acquireAutoResumeSlot(): Promise<void> {
    if (this.activeAutoResumes < MAX_CONCURRENT_AUTO_RESUMES) {
      this.activeAutoResumes += 1;
      return Promise.resolve();
    }
    return new Promise((admit) => {
      this.autoResumeQueue.push(() => {
        this.activeAutoResumes += 1;
        admit();
      });
    });
  }

  private releaseAutoResumeSlot(): void {
    this.activeAutoResumes -= 1;
    this.autoResumeQueue.shift()?.();
  }

  async attach(sessionId: string): Promise<TerminalAttachResult> {
    const view = this.views.get(sessionId);
    if (!view) throw new Error(`Unknown terminal session: ${sessionId}`);
    if (view.pid !== null && view.status !== "exited" && view.status !== "error") {
      try {
        const attachment = await this.options.worker.attach(sessionId);
        // The worker knows nothing about titles or worktrees, so keep what main is tracking.
        return {
          session: {
            ...mergeWorkerAttachment(view, attachment.session),
            title: view.title,
            name: view.name,
            interruptedByShutdown: view.interruptedByShutdown,
            ...(view.worktreeId !== undefined ? { worktreeId: view.worktreeId } : {}),
          },
          replay: attachment.replay,
          sequence: attachment.sequence,
        };
      } catch {
        // The worker may have exited between list and attach; the persisted log is still usable.
      }
    }
    // Read the log before copying the view: a mark can change while the read waits (putting a ✓
    // pane back clears its ✓), and a copy taken earlier would hand the old mark back to the pane.
    const replay = await readSessionLog(this.options.logDir, sessionId, MAX_LOG_BYTES);
    return { session: { ...view, status: "exited", pid: null }, replay, sequence: 0 };
  }

  write(sessionId: string, data: string): Promise<void> {
    return this.options.worker.write(sessionId, data);
  }

  resize(sessionId: string, cols: number, rows: number): Promise<void> {
    this.validateDimensions(cols, rows);
    const view = this.views.get(sessionId);
    if (!view) throw new Error(`Unknown terminal session: ${sessionId}`);
    if (view.pid === null || view.status === "exited" || view.status === "error") return Promise.resolve();
    return this.options.worker.resize(sessionId, cols, rows);
  }

  stop(sessionId: string): Promise<void> {
    if (!this.views.has(sessionId)) throw new Error(`Unknown terminal session: ${sessionId}`);
    return this.options.worker.stop(sessionId);
  }

  async remove(sessionId: string): Promise<void> {
    const view = this.views.get(sessionId);
    if (!view) return;
    this.removedSessionIds.add(sessionId);
    this.pendingProviderStarts.delete(sessionId);
    this.pendingCodexStatuses.delete(sessionId);
    this.dropPendingLog(sessionId);
    // Drain lifecycle writes that began before removal claimed the session. Events from stop() and
    // later are rejected by removedSessionIds, so durable deletion remains the final state write.
    await this.eventChain;
    if (view.pid !== null && view.status !== "exited") await this.options.worker.stop(sessionId).catch(() => undefined);
    await this.logWrites.get(sessionId)?.catch(() => undefined);
    await deleteSessionLog(this.options.logDir, sessionId);
    if (this.options.statusDir) {
      await deleteProviderStatusFile(this.options.statusDir, sessionId);
    }
    await this.options.worker.release(sessionId, this.generations.get(sessionId), true);
    await updateAppState(
      (state) => {
        const sessions = { ...state.sessions };
        delete sessions[sessionId];
        return {
          ...state,
          sessions,
          selectedSessionId: state.selectedSessionId === sessionId ? null : state.selectedSessionId,
          visibleSessionIds: state.visibleSessionIds?.filter((id) => id !== sessionId),
          // A removed session leaves a hole rather than pulling the rest up: every other pane keeps
          // the slot the user put it in. Parsing drops the hole when it is the last slot.
          ...clearSessionFromViews(state, sessionId),
        };
      },
      { statePath: this.options.statePath },
    );
    // 표시를 못 지워도 세션 삭제는 끝낸다 — 남은 id는 다음 load가 걸러낸다.
    try {
      await this.options.marks?.set(sessionId, null);
    } catch (error) {
      this.reportAsyncError("Session mark cleanup failed", error);
    }
    this.views.delete(sessionId);
    this.launchedAt.delete(sessionId);
    this.transcriptPaths.delete(sessionId);
    this.pendingWorkerEvents.delete(sessionId);
    this.generations.delete(sessionId);
    this.pendingReleases.delete(sessionId);
    // Everyone watching the list — the renderer, remote clients — drops it. The renderer that asked
    // for the removal hears this too; whoever did not ask has no other way to find out.
    this.publish({ type: "removed", sessionId });
  }

  /**
   * Tears down every session of a folder before the folder itself is unregistered. Each session is
   * removed best-effort so one failure cannot strand the rest; the caller only deletes the project
   * from the registry once this resolves, so a partial failure leaves the folder reachable to retry.
   */
  async removeProjectSessions(projectId: string): Promise<void> {
    await this.removeSessions(this.list().filter((session) => session.projectId === projectId));
  }

  /** Same teardown for a worktree — it must run before git deletes the directory, because a live
   *  process whose cwd is inside it keeps the directory undeletable on Windows. */
  async removeWorktreeSessions(worktreeId: string): Promise<void> {
    await this.removeSessions(this.list().filter((session) => session.worktreeId === worktreeId));
  }

  async stopWorktreeSessions(worktreeId: string): Promise<void> {
    const sessions = this.list().filter((session) => session.worktreeId === worktreeId);
    const failures: unknown[] = [];
    for (const session of sessions) {
      if (session.pid === null || session.status === "exited" || session.status === "error") continue;
      try {
        await this.options.worker.stop(session.id);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new Error(`Failed to stop ${failures.length} of ${sessions.length} sessions`, { cause: failures[0] });
    }
  }

  private async removeSessions(sessions: TerminalSessionView[]): Promise<void> {
    const failures: unknown[] = [];
    for (const session of sessions) {
      try {
        await this.remove(session.id);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new Error(`Failed to remove ${failures.length} of ${sessions.length} sessions`, { cause: failures[0] });
    }
  }

  async select(projectId: string | null, sessionId: string | null) {
    const state = await updateAppState(
      (current) => ({ ...current, selectedProjectId: projectId, selectedSessionId: sessionId }),
      { statePath: this.options.statePath },
    );
    return { state, source: "primary" as const, writable: true };
  }

  /** Which sessions fill the grid panes on the current page; an empty array collapses the grid. */
  async setVisibleSessions(sessionIds: readonly string[]) {
    const unique = [...new Set(sessionIds)];
    if (unique.length > MAX_VISIBLE_SESSIONS) {
      throw new Error(`The grid shows at most ${MAX_VISIBLE_SESSIONS} sessions`);
    }
    for (const sessionId of unique) {
      if (!this.views.has(sessionId)) throw new Error(`Unknown terminal session: ${sessionId}`);
    }
    const state = await updateAppState(
      (current) => ({ ...current, visibleSessionIds: unique.length > 0 ? unique : undefined }),
      { statePath: this.options.statePath },
    );
    return { state, source: "primary" as const, writable: true };
  }

  /**
   * The saved arrangements — each folder's grid, the workspace, and the hidden shelf. Unlike the
   * visible list, these outlive the sessions in them: a slot holding a session that has since gone
   * is cleared rather than rejected, so a stale renderer save cannot fail the whole write.
   */
  async setSlotViews(input: SlotViewsInput) {
    const known = (slots: readonly (string | null)[]) =>
      slots.map((id) => (id !== null && this.views.has(id) ? id : null));
    const folderViews = Object.fromEntries(
      Object.entries(input.folderViews).map(([projectId, view]) => [
        projectId,
        { layoutId: view.layoutId, slots: known(view.slots) },
      ]),
    );
    const shelf = (view: SlotViewState) => ({ layoutId: view.layoutId, slots: known(view.slots) });
    const workspace = shelf(input.workspace);
    // 잠금 아래에서 읽은 지난 저장본. 비교는 저장 직전 값으로 해야 겹친 저장에도 어긋나지 않는다.
    let previous: Pick<AppStateV1, "folderViews" | "hiddenPanes"> = {};
    const state = await updateAppState(
      (current) => {
        previous = { folderViews: current.folderViews, hiddenPanes: current.hiddenPanes };
        return {
          ...current,
          folderViews: Object.keys(folderViews).length > 0 ? folderViews : undefined,
          workspace,
          hiddenPanes: shelf(input.hiddenPanes),
        };
      },
      { statePath: this.options.statePath },
    );
    this.updateHidden(this.knownSessionIds(input.hiddenPanes.slots));
    const done = new Set<string>();
    for (const [id, view] of this.views) if (view.followUp === "done") done.add(id);
    if (done.size > 0) {
      for (const id of doneSessionsPutBack(previous, { folderViews, workspace }, done)) {
        try {
          await this.setFollowUp(id, null);
        } catch (error) {
          this.reportAsyncError("Follow-up clear failed", error);
        }
      }
    }
    return { state, source: "primary" as const, writable: true };
  }

  hiddenSessionIds(): ReadonlySet<string> {
    return this.hiddenIds;
  }

  /** Fires when the set of hidden sessions changes — not on every layout or page save. */
  onShelvesChanged(listener: () => void): () => void {
    this.shelfListeners.add(listener);
    return () => this.shelfListeners.delete(listener);
  }

  private knownSessionIds(slots: readonly (string | null)[]): Set<string> {
    return new Set(slots.filter((id): id is string => id !== null && this.views.has(id)));
  }

  private updateHidden(next: Set<string>): void {
    if (next.size === this.hiddenIds.size && [...next].every((id) => this.hiddenIds.has(id))) return;
    this.hiddenIds = next;
    for (const listener of this.shelfListeners) listener();
  }

  onEvent(listener: (event: TerminalEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  /** Structured provider hook event. The two-argument form remains for older callers/tests. */
  applyProviderStatus(event: ProviderStatusEvent): void;
  applyProviderStatus(sessionId: string, status: TerminalStatus): void;
  applyProviderStatus(eventOrSessionId: ProviderStatusEvent | string, legacyStatus?: TerminalStatus): void {
    const event: ProviderStatusEvent = typeof eventOrSessionId === "string"
      ? { sessionId: eventOrSessionId, status: legacyStatus!, event: "legacy", at: this.options.now() }
      : eventOrSessionId;
    if (this.removedSessionIds.has(event.sessionId)) return;
    if (event.generation && event.generation !== this.generations.get(event.sessionId)) return;
    const view = this.views.get(event.sessionId);
    if ((!view || this.launchingSessionIds.has(event.sessionId)) && typeof eventOrSessionId !== "string" && event.event === "SessionStart" && event.providerConversationId) {
      this.pendingProviderStarts.set(event.sessionId, event);
      return;
    }
    if ((!view || this.launchingSessionIds.has(event.sessionId)) && event.provider === "codex" &&
        event.generation && event.providerConversationId &&
        ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "Interrupt"].includes(event.event)) {
      this.pendingCodexStatuses.set(event.sessionId, event);
      return;
    }
    const agent = view ? this.options.getAgent(view.kind) : null;
    if (view && agent && event.generation) {
      this.enqueueEvent(() => this.applyWorkspaceStatus(event));
    }
    const ownsCodexSession = agent?.conversationId === "provider-assigned" && event.event === "SessionStart";
    const codexStatusEvent = agent?.conversationId === "provider-assigned" && event.provider === "codex" &&
      Boolean(event.generation && event.providerConversationId) && ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "Interrupt"].includes(event.event);
    // Claude moves to a new conversation on /clear (or an in-app /resume) without a new process, and
    // its SessionStart names it. Only this launch's own hook may move the id a later resume uses.
    const movesClaudeConversation = agent?.conversationId === "app-generated" && agent.statusAdapter === "claude-hook" &&
      event.event === "SessionStart" && Boolean(event.generation && event.providerConversationId);
    if (
      !view || !agent || (!ownsCodexSession && !codexStatusEvent && agent.statusAdapter !== "claude-hook") ||
      event.status === "exited" || event.status === "error"
    ) return;
    this.enqueueEvent(async () => {
      const current = this.views.get(event.sessionId);
      if (!current) return;
      if (event.generation && event.generation !== this.generations.get(event.sessionId)) return;
      const live = current.pid !== null && current.status !== "exited" && current.status !== "error";
      // Later events only belong to the conversation established by the trusted SessionStart.
      if (codexStatusEvent && current.providerConversationId !== event.providerConversationId) return;
      // A hook from this launch still proves ownership after its PTY exits. Retain the exact id
      // without reviving the process; unversioned events cannot claim an inactive session.
      if (!live && (!ownsCodexSession || !event.generation)) return;
      let metadataChanged = false;
      if (ownsCodexSession && event.providerConversationId) {
        if (current.providerConversationId && current.providerConversationId !== event.providerConversationId) {
          this.reportAsyncError("Codex SessionStart id did not match the resumed conversation", new Error(event.providerConversationId));
          return;
        }
        if (!current.providerConversationId) {
          current.providerConversationId = event.providerConversationId;
          metadataChanged = true;
        }
        if (event.transcriptPath && this.transcriptPaths.get(current.id) !== event.transcriptPath) {
          this.transcriptPaths.set(current.id, event.transcriptPath);
          this.transcriptStartedAt.set(current.id, event.at);
          metadataChanged = true;
        }
      }
      if (movesClaudeConversation && live && event.providerConversationId !== current.providerConversationId) {
        current.providerConversationId = event.providerConversationId!;
        // Titles and edits must come from the new transcript, not the one /clear left behind.
        if (event.transcriptPath) this.transcriptPaths.set(current.id, event.transcriptPath);
        else this.transcriptPaths.delete(current.id);
        metadataChanged = true;
      }
      if (live && event.provider === "codex" && event.generation && (ownsCodexSession || codexStatusEvent)) this.options.onCodexStatus?.(current.id, event);
      const statusChanged = live && current.status !== event.status;
      if (!metadataChanged && !statusChanged) return;
      if (statusChanged) current.status = event.status;
      current.updatedAt = this.options.now();
      await this.persistView(current);
      if (metadataChanged) this.publish({ type: "created", sessionId: current.id, session: { ...current } });
      if (statusChanged) this.publish({ type: "status", sessionId: current.id, status: event.status });
    });
  }

  async flush(includeBackgroundTasks = true): Promise<void> {
    await this.eventChain;
    await this.flushPendingLogs();
    if (includeBackgroundTasks) await Promise.all([...this.backgroundTasks]);
    await this.eventChain;
    await this.flushPendingLogs();
  }

  hasActiveSessions(): boolean {
    return this.list().some((session) => session.pid !== null && session.status !== "exited" && session.status !== "error");
  }

  async shutdown(): Promise<void> {
    this.stopTitlePolling();
    const active = this.list().filter(
      (session) => session.pid !== null && session.status !== "exited" && session.status !== "error",
    );
    // Marked and persisted before the PTYs die, so even a stop that hangs cannot lose the marking.
    // The exit events that follow re-persist the same view objects and keep the flag intact.
    for (const session of active) {
      const view = this.views.get(session.id);
      if (!view) continue;
      view.interruptedByShutdown = true;
      await this.persistView(view);
    }
    await Promise.all(active.map((session) => this.options.worker.stop(session.id).catch(() => undefined)));
    await this.flush(false);
  }

  private async launch(input: {
    launchProfile?: import("../../shared/launch-profile").LaunchProfile | null;
    forkConversationId?: string;
    sessionId: string;
    projectId: string | null;
    tool: ToolCommand | null;
    cwd: string;
    worktreeId?: string;
    kind: TerminalSessionView["kind"];
    cols: number;
    rows: number;
    createdAt: string;
    resumeConversationId: string | null;
    newConversationId?: string;
    codexResumePicker?: boolean;
    title?: string | null;
    name?: string | null;
    updateSelection?: boolean;
    initialReplay?: string;
    logPrefix?: string;
  }): Promise<TerminalSessionView> {
    const agent = this.requireAgent(input.kind);
    const executables = await this.options.getExecutables();
    // Like the brief below, an addition that fails never blocks the launch.
    const extraArgs = input.tool
      ? []
      : ((await this.options.extraLaunchArgs?.(agent, input.sessionId).catch((error) => {
          console.error("Failed to prepare a session's extra launch arguments", error);
          return [];
        })) ?? []);
    const command = input.tool
      ? buildToolLaunch(input.tool, executables)
      : buildAgentLaunch(agent, agentExecutable(executables, agent), {
          cwd: input.cwd,
          sessionId: input.sessionId,
          claudeSettingsPath: this.options.claudeSettingsPath,
          codexProfileName: this.options.codexProfileName ?? "multi-cli-work",
          resumeConversationId: input.resumeConversationId,
          forkConversationId: input.forkConversationId,
          launchProfile: input.launchProfile,
          newConversationId: input.newConversationId,
          codexResumePicker: input.codexResumePicker,
          extraArgs,
        });
    // A brief failure must never block the launch itself — the session just starts without context.
    const briefPath =
      input.projectId !== null && this.options.getWorkProjectBrief
        ? await this.options
            .getWorkProjectBrief(input.projectId, { sessionId: input.sessionId, agentId: input.kind })
            .catch(() => null)
        : null;
    // Replacing an exited record discards its replay: first make its pending output durable.
    while (this.pendingLogChunks.has(input.sessionId) || this.logWrites.has(input.sessionId)) {
      await this.flushSessionLog(input.sessionId);
    }
    const generation = randomUUID();
    this.launchedAt.set(input.sessionId, Date.now());
    this.shellProviders.delete(input.sessionId);
    this.workspaceEventTimes.delete(input.sessionId);
    this.transcriptPaths.delete(input.sessionId);
    this.transcriptStartedAt.delete(input.sessionId);
    const previousGeneration = this.generations.get(input.sessionId);
    this.generations.set(input.sessionId, generation);
    this.launchingSessionIds.add(input.sessionId);
    let session: TerminalSession;
    try {
      session = await this.options.worker.create({
        sessionId: input.sessionId,
        generation,
        projectId: input.projectId,
        tool: input.tool,
        kind: input.kind,
        statusAdapter: agent.statusAdapter,
        cwd: input.cwd,
        executable: command.executable,
        args: input.kind === "powershell" && !input.tool && this.options.shellIntegrationPath &&
          !command.args.some((arg) => /^-(?:command|c|file|f|encodedcommand|enc)$/i.test(arg))
          ? [...command.args, "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", `. '${this.options.shellIntegrationPath.replaceAll("'", "''")}'`]
          : command.args,
        env: {
          ...this.options.env,
          MULTI_CLI_WORK_SESSION_ID: input.sessionId,
          MULTI_CLI_WORK_GENERATION: generation,
          MULTI_CLI_WORK_ACTIVITY_DIR: this.options.env.MULTI_CLI_WORK_ACTIVITY_DIR ?? "",
          MULTI_CLI_WORK_CLAUDE_SETTINGS: this.options.claudeSettingsPath,
          MULTI_CLI_WORK_CODEX_PROFILE: this.options.codexProfileName ?? "multi-cli-work",
          ...(briefPath ? { MULTI_CLI_WORK_PROJECT_BRIEF: briefPath } : {}),
          // Antigravity asks the terminal whether it takes status reports and gets no answer from a
          // PTY, so it is told outright. Only the session's agent reads it.
          ...(agent.statusAdapter === "osc7501" && !input.tool ? { AGY_CLI_OSC7501: "on" } : {}),
          ...(input.tool ? {} : this.options.extraLaunchEnv?.(agent)),
        },
        cols: input.cols,
        rows: input.rows,
        createdAt: input.createdAt,
        providerConversationId: command.providerConversationId,
        initialReplay: input.initialReplay,
      });
    } catch (error) {
      if (previousGeneration) this.generations.set(input.sessionId, previousGeneration);
      else this.generations.delete(input.sessionId);
      this.launchingSessionIds.delete(input.sessionId);
      this.launchingLogChunks.delete(input.sessionId);
      this.pendingProviderStarts.delete(input.sessionId);
      this.pendingCodexStatuses.delete(input.sessionId);
      this.pendingWorkerEvents.delete(input.sessionId);
      throw error;
    }
    const view: TerminalSessionView = {
      ...session,
      title: input.title ?? null,
      name: input.name ?? null,
      // A session that just launched — fresh or resumed — is by definition not interrupted anymore.
      interruptedByShutdown: false,
      ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {}),
    };
    // 재개·자동 재개는 같은 id를 쓰므로 표시를 옮긴다. 분기·새 세션은 새 id라 표시가 없다.
    const previousFollowUp = this.views.get(view.id)?.followUp;
    if (previousFollowUp) view.followUp = previousFollowUp;
    this.views.set(view.id, view);
    this.pendingReleases.delete(view.id);
    this.launchingSessionIds.delete(view.id);
    // Worker output can arrive before create() resolves. Commit only a successful launch and put
    // its separator before both size records and output, through the same serialized log queue.
    if (input.logPrefix) this.queueSessionLog(view.id, input.logPrefix);
    const launchOutput = this.launchingLogChunks.get(view.id);
    this.launchingLogChunks.delete(view.id);
    if (launchOutput?.length) this.queueSessionLog(view.id, launchOutput.join(""));
    const pendingWorkerEvent = this.pendingWorkerEvents.get(view.id);
    if (pendingWorkerEvent) {
      this.pendingWorkerEvents.delete(view.id);
      await this.handleWorkerEvent(pendingWorkerEvent);
    }
    // Launching selects the session — unless the launch is a background one (lazy auto-resume, a
    // control-CLI spawn) that must not steal what the user is looking at.
    await this.persistView(view, (state) =>
      input.updateSelection === false
        ? state
        : { ...state, selectedProjectId: view.projectId, selectedSessionId: view.id },
    );
    this.publish({ type: "created", sessionId: view.id, session: { ...view } });
    const pendingProviderStart = this.pendingProviderStarts.get(view.id);
    if (pendingProviderStart) {
      this.pendingProviderStarts.delete(view.id);
      this.applyProviderStatus(pendingProviderStart);
    }
    const pendingCodexStatus = this.pendingCodexStatuses.get(view.id);
    if (pendingCodexStatus) {
      this.pendingCodexStatuses.delete(view.id);
      this.applyProviderStatus(pendingCodexStatus);
    }
    this.startTitlePolling();
    return { ...view };
  }

  /**
   * An agent the user removed from `agents.json` leaves its sessions behind. They stay listed and
   * their scrollback stays readable — only starting one again is refused, and it says why.
   */
  private requireAgent(agentId: AgentId): AgentDefinition {
    const agent = this.options.getAgent(agentId);
    if (!agent) throw new Error(`에이전트 "${agentId}"가 목록에 없습니다. agents.json에 다시 추가하면 실행할 수 있습니다.`);
    return agent;
  }

  private async requireWorktree(worktreeId: string, projectId: string | null): Promise<SharedWorktree> {
    const worktree = (await this.options.getWorktree?.(worktreeId)) ?? null;
    if (!worktree) throw new Error(`Unknown worktree: ${worktreeId}. It may have been removed.`);
    if (projectId !== null && worktree.projectId !== projectId) {
      throw new Error(`Worktree ${worktreeId} does not belong to project ${projectId}`);
    }
    return worktree;
  }

  /**
   * Provider titles live in transcript files the CLI is still appending to, and for a fresh session
   * the file does not exist yet. Polling the running sessions sidesteps both the missing-file race
   * and fs.watch's habit of dropping creation events on Windows.
   */
  /** Drives both title and agent-edit polling — one timer for both, per the plan's "같은 타이머로 구동". */
  private startTitlePolling(): void {
    if (this.titleTimer || (!this.options.readTitle && !this.options.readAgentEdits && !this.options.readWorkspace &&
      !this.options.findConversation)) return;
    const timer = setInterval(() => {
      void this.refreshTitles();
      void this.refreshAgentEdits();
      void this.refreshWorkspaces();
      void this.refreshConversations();
    }, this.options.titlePollMs ?? DEFAULT_TITLE_POLL_MS);
    timer.unref?.();
    this.titleTimer = timer;
  }

  private stopTitlePolling(): void {
    if (!this.titleTimer) return;
    clearInterval(this.titleTimer);
    this.titleTimer = null;
  }

  /** Stops the shared timer only once neither poll has anything left to do. */
  private stopPollingIfIdle(): void {
    if (!this.hasActiveSessions()) this.stopTitlePolling();
  }

  private async applyWorkspaceStatus(event: ProviderStatusEvent): Promise<void> {
    const view = this.views.get(event.sessionId);
    if (!view || view.pid === null || view.status === "exited" || view.status === "error" ||
      !event.generation || event.generation !== this.generations.get(view.id)) return;
    const at = Date.parse(event.at);
    if (!Number.isFinite(at) || at < (this.workspaceEventTimes.get(view.id) ?? 0)) return;
    if (view.kind === "powershell" || view.kind === "bash") {
      if (event.provider === "shell" && event.event === "ShellReady") {
        this.shellProviders.delete(view.id);
      } else {
        if ((event.provider !== "codex" && event.provider !== "claude") || !event.providerConversationId) return;
        const owner = this.shellProviders.get(view.id);
        if (owner && (owner.provider !== event.provider || owner.conversationId !== event.providerConversationId)) return;
        this.shellProviders.set(view.id, {
          provider: event.provider, conversationId: event.providerConversationId,
          transcriptPath: event.transcriptPath ?? owner?.transcriptPath,
          startedAt: owner?.startedAt ?? event.at,
        });
      }
    } else if (event.providerConversationId && view.providerConversationId && event.providerConversationId !== view.providerConversationId) {
      return;
    }
    this.workspaceEventTimes.set(view.id, at);
    if (event.transcriptPath && event.providerConversationId === view.providerConversationId) {
      this.transcriptPaths.set(view.id, event.transcriptPath);
      if (!this.transcriptStartedAt.has(view.id)) this.transcriptStartedAt.set(view.id, event.at);
    }
    if (event.cwd) await this.updateWorkspace(view.id, event.cwd, event.generation);
  }

  private async updateWorkspace(sessionId: string, cwd: string, generation: string): Promise<void> {
    const view = this.views.get(sessionId);
    if (!view?.projectId || !this.options.resolveWorkspace || (!path.isAbsolute(cwd) && !path.win32.isAbsolute(cwd)) || cwd === view.cwd) return;
    const resolved = await this.options.resolveWorkspace(view.projectId, cwd);
    if (!resolved || this.views.get(sessionId) !== view || this.generations.get(sessionId) !== generation ||
      this.removedSessionIds.has(sessionId) || view.pid === null || view.status === "exited" || view.status === "error") return;
    view.cwd = resolved.cwd;
    if (resolved.worktreeId) view.worktreeId = resolved.worktreeId;
    else delete view.worktreeId;
    view.updatedAt = this.options.now();
    await this.persistView(view);
    this.publish({ type: "workspace", sessionId, session: { ...view } });
  }

  async refreshWorkspaces(): Promise<void> {
    if (this.workspacePoll) return this.workspacePoll;
    const read = this.options.readWorkspace;
    if (!read) return;
    this.workspacePoll = (async () => {
      for (const session of this.list()) {
        if (session.pid === null || session.status === "exited" || session.status === "error") continue;
        const owner = this.shellProviders.get(session.id);
        const transcript = owner?.provider === "codex" ? owner.transcriptPath
          : this.options.getAgent(session.kind)?.titleSource === "codex-transcript" ? this.transcriptPaths.get(session.id) : undefined;
        const generation = this.generations.get(session.id);
        if (!transcript || !generation) continue;
        try {
          const cwd = await read(transcript, owner?.startedAt ?? this.transcriptStartedAt.get(session.id));
          if (cwd) {
            this.enqueueEvent(async () => {
              if (owner && this.shellProviders.get(session.id) !== owner) return;
              await this.updateWorkspace(session.id, cwd, generation);
            });
          }
        } catch (error) { this.reportAsyncError("Session workspace read failed", error); }
      }
    })().finally(() => { this.workspacePoll = null; });
    return this.workspacePoll;
  }

  /**
   * Links each live session of an agent the coordinator does not hear from through Claude's or
   * Codex's hooks to the conversation it is having. A linked session is asked too, so a conversation
   * switched inside the CLI (`/resume`) follows; `findConversation` answers null when it has nothing
   * newer than what the session holds.
   */
  async refreshConversations(): Promise<void> {
    if (this.conversationPoll) return this.conversationPoll;
    const find = this.options.findConversation;
    if (!find) return;
    this.conversationPoll = (async () => {
      for (const session of this.list()) {
        if (session.pid === null || session.status === "exited" || session.status === "error") continue;
        const agent = this.options.getAgent(session.kind);
        const since = this.launchedAt.get(session.id);
        const generation = this.generations.get(session.id);
        if (!agent || !findsConversationItself(agent) || since === undefined) continue;
        const claimed = new Set(this.list().flatMap((other) =>
          other.id !== session.id && other.kind === session.kind && other.providerConversationId ? [other.providerConversationId] : []));
        let id: string | null;
        try {
          id = await find(session, agent, since, claimed);
        } catch (error) {
          this.reportAsyncError("Session conversation lookup failed", error);
          continue;
        }
        if (!id || id === session.providerConversationId) continue;
        this.enqueueEvent(async () => {
          const view = this.views.get(session.id);
          if (!view || view.providerConversationId === id || this.generations.get(view.id) !== generation ||
            this.removedSessionIds.has(view.id)) return;
          view.providerConversationId = id;
          view.updatedAt = this.options.now();
          await this.persistView(view);
          this.publish({ type: "created", sessionId: view.id, session: { ...view } });
        });
      }
    })().finally(() => { this.conversationPoll = null; });
    return this.conversationPoll;
  }

  /** Only an agent that writes a transcript we can parse has a title to poll for. */
  private titleCandidates(): Array<{ session: TerminalSessionView; agent: AgentDefinition }> {
    return this.list().flatMap((session) => {
      const agent = this.options.getAgent(session.kind);
      if (!agent || !isTranscriptTitleSource(agent.titleSource)) return [];
      if (agent.titleSource === "codex-transcript" && session.title !== null) return [];
      if (session.pid === null || session.status === "exited" || session.status === "error") return [];
      return [{ session, agent }];
    });
  }

  /**
   * Every live session whose provider writes a parseable transcript. Unlike `titleCandidates`, a
   * resolved title never drops a session from this list — edit collection has to keep running for
   * the whole session, not just until the title is known.
   */
  private editCandidates(): Array<{ session: TerminalSessionView; agent: AgentDefinition }> {
    return this.list().flatMap((session) => {
      const agent = this.options.getAgent(session.kind);
      if (!agent || (!isTranscriptTitleSource(agent.titleSource) && agent.id !== "agy")) return [];
      if (session.pid === null || session.status === "exited" || session.status === "error") return [];
      return [{ session, agent }];
    });
  }

  async refreshTitles(): Promise<void> {
    const readTitle = this.options.readTitle;
    if (readTitle) {
      for (const { session: candidate, agent } of this.titleCandidates()) {
        let title: string | null;
        try {
          title = await readTitle(candidate, agent, this.transcriptPaths.get(candidate.id));
        } catch (error) {
          this.reportAsyncError("Session title read failed", error);
          continue;
        }
        // A read that comes back empty is treated as "nothing new yet", never as "forget the title".
        if (title === null) continue;
        const view = this.views.get(candidate.id);
        if (!view || view.title === title) continue;
        view.title = title;
        view.updatedAt = this.options.now();
        await this.persistView(view);
        this.publish({ type: "title", sessionId: view.id, title });
      }
    }
    this.stopPollingIfIdle();
  }

  async refreshAgentEdits(): Promise<void> {
    const readAgentEdits = this.options.readAgentEdits;
    if (readAgentEdits) {
      for (const { session: candidate, agent } of this.editCandidates()) {
        let changed: boolean;
        try {
          changed = await readAgentEdits(candidate, agent, this.transcriptPaths.get(candidate.id));
        } catch (error) {
          this.reportAsyncError("Agent edit read failed", error);
          continue;
        }
        if (!changed) continue;
        this.publish({ type: "agent-edits", sessionId: candidate.id });
      }
    }
    this.stopPollingIfIdle();
  }

  /** Where the session's CLI said it keeps the current conversation, if its hook has reported it since launch. */
  transcriptPath(sessionId: string): string | undefined {
    return this.transcriptPaths.get(sessionId);
  }

  /** The session's stored scrollback as plain text, for export: escapes stripped, lines kept. */
  async logText(sessionId: string): Promise<string> {
    if (!this.views.has(sessionId)) throw new Error(`Unknown terminal session: ${sessionId}`);
    return stripTerminalControls(await readSessionLog(this.options.logDir, sessionId, MAX_LOG_BYTES));
  }

  async rename(sessionId: string, name: string | null): Promise<TerminalSessionView> {
    const view = this.views.get(sessionId);
    if (!view) throw new Error(`Unknown terminal session: ${sessionId}`);
    const trimmed = name === null ? null : name.trim();
    view.name = trimmed && trimmed.length > 0 ? trimmed : null;
    view.updatedAt = this.options.now();
    await this.persistView(view);
    // Every list on screen labels the session by this name — the main window and remote screens alike.
    if (!this.removedSessionIds.has(sessionId)) this.publish({ type: "renamed", sessionId, session: { ...view } });
    return { ...view };
  }

  /**
   * 세션의 "계속"·"끝" 표시를 바꾼다. 저장소 쓰기가 끝난 뒤에야 view에 반영하고, 표시는
   * state.json이 아니라 별도 저장소에 있어 updatedAt도 건드리지 않는다.
   */
  async setFollowUp(sessionId: string, followUp: SessionFollowUp | null): Promise<TerminalSessionView> {
    // 삭제가 시작된 세션도 모르는 세션으로 친다 — 삭제가 지운 표시를 되살리면 안 된다.
    if (!this.views.has(sessionId) || this.removedSessionIds.has(sessionId)) {
      throw new Error(`Unknown terminal session: ${sessionId}`);
    }
    await this.options.marks?.set(sessionId, followUp);
    // 쓰기를 기다리는 사이 세션이 지워졌을 수 있다. 지금 view를 다시 찾는다.
    const view = this.views.get(sessionId);
    if (!view) throw new Error(`Unknown terminal session: ${sessionId}`);
    if (followUp) view.followUp = followUp;
    else delete view.followUp;
    if (!this.removedSessionIds.has(sessionId)) this.publish({ type: "follow-up", sessionId, session: { ...view } });
    return { ...view };
  }

  private async persistView(view: TerminalSessionView, transform: (state: AppStateV1) => AppStateV1 = (state) => state) {
    await updateAppState(
      (state) => {
        if (this.removedSessionIds.has(view.id) || this.views.get(view.id) !== view) return state;
        const next = transform(state);
        return { ...next, sessions: { ...next.sessions, [view.id]: persistedSession(view) } };
      },
      { statePath: this.options.statePath },
    );
  }

  private async recoverExitConversation(view: TerminalSessionView): Promise<void> {
    const agent = this.options.getAgent(view.kind);
    const parse = agent?.builtin ? EXIT_FOOTER_PARSERS[agent.id] : undefined;
    if (!parse || view.providerConversationId || view.status !== "exited") return;
    const generation = this.generations.get(view.id);
    const log = await readSessionLog(this.options.logDir, view.id, MAX_LOG_BYTES);
    const id = parse(log);
    if (!id || this.views.get(view.id) !== view || this.generations.get(view.id) !== generation || view.providerConversationId) return;
    view.providerConversationId = id;
    await this.persistView(view);
    this.publish({ type: "created", sessionId: view.id, session: { ...view } });
  }

  private async handleWorkerEvent(event: Exclude<TerminalWorkerEvent, { type: "data" | "size" }>): Promise<void> {
    if (this.removedSessionIds.has(event.sessionId)) return;
    if (event.generation && event.generation !== this.generations.get(event.sessionId)) return;
    const view = this.views.get(event.sessionId);
    if (!view || this.launchingSessionIds.has(event.sessionId)) {
      // A title is repeated with every later report, so one that arrives mid-launch is not kept.
      if (this.launchingSessionIds.has(event.sessionId) && event.type !== "title" && event.type !== "cwd") {
        const pending = this.pendingWorkerEvents.get(event.sessionId);
        if (event.type === "exit" || pending?.type !== "exit") this.pendingWorkerEvents.set(event.sessionId, event);
      }
      return;
    }
    if (event.type === "cwd") {
      if (!this.isPlainShell(view)) return;
      if (!path.isAbsolute(event.cwd)) return;
      if (!(await this.isExistingDirectory(event.cwd))) return;
      if (await this.sameRealPath(event.cwd, view.cwd)) return;
      let nextCwd = event.cwd;
      const baseRoot = await this.baseRootFor(view);
      if (baseRoot) {
        const rebased = await this.rebaseOntoBaseRoot(baseRoot, event.cwd);
        if (rebased) nextCwd = rebased;
      }
      if (await this.sameRealPath(nextCwd, view.cwd)) return;
      view.cwd = nextCwd;
      view.updatedAt = this.options.now();
      await this.persistView(view);
      this.publish({ type: "workspace", sessionId: view.id, session: { ...view } });
      return;
    }
    if (view && event.type === "title") {
      if (view.title === event.title) return;
      view.title = event.title;
      view.updatedAt = this.options.now();
      await this.persistView(view);
      this.publish({ type: "title", sessionId: view.id, title: event.title });
      return;
    }
    if (view && event.type === "status") {
      if (view.status === event.status) return;
      view.status = event.status;
      view.updatedAt = this.options.now();
      await this.persistView(view);
    } else if (view && event.type === "exit") {
      const generation = this.generations.get(event.sessionId);
      view.status = "exited";
      view.exitCode = event.exitCode;
      view.pid = null;
      view.updatedAt = this.options.now();
      await this.persistView(view);
      if (generation && this.generations.get(event.sessionId) === generation) {
        this.pendingReleases.set(event.sessionId, generation);
      }
      this.publish(event);
      await this.flushSessionLog(event.sessionId);
      await this.recoverExitConversation(view);
      await this.releasePersistedSession(event.sessionId);
      return;
    }
    this.publish(event);
  }

  private async handleWorkerExit(_code: number): Promise<void> {
    const active = this.list().filter(
      (view) =>
        !this.removedSessionIds.has(view.id) &&
        view.pid !== null && view.status !== "exited" && view.status !== "error",
    );
    for (const view of active) {
      view.status = "error";
      view.pid = null;
      view.exitCode = null;
      view.updatedAt = this.options.now();
      await this.persistView(view);
      const event: TerminalWorkerEvent = { type: "status", sessionId: view.id, status: "error" };
      this.publish(event);
    }
  }

  private isPlainShell(session: Pick<TerminalSessionView, "kind" | "tool">): boolean {
    return (session.kind === "powershell" || session.kind === "bash") && !session.tool;
  }

  private normalizePathForCompare(value: string): string {
    const resolved = path.resolve(value);
    return process.platform === "win32" ? resolved.toLocaleLowerCase("en-US") : resolved;
  }

  private isPathInside(root: string, target: string): boolean {
    const rel = path.relative(path.resolve(root), path.resolve(target));
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  }

  private async sameRealPath(left: string, right: string): Promise<boolean> {
    if (this.normalizePathForCompare(left) === this.normalizePathForCompare(right)) return true;
    const [realLeft, realRight] = await Promise.all([
      fs.realpath(left).catch(() => null),
      fs.realpath(right).catch(() => null),
    ]);
    return Boolean(
      realLeft &&
        realRight &&
        this.normalizePathForCompare(realLeft) === this.normalizePathForCompare(realRight),
    );
  }

  private async baseRootFor(session: Pick<TerminalSessionView, "projectId" | "worktreeId">): Promise<string | null> {
    if (session.worktreeId !== undefined && this.options.getWorktree) {
      const worktree = await this.options.getWorktree(session.worktreeId).catch(() => null);
      if (worktree) return worktree.path;
    }
    if (session.projectId !== null) {
      const project = await this.options.getProject(session.projectId).catch(() => null);
      if (project) return project.rootPath;
    }
    return null;
  }

  private async rebaseOntoBaseRoot(baseRoot: string, candidate: string): Promise<string | null> {
    if (this.isPathInside(baseRoot, candidate)) {
      const rel = path.relative(path.resolve(baseRoot), path.resolve(candidate));
      return rel ? path.join(baseRoot, rel) : baseRoot;
    }
    const [realBase, realCandidate] = await Promise.all([
      fs.realpath(baseRoot).catch(() => null),
      fs.realpath(candidate).catch(() => null),
    ]);
    if (!realBase || !realCandidate || !this.isPathInside(realBase, realCandidate)) return null;
    const rel = path.relative(path.resolve(realBase), path.resolve(realCandidate));
    return rel ? path.join(baseRoot, rel) : baseRoot;
  }

  private async isExistingDirectory(dirPath: string): Promise<boolean> {
    if (this.options.isDirectory) return this.options.isDirectory(dirPath);
    return fs.stat(dirPath).then((stat) => stat.isDirectory(), () => false);
  }

  private handleDataEvent(event: Extract<TerminalWorkerEvent, { type: "data" }>): void {
    if (this.removedSessionIds.has(event.sessionId)) return;
    if (event.generation && event.generation !== this.generations.get(event.sessionId)) return;
    this.publish(event);
    this.queueSessionLog(event.sessionId, event.data);
  }

  /** Takes the same way as output and not the event chain, so that the log keeps the two in order. */
  private handleSizeEvent(event: Extract<TerminalWorkerEvent, { type: "size" }>): void {
    if (this.removedSessionIds.has(event.sessionId)) return;
    if (event.generation && event.generation !== this.generations.get(event.sessionId)) return;
    this.queueSessionLog(event.sessionId, sizeMarker(event.cols, event.rows));
  }

  private queueSessionLog(sessionId: string, data: string): void {
    if (this.launchingSessionIds.has(sessionId)) {
      const chunks = this.launchingLogChunks.get(sessionId) ?? [];
      chunks.push(data);
      this.launchingLogChunks.set(sessionId, chunks);
      return;
    }
    const chunks = this.pendingLogChunks.get(sessionId) ?? [];
    chunks.push(data);
    this.pendingLogChunks.set(sessionId, chunks);
    if (this.logFlushTimers.has(sessionId)) return;
    const timer = setTimeout(() => {
      this.logFlushTimers.delete(sessionId);
      void this.flushSessionLog(sessionId)
        .then(() => this.releasePersistedSession(sessionId))
        .catch((error) => this.reportAsyncError("Terminal log write failed", error));
    }, this.options.logFlushMs ?? DEFAULT_LOG_FLUSH_MS);
    timer.unref?.();
    this.logFlushTimers.set(sessionId, timer);
  }

  private async flushPendingLogs(): Promise<void> {
    for (const timer of this.logFlushTimers.values()) clearTimeout(timer);
    this.logFlushTimers.clear();
    while (this.pendingLogChunks.size > 0) {
      await Promise.all([...this.pendingLogChunks.keys()].map((sessionId) => this.flushSessionLog(sessionId)));
    }
    await Promise.all([...this.logWrites.values()]);
    await Promise.all([...this.pendingReleases.keys()].map((sessionId) => this.releasePersistedSession(sessionId)));
  }

  private async flushSessionLog(sessionId: string): Promise<void> {
    const inFlight = this.logWrites.get(sessionId);
    if (inFlight) return inFlight;
    if (!this.pendingLogChunks.has(sessionId)) return;
    const appendLog = this.options.appendLog ?? appendSessionLog;
    const write = Promise.resolve().then(async () => {
      // A timer or exit joining an in-flight write must also drain output received during it.
      // Stop on the first failure; retain the failed prefix without scheduling an endless retry.
      while (this.pendingLogChunks.has(sessionId)) {
        const chunks = this.pendingLogChunks.get(sessionId)!;
        this.pendingLogChunks.delete(sessionId);
        try {
          await appendLog(this.options.logDir, sessionId, chunks.join(""), MAX_LOG_BYTES, LOG_TRIM_SLACK_BYTES);
        } catch (error) {
          if (!this.removedSessionIds.has(sessionId)) {
            this.pendingLogChunks.set(sessionId, [...chunks, ...(this.pendingLogChunks.get(sessionId) ?? [])]);
          }
          throw error;
        }
      }
    });
    this.logWrites.set(sessionId, write);
    try {
      await write;
    } finally {
      if (this.logWrites.get(sessionId) === write) this.logWrites.delete(sessionId);
    }
  }

  private async releasePersistedSession(sessionId: string): Promise<void> {
    const generation = this.pendingReleases.get(sessionId);
    if (!generation || this.pendingLogChunks.has(sessionId) || this.logWrites.has(sessionId)) return;
    if (this.generations.get(sessionId) !== generation || this.removedSessionIds.has(sessionId)) return;
    await this.options.worker.release(sessionId, generation, false);
    if (this.pendingReleases.get(sessionId) === generation) this.pendingReleases.delete(sessionId);
  }

  private dropPendingLog(sessionId: string): void {
    const timer = this.logFlushTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.logFlushTimers.delete(sessionId);
    this.pendingLogChunks.delete(sessionId);
  }

  private enqueueEvent(task: () => Promise<void>): void {
    this.eventChain = this.eventChain
      .catch((error) => this.reportAsyncError("Terminal event failed", error))
      .then(task)
      .catch((error) => this.reportAsyncError("Terminal event failed", error));
  }

  private publish(event: TerminalEvent): void {
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch (error) {
        this.reportAsyncError("Terminal event subscriber failed", error);
      }
    }
  }

  private reportAsyncError(message: string, error: unknown): void {
    console.error(message, error);
  }

  private validateDimensions(cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1_000 || rows > 500) {
      throw new Error("Terminal dimensions are invalid");
    }
  }
}
