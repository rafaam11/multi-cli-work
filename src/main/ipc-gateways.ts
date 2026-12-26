import type {
  AgentsSnapshot,
  CreateTerminalInput,
  CreateToolTerminalInput,
  GitCommitRequest,
  GitDiffResult,
  GitFileOriginal,
  GitPanelData,
  GitStatusResult,
  HtmlPreviewBounds,
  ProviderAvailability,
  ResumeTerminalInput,
  SessionAttention,
  SlotViewsInput,
  TerminalSessionView,
  TerminalSizeOwner,
  UpdaterStatus,
  WindowChromeState,
  WindowZoomAction,
} from "../shared/api-types";
import type { BasePullResult, BasePullTarget } from "../shared/base-pull-types";
import type { BoardMessage, BoardPostInput } from "../shared/board-types";
import type { SessionFollowUp } from "../shared/follow-up";
import type { SessionIndicatorsUpdate } from "../shared/terminal-types";
import type { UsageRefreshResult, UsageSnapshot } from "../shared/usage-types";
import type { LocalHandoffSnapshot } from "../shared/handoff-types";
import type {
  CrossPcClaim,
  CrossPcEntry,
  CrossPcReadResult,
  DriveStatus,
  ResumePlan,
  ResumeResult,
} from "../shared/cross-pc-types";
import { type AppSettings, type AppSettingsPatch } from "../shared/settings-types";
import type { PcRootsInfo } from "../shared/pc-roots-types";
import type { ProfileGateway } from "./profile/profile-gateway";
import type {
  FileExplorerTarget,
  FileTreeEntry,
  WorkspaceChangedPaths,
  WorkspaceFileContent,
  WorkspaceFileWriteOptions,
  WorkspaceFileWriteResult,
} from "../shared/file-explorer-types";
import type { EditorPosition } from "./providers/provider-launch";
import type { RepoSyncService } from "./repo-sync/repo-sync-service";
import type {
  ActivePullRequestReview, GitHubIntegrationStatus, GitHubRemote, PullRequestDetail,
  PullRequestDiffFile, PullRequestListPage, PullRequestListQuery, PullRequestReviewAgent,
  PullRequestReviewAnnotation, PullRequestReviewAnnotationInput, PullRequestReviewAnnotationSendResult,
  PullRequestReviewAnnotationSnapshot, PullRequestReviewFinishRequest, PullRequestReviewFinishResult, PullRequestReviewStartResult,
} from "../shared/github-types";
import type { LinearFlowSummary, LinearKeyStatus } from "../shared/linear-types";
import type {
  RemoteAccessStatus,
  RemoteDeviceInfo,
  RemoteHostAddInput,
  RemoteHostView,
  RemoteMirror,
  RemotePairingCode,
} from "../shared/remote-types";
import type { ProjectRegistrySnapshot, ProjectRegistryV1, SharedProject } from "../shared/project-types";
import type { ProjectTagsV1 } from "../shared/project-tags-types";
import type { WorkProjectRegistryV1, WorkProjectRole } from "../shared/work-project-types";
import type { WorkspaceSnapshot } from "../shared/workspace-types";
import type { SharedWorktree, WorktreeWorkspaceSnapshot } from "../shared/worktree-types";
import type { ProjectMetadataUpdate } from "./projects/project-service";
import type { WorkProjectMetadataUpdate } from "./projects/work-project-service";

/**
 * main 프로세스의 서비스들 가운데 IPC가 쓰는 부분. registerMainIpc가 이것들을 받아 채널을 단다 —
 * 테스트는 가짜를 넣는다.
 */

export interface IpcRegistrar {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

export interface ProjectServiceGateway {
  findMissingProjectRoots(registry: ProjectRegistryV1): Promise<string[]>;
  registerManualFolder(rootPath: string, displayName?: string | null): Promise<ProjectRegistryV1>;
  updateProjectMetadata(projectId: string, update: ProjectMetadataUpdate): Promise<ProjectRegistryV1>;
  reorderProjects(orderedIds: readonly string[]): Promise<ProjectRegistryV1>;
  removeProject(projectId: string): Promise<ProjectRegistryV1>;
  relinkProject(projectId: string, rootPath: string): Promise<ProjectRegistryV1>;
}

export interface WorkProjectServiceGateway {
  createWorkProject(input: { name: string; category?: string }): Promise<WorkProjectRegistryV1>;
  updateWorkProjectMetadata(workProjectId: string, update: WorkProjectMetadataUpdate): Promise<WorkProjectRegistryV1>;
  removeWorkProject(workProjectId: string): Promise<WorkProjectRegistryV1>;
  addMember(workProjectId: string, projectId: string, role: WorkProjectRole): Promise<WorkProjectRegistryV1>;
  removeMember(workProjectId: string, projectId: string): Promise<WorkProjectRegistryV1>;
  removeProjectReferences(projectId: string): Promise<WorkProjectRegistryV1>;
  reorderWorkProjects(orderedIds: readonly string[]): Promise<WorkProjectRegistryV1>;
  setTeamsSyncRoot(rootPath: string | null): Promise<WorkProjectRegistryV1>;
}

/**
 * ws-root 워크스페이스 루트. 렌더러는 경로를 **목록에 있는 것만** 지목할 수 있고, 추가는
 * 폴더 대화상자를 거친다 — `projects:add-folder`와 같은 약속이다.
 */
export interface WorkspaceGateway {
  snapshot(): Promise<WorkspaceSnapshot>;
  addRoot(rootPath: string): Promise<WorkspaceSnapshot>;
  removeRoot(rootPath: string): Promise<WorkspaceSnapshot>;
  sync(): Promise<WorkspaceSnapshot>;
}

/** 업무 프로젝트 자유 태그. `work-projects.json`과 별도 파일에 사는 이유는 registry 쪽 주석 참고. */
export interface ProjectTagsGateway {
  list(): Promise<ProjectTagsV1>;
  set(workProjectId: string, tags: readonly string[]): Promise<ProjectTagsV1>;
}

export interface TerminalCoordinatorGateway {
  list(): readonly TerminalSessionView[];
  state(): Promise<unknown>;
  create(input: CreateTerminalInput, options?: { updateSelection?: boolean }): Promise<unknown>;
  createTool(input: CreateToolTerminalInput): Promise<unknown>;
  /** The renderer-facing attach: it may lazily auto-resume a session interrupted by app shutdown. */
  attachForRenderer(sessionId: string, size?: { cols: number; rows: number }): Promise<unknown>;
  /** Side-effect-free attach used by an explicit screen refresh. */
  attach(sessionId: string): Promise<unknown>;
  write(sessionId: string, data: string): Promise<void>;
  resize(sessionId: string, cols: number, rows: number): Promise<void>;
  stop(sessionId: string): Promise<void>;
  resume(input: ResumeTerminalInput): Promise<unknown>;
  fork?(input: import("../shared/api-types").ForkTerminalInput): Promise<TerminalSessionView>;
  remove(sessionId: string): Promise<void>;
  removeProjectSessions(projectId: string): Promise<void>;
  rename(sessionId: string, name: string | null): Promise<unknown>;
  setFollowUp(sessionId: string, followUp: SessionFollowUp | null): Promise<unknown>;
  logText(sessionId: string): Promise<string>;
  select(projectId: string | null, sessionId: string | null): Promise<unknown>;
  setVisibleSessions(sessionIds: readonly string[]): Promise<unknown>;
  setSlotViews(input: SlotViewsInput): Promise<unknown>;
}

export interface RemoteGateway {
  status(): RemoteAccessStatus;
  issuePairingCode(): Promise<RemotePairingCode>;
  listDevices(): Promise<RemoteDeviceInfo[]>;
  revokeDevice(deviceId: string): Promise<void>;
  /** 메인 창이 보내는 테마·세션 이름. main은 들고 있다가 원격 화면들에 그대로 전한다. */
  publishMirror(mirror: RemoteMirror): void;
}

/** 이 PC가 클라이언트로서 붙는 다른 PC들. */
export interface RemoteHostsGateway {
  list(): Promise<RemoteHostView[]>;
  add(input: RemoteHostAddInput): Promise<RemoteHostView>;
  remove(hostId: string): Promise<void>;
  open(hostId: string): Promise<void>;
  setNotify(hostId: string, notify: boolean): Promise<void>;
}

/** 데스크톱 패인의 resize·입력은 크기 중재자를 거친다 — 폰이 크기를 가져간 세션을 되찾는 계기. */
export interface SessionIndicatorsGateway {
  /** 지금 진행률이나 칩을 보이는 세션들. */
  snapshot(): SessionIndicatorsUpdate[];
}

export interface TerminalSizeGateway {
  desktopResize(sessionId: string, cols: number, rows: number): Promise<void>;
  desktopRepaint(sessionId: string): Promise<void>;
  /** 원격 기기가 크기를 가졌다면 데스크톱의 마지막 크기로 되찾는다. */
  desktopInput(sessionId: string): Promise<void>;
  deviceOwners(): Promise<TerminalSizeOwner[]>;
}

/** The folder's team board, as the user sees and posts to it. */
export interface BoardGateway {
  list(projectId: string): Promise<BoardMessage[]>;
  post(input: BoardPostInput): Promise<BoardMessage>;
  recordDirect(record: import("../shared/delivery-types").DeliveryRecord): Promise<void>;
}

/** Keystrokes from the desktop — what the delivery queue reads to stay out of a person's way. */
export interface HumanInputGateway {
  note(sessionId: string, data: string): void;
}

export interface UpdaterGateway {
  status(): UpdaterStatus;
  check(): Promise<void>;
  install(): Promise<void>;
  openReleases(): void;
  openRepository(): void;
}

export interface ProjectActionsGateway {
  reveal(rootPath: string): Promise<void>;
  openInEditor(rootPath: string): Promise<void>;
  openOnGitHub(rootPath: string): Promise<void>;
  gitStatus(rootPath: string): Promise<GitStatusResult>;
  gitDiff(rootPath: string): Promise<GitDiffResult>;
}

export interface WorktreeGateway {
  list(): Promise<SharedWorktree[]>;
  sync(projects: SharedProject[]): Promise<WorktreeWorkspaceSnapshot>;
  get(worktreeId: string): Promise<SharedWorktree | null>;
  ownerForPath(rootPath: string, projects: SharedProject[]): Promise<{ projectId: string; worktreeId: string | null } | null>;
}

export interface AssistantsGateway {
  snapshot(): import("../shared/assistant-types").AssistantSnapshot;
  refresh(): Promise<import("../shared/assistant-types").AssistantSnapshot>;
  /** 마지막 스냅샷에 있는 우편 파일 하나를 OS 기본 앱으로 연다. */
  open(file: string): Promise<void>;
  /** 마지막 스냅샷에 있는 "PC에서 할 일" 우편의 프롬프트 전문. */
  prompt(file: string): Promise<string>;
  /** 받는 비서마다 새 우편 하나를 우편함에 만든다. */
  send(
    input: import("../shared/assistant-compose").SendMailInput,
  ): Promise<import("../shared/assistant-compose").SendMailOutcome>;
}

export interface SystemMapGateway {
  /** 노트를 지금 읽는다. */
  read(): Promise<import("../shared/system-map-types").SystemMapSnapshot>;
  /** 마지막으로 읽은 지도에 있는 노트 하나를 OS 기본 앱으로 연다. */
  open(id: string): Promise<void>;
}

export interface UsageGateway {
  state(): UsageSnapshot;
  /** Reads again — held to once a minute, unless forced. */
  refresh(force: boolean): Promise<UsageRefreshResult>;
}

export interface WorkspaceFilesGateway {
  listDirectory(rootPath: string, relativePath: string): Promise<FileTreeEntry[]>;
  searchFiles?(rootPath: string, query: string, limit?: number): Promise<FileTreeEntry[]>;
  readFile(rootPath: string, relativePath: string): Promise<WorkspaceFileContent>;
  writeFile(
    rootPath: string,
    relativePath: string,
    content: string,
    options?: WorkspaceFileWriteOptions,
  ): Promise<WorkspaceFileWriteResult | void>;
  /** Opens a file with its OS-associated program; run-confirm extensions need `confirmedRun: true`. */
  openEntry(rootPath: string, relativePath: string, options: { confirmedRun: boolean }): Promise<void>;
  absolutePath(rootPath: string, relativePath: string): Promise<string>;
  reveal(rootPath: string, relativePath: string): Promise<void>;
  openInEditor(rootPath: string, relativePath: string, position?: EditorPosition): Promise<void>;
  /** A path a session printed, as a file under that session's own folder or worktree; null if not one. */
  resolveTerminalPath(sessionId: string, raw: string): Promise<{ target: FileExplorerTarget; relativePath: string } | null>;
  resolvePrintedPath(sessionId: string, raw: string): Promise<import("../shared/terminal-path-types").TerminalPathEntry | null>;
  openPrintedPath(sessionId: string, raw: string): Promise<void>;
  create(rootPath: string, parentRelativePath: string, name: string, kind: "file" | "directory"): Promise<string>;
  rename(rootPath: string, relativePath: string, name: string): Promise<string>;
  duplicate(rootPath: string, relativePath: string): Promise<string>;
  trash(rootPath: string, relativePath: string): Promise<void>;
  /** Agent-edited files within this root, plus the cutoff for "changed since" mtime highlighting. */
  changedPaths(rootPath: string): Promise<WorkspaceChangedPaths>;
  /** Clears this root's slice of the agent-edit index and resets its baseline to now. */
  clearChanges(rootPath: string): Promise<void>;
}

export interface GitGateway {
  panelData(rootPath: string): Promise<GitPanelData>;
  checkout(rootPath: string, branch: string): Promise<void>;
  createBranch(rootPath: string, branch: string): Promise<void>;
  commit(rootPath: string, request: GitCommitRequest): Promise<void>;
  push(rootPath: string): Promise<void>;
  fetch(rootPath: string): Promise<void>;
  pull(rootPath: string): Promise<void>;
  /** 지금 누르면 무엇을 받는지(로컬 ref만 읽는다). 받을 것이 없으면 null. */
  basePullTarget(rootPath: string): Promise<BasePullTarget | null>;
  /** 원격의 최신 dev·main을 현재 브랜치에 들인다. 실패도 결과에 담는다. */
  pullBase(rootPath: string): Promise<BasePullResult>;
  fileOriginal(rootPath: string, relativePath: string): Promise<GitFileOriginal>;
}

export interface GitHubGateway {
  remotes(projectId: string): Promise<GitHubRemote[]>;
  status(projectId: string, remoteName: string): Promise<GitHubIntegrationStatus>;
  authenticate(projectId: string, remoteName: string): Promise<unknown>;
  list(projectId: string, remoteName: string, query: PullRequestListQuery): Promise<PullRequestListPage>;
  detail(projectId: string, remoteName: string, prNumber: number): Promise<PullRequestDetail>;
  diff(projectId: string, remoteName: string, prNumber: number): Promise<PullRequestDiffFile[]>;
  comment(projectId: string, remoteName: string, prNumber: number, body: string): Promise<void>;
  reply(projectId: string, remoteName: string, prNumber: number, commentId: string, body: string): Promise<void>;
  activeReviews(): Promise<ActivePullRequestReview[]>;
  startReview(projectId: string, remoteName: string, prNumber: number, agent: PullRequestReviewAgent): Promise<PullRequestReviewStartResult>;
  refillReview(reviewId: string): Promise<string>;
  finishReview(reviewId: string, request: PullRequestReviewFinishRequest): Promise<PullRequestReviewFinishResult>;
  annotations(projectId: string, remoteName: string, prNumber: number): Promise<PullRequestReviewAnnotationSnapshot>;
  upsertAnnotation(projectId: string, remoteName: string, prNumber: number, input: PullRequestReviewAnnotationInput): Promise<PullRequestReviewAnnotation>;
  deleteAnnotation(projectId: string, remoteName: string, prNumber: number, annotationId: string): Promise<void>;
  sendDraftAnnotations(projectId: string, remoteName: string, prNumber: number): Promise<PullRequestReviewAnnotationSendResult>;
}

export interface GitGraphGateway {
  available(rootPath: string): Promise<boolean>;
  open(rootPath: string): Promise<void>;
}

export interface HtmlPreviewGateway {
  open(viewId: string, rootPath: string, relativePath: string, bounds: HtmlPreviewBounds): Promise<void>;
  setBounds(viewId: string, bounds: HtmlPreviewBounds): void;
  reload(viewId: string): void;
  close(viewId: string): void;
}

export interface ShellGateway {
  openExternal(url: string): Promise<void>;
}

export interface ClipboardGateway {
  readText(): string;
  writeText(text: string): void;
}

export interface LinearGateway {
  status(): Promise<LinearKeyStatus>;
  setKey(key: string): Promise<LinearKeyStatus>;
  clearKey(): Promise<LinearKeyStatus>;
  /** 홈 흐름 보기: 폴더들이 속한 PRJ의 열린 이슈 요약. */
  flowSummary(projectIds: string[]): Promise<LinearFlowSummary>;
}

/**
 * The renderer draws the title bar, so everything the native caption used to do has to come back
 * through here. `close` keeps the app's own close semantics (hide to tray); `quit` is the menu's
 * 종료, which goes through the session-stop confirmation instead.
 */
export interface WindowControlsGateway {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  state(): WindowChromeState;
  toggleFullScreen(): void;
  toggleDevTools(): void;
  reload(): void;
  zoom(action: WindowZoomAction): void;
  quit(): Promise<void>;
}

export interface MainIpcDependencies {
  projectService: ProjectServiceGateway;
  workProjectService: WorkProjectServiceGateway;
  readWorkProjectRegistry(): Promise<WorkProjectRegistryV1>;
  repoSync: RepoSyncService;
  workspace: WorkspaceGateway;
  projectTags: ProjectTagsGateway;
  coordinator: TerminalCoordinatorGateway;
  updater: UpdaterGateway;
  projectActions: ProjectActionsGateway;
  worktrees: WorktreeGateway;
  workspaceFiles: WorkspaceFilesGateway;
  git: GitGateway;
  github: GitHubGateway;
  gitGraph: GitGraphGateway;
  htmlPreview: HtmlPreviewGateway;
  shell: ShellGateway;
  clipboard: ClipboardGateway;
  linear: LinearGateway;
  remote: RemoteGateway;
  remoteHosts: RemoteHostsGateway;
  sizes: TerminalSizeGateway;
  humanInput: HumanInputGateway;
  board: BoardGateway;
  activity?: { list(sessionId?: string): import("../shared/activity-types").ProviderActivity[] };
  workbench?: Awaited<ReturnType<typeof import("./workbench/workbench-store").createWorkbenchStore>>;
  deliveries?: Pick<import("./control/delivery-queue").DeliveryQueue, "list" | "enqueue" | "edit" | "drop" | "sendNow" | "sendAllNow" | "move">;
  indicators: SessionIndicatorsGateway;
  usage: UsageGateway;
  handoff?: {
    local(): LocalHandoffSnapshot;
    driveStatus(): DriveStatus;
    listPcs(): CrossPcEntry[];
    read(hostId: string, sessionId: string): Promise<CrossPcReadResult | null>;
    clearOwn(): Promise<DriveStatus>;
    claims(): CrossPcClaim[];
    resumePlan(hostId: string, sessionId: string): Promise<ResumePlan>;
    chooseFolder(hostId: string, sessionId: string): Promise<ResumePlan | null>;
    resume(token: string, agentKind: string): Promise<ResumeResult>;
  };
  /** 하네스 비교·설치. 없으면(테스트) 요청을 거절한다. */
  harness?: {
    state(): Promise<import("../shared/harness/harness-view-types").HarnessState>;
    preview(): Promise<import("../shared/harness/harness-view-types").HarnessPublishPreview>;
    setPublish(enabled: boolean, removeFile: boolean): Promise<import("../shared/harness/harness-view-types").HarnessState>;
    compare(source: string): Promise<import("../shared/harness/harness-view-types").HarnessComparison>;
    apply(token: string, stepIds: readonly string[]): Promise<import("../shared/harness/harness-view-types").InstallRunResult>;
    cancel(): void;
  };
  /** 내 문서 검색(qmd). 없으면(테스트) 요청을 거절한다. */
  qmd?: {
    state(): Promise<import("../shared/harness/qmd-types").QmdState>;
    install(reviewToken: string | null): Promise<import("../shared/harness/qmd-types").QmdState>;
    control(action: import("../shared/harness/qmd-types").QmdControl): Promise<import("../shared/harness/qmd-types").QmdState>;
    preview(action: import("../shared/harness/qmd-types").QmdConfirmable): Promise<import("../shared/harness/qmd-types").QmdPreview>;
    confirm(action: import("../shared/harness/qmd-types").QmdConfirmable, token: string): Promise<import("../shared/harness/qmd-types").QmdState>;
  };
  usageHistory?: { list(): Promise<import("../shared/usage-types").UsageHistorySnapshot> };
  /** Duet 커밋 수신. 없으면(테스트·초기화 전) 꺼진 빈 스냅샷을 돌려준다. */
  duet?: {
    snapshot(): import("../shared/duet-types").DuetSnapshot;
    refresh(): Promise<import("../shared/duet-types").DuetSnapshot>;
  };
  /** 비서 우편함. 없으면 꺼진 빈 스냅샷. */
  assistants?: AssistantsGateway;
  /** 시스템 지도. 없으면 찾지 못한 것으로 답한다. */
  systemMap?: SystemMapGateway;
  /** `claude remote-control` 서버 상태. 없으면 빈 스냅샷. */
  remoteControl?: { snapshot(): import("../shared/remote-control-types").RemoteControlSnapshot };
  windowControls: WindowControlsGateway;
  appVersion(): string;
  readRegistry(): Promise<ProjectRegistrySnapshot>;
  restoreRegistryBackup(): Promise<void>;
  chooseDirectory(defaultPath?: string): Promise<string | null>;
  /** Asks where to save and writes the text there. Null when the user cancels. */
  saveTextFile(defaultName: string, text: string): Promise<string | null>;
  getAvailability(): Promise<ProviderAvailability>;
  listAgents(): Promise<AgentsSnapshot>;
  editAgents(): Promise<void>;
  attentionState(): Record<string, SessionAttention>;
  onSessionSelected?(sessionId: string | null): void;
  /** 메인 창에서 사용자가 세션을 골랐다(terminals:select). 패인이 보이게 된 것(set-visible-sessions)은 아니다. */
  onSessionOpened?(sessionId: string): void;
  onExposedSessions?(sessionIds: string[]): void;
  /** 메인 창의 렌더러가 보낸 요청인지. 없으면(테스트) 모든 요청을 받는다. */
  isTrustedSender?(event: unknown): boolean;
  settings: {
    get(): AppSettings;
    update(patch: AppSettingsPatch): Promise<AppSettings>;
  };
  /** 이 PC의 dev·data·work·drive 루트 — 지정값이 탐지값을 이긴다. */
  pcRoots: {
    info(): PcRootsInfo;
    redetect(): PcRootsInfo;
  };
  /** 설정 프로필 내보내기·불러오기(드라이브에 두고 PC 사이에 옮긴다). */
  profile: ProfileGateway;
}
