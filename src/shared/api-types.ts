import type { AgentView } from "./agent-types";
import type { BoardMessage, BoardPostInput } from "./board-types";
import type { SessionFollowUp } from "./follow-up";
import type {
  ActivePullRequestReview, GitHubIntegrationStatus, GitHubRemote, PullRequestDetail,
  PullRequestDiffFile, PullRequestListPage, PullRequestListQuery, PullRequestReviewAgent,
  PullRequestReviewAnnotation, PullRequestReviewAnnotationInput, PullRequestReviewAnnotationSendResult,
  PullRequestReviewAnnotationSnapshot, PullRequestReviewFinishRequest, PullRequestReviewFinishResult, PullRequestReviewStartResult,
} from "./github-types";
import type { AppStateSnapshot, PersistedTerminalSession, SlotViewState } from "./app-state-types";
import type {
  FileExplorerTarget,
  FileTreeEntry,
  WorkspaceChangedPaths,
  WorkspaceFileContent,
  WorkspaceFileWriteOptions,
  WorkspaceFileWriteResult,
} from "./file-explorer-types";
import type { ProjectRegistrySnapshot, ProjectStatus, ProjectTrack, SharedProject } from "./project-types";
import type { ProjectTagsV1 } from "./project-tags-types";
import type { BasePullResult, BasePullTarget } from "./base-pull-types";
import type { RepoSyncSessionNotice, WorkProjectRepoSync } from "./repo-sync-types";
import type { SessionIndicatorsUpdate, TerminalEvent, TerminalKind, TerminalStatus, ToolCommand } from "./terminal-types";
import type { UsageRefreshResult, UsageSnapshot } from "./usage-types";
import type {
  WorkProjectLocalFolder,
  WorkProjectRegistryV1,
  WorkProjectRole,
} from "./work-project-types";
import type { WorkspaceSnapshot } from "./workspace-types";
import type { SharedWorktree, WorktreeWorkspaceSnapshot } from "./worktree-types";
import type { AppSettings, AppSettingsPatch, PcRootKey } from "./settings-types";
import type { DriveKind } from "./drive-kind";
import type { PcRootsInfo } from "./pc-roots-types";
import type { ProfileExportResult, ProfileImportPreview, ProfileImportResult } from "./profile-types";
import type {
  DriveAlignChoices,
  DriveAlignPlan,
  DriveAlignRequest,
  DriveCreateOptions,
  DriveOverview,
  DriveProjectStatus,
} from "./drive-types";
import type { LinearFlowSummary, LinearKeyStatus } from "./linear-types";
import type {
  RemoteAccessStatus,
  RemoteDeviceInfo,
  RemoteHostAddInput,
  RemoteHostView,
  RemoteMirror,
  RemotePairingCode,
  RemoteShelf,
} from "./remote-types";

export interface ProjectMetadataPatch {
  displayName?: string | null;
  status?: ProjectStatus | null;
  memo?: string;
  tracks?: ProjectTrack[];
  hidden?: boolean;
  order?: number | null;
}

export interface WorkProjectMetadataPatch {
  name?: string;
  category?: string;
  status?: ProjectStatus | null;
  memo?: string;
  localFolders?: WorkProjectLocalFolder[];
  order?: number | null;
}

/** Registering a member folder touches both registries, so both come back in one round trip. */
export interface WorkProjectMemberFolderAddResult {
  project: SharedProject;
  workProjects: WorkProjectRegistryV1;
}

/**
 * 워크스페이스 루트를 바꾸면 셸에서 만들어진 업무 프로젝트도 따라 바뀌므로, 두 스냅샷이 함께 온다.
 */
export interface WorkspaceMutationResult {
  workspace: WorkspaceSnapshot;
  workProjects: WorkProjectRegistryV1;
}

export interface GitStatusResult {
  isRepo: boolean;
  branch: string | null;
  changedFileCount: number;
}

/** Uncommitted changes as one unified diff, for the read-only in-app diff view. */
export interface GitDiffResult {
  isRepo: boolean;
  /** `git diff HEAD` output, possibly cut at the size cap. */
  diff: string;
  /** Files git does not track yet — they never appear in the diff text. */
  untracked: string[];
  truncated: boolean;
}

export type GitChangeStatus = "M" | "A" | "D" | "R" | "U" | "?";

export interface GitChangeEntry {
  /** Repo-relative path, "/"-separated exactly as git reports it. */
  path: string;
  status: GitChangeStatus;
  /** Renames only: the path the file moved from. */
  renamedFrom?: string;
}

/** Everything the right-sidebar git tab draws, gathered in one read. */
export interface GitPanelData {
  isRepo: boolean;
  /** null while HEAD is detached. */
  currentBranch: string | null;
  upstream: string | null;
  /** Commits ahead of / behind upstream; null when the branch has no upstream. */
  ahead: number | null;
  behind: number | null;
  /** Local branches, most recently committed first. */
  branches: string[];
  changes: GitChangeEntry[];
  /**
   * Ignored paths, each without a trailing slash — an ignored folder appears once instead of
   * every file under it. The file explorer dims whatever sits at or below one of these.
   */
  ignored: string[];
}

export interface GitCommitRequest {
  summary: string;
  description: string;
  /** Repo-relative paths of the files the user checked. */
  paths: string[];
}

/** The HEAD-side content of one file for the diff pane. Empty for paths new since HEAD. */
export interface GitFileOriginal {
  content: string;
  truncated: boolean;
}

/** Placeholder rect the renderer measures so the main process can line the html preview up over it. */
export interface HtmlPreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** VS Code is not an agent — it is the editor the folder menu opens — so it is tracked on its own. */
export interface ProviderAvailability {
  vscode: boolean;
}

/** What an off-screen session turned out to be waiting for. The key of every unread badge. */
export type SessionAttention = "input" | "approval";

/** The native window state the custom title bar has to mirror, since it draws the buttons itself. */
export interface WindowChromeState {
  maximized: boolean;
  fullScreen: boolean;
  /**
   * 트레이로 숨었거나 최소화됐다. 이 창은 backgroundThrottling이 꺼져 있어 `document.visibilityState`로는 알 수 없고,
   * 안 보이는 동안에도 계속 그린다. 홈의 비서 무대가 이 값으로 반복 움직임을 멈춘다.
   */
  hidden?: boolean;
}

/** Renderer-driven zoom, applied to the whole window rather than a single element. */
export type WindowZoomAction = "in" | "out" | "reset";

/**
 * Every agent the app knows, in launcher order, each already told whether its executable is on PATH.
 * This replaces the renderer's old hard-coded provider table.
 */
export interface AgentsSnapshot {
  agents: AgentView[];
  /** Why the user's `agents.json` was ignored, when it was. */
  warning?: string;
}

/** 원격 기기가 이 PC 세션의 터미널 크기를 가졌는지. deviceName이 null이면 이 PC가 갖고 있다. */
export interface TerminalSizeOwner {
  sessionId: string;
  deviceName: string | null;
}

export interface TerminalSessionView extends PersistedTerminalSession {
  status: TerminalStatus;
  pid: number | null;
  exitCode: number | null;
  /** 이어서 할(🔒)/끝냄(✓) 표시. 표시가 없으면 키가 없다. `state.json`에는 쓰지 않는다(`session-marks.json`). */
  followUp?: SessionFollowUp;
}

export interface CreateTerminalInput {
  /** Omitted follows the app's default; null explicitly inherits the CLI's own settings. */
  launchProfileId?: string | null;
  projectId: string;
  kind: TerminalKind;
  /** When set, the session runs in this worktree's directory instead of the project root. */
  worktreeId?: string;
  cols: number;
  rows: number;
  /**
   * A session started from the sidebar's context menus, which never takes the user to it. It must
   * not become the selection the next launch restores either: the user has not been there.
   */
  background?: boolean;
  /** The pane's name from the start — a `jk spawn --name`. */
  name?: string;
}

export interface CreateToolTerminalInput {
  tool: ToolCommand;
  cols: number;
  rows: number;
}

export interface ResumeTerminalInput {
  sessionId: string;
  cols: number;
  rows: number;
}

export interface ForkTerminalInput {
  sourceSessionId: string;
  name: string;
  cols: number;
  rows: number;
}

export interface SetFollowUpInput {
  sessionId: string;
  followUp: SessionFollowUp | null;
}

/**
 * Every saved grid in one write. They travel together because a single drag can touch both — a tab
 * dragged out of a folder view and into the workspace, or a pane moved between the workspace and
 * the hidden shelf — and two writes would let a crash split them.
 */
export interface SlotViewsInput {
  folderViews: Record<string, SlotViewState>;
  workspace: SlotViewState;
  hiddenPanes: SlotViewState;
}

export interface TerminalAttachResult {
  session: TerminalSessionView;
  replay: string;
  sequence: number;
}

export interface ProjectWorkspaceSnapshot extends ProjectRegistrySnapshot {
  missingRootProjectIds: string[];
}

export interface ProjectFolderAddResult {
  project: SharedProject;
  /** Set when the chosen folder is a linked worktree already owned by this project. */
  worktreeId: string | null;
}

export type UpdaterStatus =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "available"; version: string }
  | { state: "downloading"; percent: number }
  | { state: "downloaded"; version: string }
  /** The last restart-to-install left this version running — the silent installer gave up. */
  | { state: "installFailed"; version: string }
  | { state: "error"; message: string };

export interface MultiCliWorkApi {
  activity: { list(sessionId?: string): Promise<import("./activity-types").ProviderActivity[]> };
  workbench: {
    saveLaunchProfile(profile: import("./launch-profile").LaunchProfile): Promise<import("./workbench-types").WorkbenchState>;
    removeLaunchProfile(id: string): Promise<import("./workbench-types").WorkbenchState>;
    setDefaultLaunchProfile(agent: import("./launch-profile").LaunchProfileAgentId, id: string | null): Promise<import("./workbench-types").WorkbenchState>;
    saveView(view: import("./workbench-types").SavedViewPreset): Promise<import("./workbench-types").WorkbenchState>;
    removeView(id: string): Promise<import("./workbench-types").WorkbenchState>;
    state(): Promise<import("./workbench-types").WorkbenchSnapshot>;
    savePrompt(prompt: import("./workbench-types").PromptEntry): Promise<import("./workbench-types").WorkbenchState>;
    removePrompt(id: string): Promise<import("./workbench-types").WorkbenchState>;
    importPrompts(text: string): Promise<import("./workbench-types").WorkbenchState>;
    exportPrompts(): Promise<string | null>;
    saveDraft(id: string, text: string): Promise<import("./workbench-types").WorkbenchState>;
  };
  deliveries: {
    list(): Promise<import("./delivery-types").DeliveryRecord[]>;
    send(sessionId: string, text: string): Promise<import("./delivery-types").DeliveryRecord>;
    edit(id: string, text: string): Promise<import("./delivery-types").DeliveryRecord | null>;
    drop(id: string): Promise<import("./delivery-types").DeliveryRecord | null>;
    sendNow(id: string): Promise<import("./delivery-types").DeliveryRecord | null>;
    sendAll(sessionId?: string): Promise<import("./delivery-types").DeliveryRecord[]>;
    move(id: string, direction: "up" | "down"): Promise<import("./delivery-types").DeliveryRecord | null>;
  };
  /** Claude·Codex·Antigravity 구독 사용량(타이틀바 게이지). */
  usage: {
    history(): Promise<import("./usage-types").UsageHistorySnapshot>;
    state(): Promise<UsageSnapshot>;
    /** 다시 읽는다 — 1분에 한 번까지. `force`면 그 제한과 세션 유무에 상관없이 모두 읽는다. */
    refresh(options?: { force?: boolean }): Promise<UsageRefreshResult>;
    onChange(listener: (snapshot: UsageSnapshot) => void): () => void;
  };
  /** Duet 커밋 수신: 원격에 올라온 Duet·클라우드 Claude 커밋과 로컬 미커밋 변경과의 겹침(fetch만, merge 없음). */
  duet: {
    snapshot(): Promise<import("./duet-types").DuetSnapshot>;
    /** 지금 한 바퀴 돈다. 돌고 있으면 그 바퀴를 기다린다. 꺼져 있으면 그대로 돌려준다. */
    refresh(): Promise<import("./duet-types").DuetSnapshot>;
    onChanged(listener: (snapshot: import("./duet-types").DuetSnapshot) => void): () => void;
  };
  /** 비서 우편함(홈의 비서 보기). 읽고, `send`로 새 우편만 넣는다. */
  assistants: {
    snapshot(): Promise<import("./assistant-types").AssistantSnapshot>;
    /** 지금 다시 읽는다. */
    refresh(): Promise<import("./assistant-types").AssistantSnapshot>;
    /** 스냅샷에 있는 우편 파일을 OS 기본 앱으로 연다. */
    open(file: string): Promise<void>;
    /** "PC에서 할 일" 우편의 프롬프트 전문을 원본에서 읽는다. 온전히 줄 수 없으면 이유를 담아 실패한다. */
    prompt(file: string): Promise<string>;
    /** 받는 비서마다 새 우편 하나를 만든다. 일부만 실패하면 `results`에 비서별로 나온다. */
    send(input: import("./assistant-compose").SendMailInput): Promise<import("./assistant-compose").SendMailOutcome>;
    /** 우편함 폴더를 고르는 대화상자. 취소하면 그대로다. */
    chooseFolder(): Promise<void>;
    /** 고른 폴더를 지우고 이 PC의 Drive에서 다시 찾는다. */
    clearFolder(): Promise<void>;
    onChanged(listener: (snapshot: import("./assistant-types").AssistantSnapshot) => void): () => void;
  };
  /** 세컨드브레인의 시스템 지도(홈의 지도 보기). 읽기만 한다. */
  systemMap: {
    read(): Promise<import("./system-map-types").SystemMapSnapshot>;
    /** 지도에 있는 노트를 OS 기본 앱으로 연다. */
    open(id: string): Promise<void>;
  };
  /** 폴더별 `claude remote-control` 서버 상태(패인 출력에서 읽음). */
  remoteControl: {
    snapshot(): Promise<import("./remote-control-types").RemoteControlSnapshot>;
    onChanged(listener: (snapshot: import("./remote-control-types").RemoteControlSnapshot) => void): () => void;
  };
  /** 세션별 마지막 턴·git 상태의 로컬 인계 스냅샷(읽기 전용). */
  handoff: {
    local(): Promise<import("./handoff-types").LocalHandoffSnapshot>;
    onChanged(listener: () => void): () => void;
    /** Google Drive 기준 폴더·이 PC id·게시 상태. */
    driveStatus(): Promise<import("./cross-pc-types").DriveStatus>;
    onDriveStatusChanged(listener: () => void): () => void;
    /** 다른 PC들이 Drive에 올린 세션 목록. */
    listPcs(): Promise<import("./cross-pc-types").CrossPcEntry[]>;
    onPcsChanged(listener: () => void): () => void;
    /** 다른 PC의 세션 인계 기록 하나(없거나 읽을 수 없으면 null). */
    read(hostId: string, sessionId: string): Promise<import("./cross-pc-types").CrossPcReadResult | null>;
    /** 이 PC가 Drive에 올린 기록을 지운다(게시 중이면 거부). */
    clearOwn(): Promise<import("./cross-pc-types").DriveStatus>;
    /** 모든 PC의 이어받기 기록(바뀌면 onPcsChanged). */
    claims(): Promise<import("./cross-pc-types").CrossPcClaim[]>;
    /** 이어받기 전에 이 PC에서 열릴 위치와 일회용 토큰. */
    resumePlan(hostId: string, sessionId: string): Promise<import("./cross-pc-types").ResumePlan>;
    /** 폴더를 직접 고른다(경로는 main이 갖는다). 취소하면 null. */
    chooseFolder(hostId: string, sessionId: string): Promise<import("./cross-pc-types").ResumePlan | null>;
    /** 계획의 토큰으로 이 PC에 새 세션을 연다. 실패하면 거부하고 기록을 남기지 않는다. */
    resume(token: string, agentKind: string): Promise<import("./cross-pc-types").ResumeResult>;
  };
  /** 하네스: 이 PC의 플러그인·MCP·스킬·도구·설정을 다른 PC와 비교하고 맞춘다. */
  harness: {
    state(): Promise<import("./harness/harness-view-types").HarnessState>;
    /** 올리기를 켜기 전에 보여 줄, 실제로 올라갈 내용. */
    preview(): Promise<import("./harness/harness-view-types").HarnessPublishPreview>;
    setPublish(enabled: boolean, removeFile: boolean): Promise<import("./harness/harness-view-types").HarnessState>;
    /** "builtin"(앱 기본 목록) 또는 PC의 hostId. */
    compare(source: string): Promise<import("./harness/harness-view-types").HarnessComparison>;
    /** 비교가 돌려준 지문과 항목 id만 보낸다. 명령은 main이 정한다. */
    apply(token: string, stepIds: string[]): Promise<import("./harness/harness-view-types").InstallRunResult>;
    cancel(): Promise<void>;
    onEvent(listener: (event: import("./harness/harness-view-types").HarnessEvent) => void): () => void;
    /** 내 문서 검색(qmd). 회사 PC와 구분을 정하지 않은 PC에서는 main이 설치를 거절한다. */
    qmd: {
      state(): Promise<import("./harness/qmd-types").QmdState>;
      /** 남은 단계를 이어 한다. 제외 결과를 확인했으면 그 지문을 함께 보낸다. */
      install(reviewToken: string | null): Promise<import("./harness/qmd-types").QmdState>;
      control(action: import("./harness/qmd-types").QmdControl): Promise<import("./harness/qmd-types").QmdState>;
      preview(action: import("./harness/qmd-types").QmdConfirmable): Promise<import("./harness/qmd-types").QmdPreview>;
      confirm(action: import("./harness/qmd-types").QmdConfirmable, token: string): Promise<import("./harness/qmd-types").QmdState>;
    };
  };
  /** 폴더별 팀 보드 — 세션과 사용자의 공개 게시판, 세션 간 send 기록. */
  board: {
    list(projectId: string): Promise<BoardMessage[]>;
    post(input: BoardPostInput): Promise<BoardMessage>;
    /** A new message, or one whose deliveries moved on — replace it by id. */
    onChange(listener: (message: BoardMessage) => void): () => void;
  };
  platform: NodeJS.Platform;
  clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
  projects: {
    list(): Promise<ProjectWorkspaceSnapshot>;
    addFolder(): Promise<ProjectFolderAddResult | null>;
    update(projectId: string, patch: ProjectMetadataPatch): Promise<SharedProject>;
    /** Folder drag-to-sort. Ids not listed keep their relative position after the listed ones. */
    reorder(orderedIds: string[]): Promise<ProjectWorkspaceSnapshot>;
    remove(projectId: string): Promise<ProjectWorkspaceSnapshot>;
    relink(projectId: string): Promise<SharedProject | null>;
    restoreBackup(): Promise<ProjectWorkspaceSnapshot>;
    reveal(projectId: string): Promise<void>;
    openInEditor(projectId: string): Promise<void>;
    openOnGitHub(projectId: string): Promise<void>;
    gitStatus(projectId: string): Promise<GitStatusResult>;
    gitDiff(projectId: string): Promise<GitDiffResult>;
  };
  workProjects: {
    list(): Promise<WorkProjectRegistryV1>;
    create(input: { name: string; category?: string }): Promise<WorkProjectRegistryV1>;
    update(workProjectId: string, patch: WorkProjectMetadataPatch): Promise<WorkProjectRegistryV1>;
    remove(workProjectId: string): Promise<WorkProjectRegistryV1>;
    /** Moves the folder here when it is already a member of another work project. */
    addMember(workProjectId: string, projectId: string, role: WorkProjectRole): Promise<WorkProjectRegistryV1>;
    removeMember(workProjectId: string, projectId: string): Promise<WorkProjectRegistryV1>;
    /** Work project drag-to-sort; unlisted ids keep their relative position after the listed ones. */
    reorder(orderedIds: string[]): Promise<WorkProjectRegistryV1>;
    /**
     * Opens the folder dialog (docs: Drive root, else the legacy Teams root; repo: dev root), registers the folder as a
     * project and adds it as a member in one step. Null when the user cancels the dialog.
     */
    addMemberFolder(workProjectId: string, role: WorkProjectRole): Promise<WorkProjectMemberFolderAddResult | null>;
    /**
     * Opens the folder dialog for a 참고 로컬 폴더 row and returns the chosen path without storing
     * it — the row is saved through `update` like any other metadata. Null when cancelled.
     */
    chooseLocalFolder(): Promise<string | null>;
    /** Opens a stored local folder in the file explorer; rejects a path the work project lacks. */
    revealLocalFolder(workProjectId: string, folderPath: string): Promise<void>;
    /** Opens the folder dialog and stores the choice; `clear` resets it. Null when cancelled. */
    chooseTeamsSyncRoot(): Promise<WorkProjectRegistryV1 | null>;
    clearTeamsSyncRoot(): Promise<WorkProjectRegistryV1>;
    /** 업무 프로젝트의 레포를 모두 fast-forward로 최신화한다(쿨다운 무시). 레포가 없으면 null. */
    syncRepos(workProjectId: string): Promise<WorkProjectRepoSync | null>;
    /** 네트워크 없이 마지막 최신화 기록. 레포가 없으면 null. */
    lastRepoSync(workProjectId: string): Promise<WorkProjectRepoSync | null>;
    /** 세션 시작 최신화에서 건너뛰거나 실패한 레포가 있을 때. 같은 내용은 10분에 한 번만 온다. */
    onRepoSyncNotice(listener: (notice: RepoSyncSessionNotice) => void): () => void;
  };
  /** 이 PC의 dev·data·work·drive 루트. 지정값은 settings.json `pcRoots`에 산다. */
  pcRoots: {
    get(): Promise<PcRootsInfo>;
    redetect(): Promise<PcRootsInfo>;
    /** 폴더 대화상자로 지정한다. 취소하면 null. */
    choose(key: PcRootKey): Promise<PcRootsInfo | null>;
    /** 지정을 지워 자동 탐지로 되돌린다. */
    clear(key: PcRootKey): Promise<PcRootsInfo>;
    /** 문서 루트의 종류(아이콘·이름)를 정한다. null이면 경로로 짐작한다. */
    setDriveKind(kind: DriveKind | null): Promise<PcRootsInfo>;
  };
  /** 설정 프로필 — 드라이브(`_config\multi-cli-work\profile.json`)에 두고 PC 사이에 손으로 옮긴다. */
  profile: {
    defaultPath(): Promise<string | null>;
    /** 저장 위치를 묻고 내보낸다. 취소하면 null. */
    export(): Promise<ProfileExportResult | null>;
    /** 파일을 고르고 바뀔 내용을 미리 본다. 취소하면 null. */
    preview(): Promise<ProfileImportPreview | null>;
    /** 마지막으로 미리 본 프로필을 병합한다. 지우는 것은 없다. */
    apply(): Promise<ProfileImportResult>;
  };
  /** Google Drive: 업무 프로젝트 ↔ 드라이브 최상위 폴더(이름이 같으면 연결). */
  drive: {
    overview(): Promise<DriveOverview>;
    status(workProjectId: string): Promise<DriveProjectStatus>;
    /** 같은 이름의 드라이브 폴더를 문서 폴더 멤버로 등록한다. */
    link(workProjectId: string): Promise<WorkProjectMemberFolderAddResult>;
    /** 드라이브에 폴더를 만들고(템플릿 선택) 문서 폴더 멤버로 등록한다. */
    createFolder(workProjectId: string, options: DriveCreateOptions): Promise<WorkProjectMemberFolderAddResult>;
    /** 업무 프로젝트가 없는 드라이브 폴더들로 업무 프로젝트를 만든다. 구분은 접두 코드로 정한다. */
    importFolders(names: string[]): Promise<WorkProjectRegistryV1>;
    /** 드라이브 밖 문서 폴더를 제안된 드라이브 폴더로 옮겨 단다. */
    migrateDocs(workProjectId: string, projectId: string): Promise<SharedProject>;
    /** 업무 프로젝트를 드라이브 폴더 이름에 맞추면 무엇이 바뀌는지 본다. 아무것도 쓰지 않는다. */
    alignPlan(choices: DriveAlignChoices): Promise<DriveAlignPlan>;
    /** 고른 업무 프로젝트의 이름·구분·폴더 경로를 드라이브에 맞춘다. 드라이브의 파일은 건드리지 않는다.
     *  설정·업무 프로젝트·폴더 목록이 함께 바뀌므로 끝나면(중간에 실패해도) 셋 다 다시 읽는다. */
    align(request: DriveAlignRequest): Promise<void>;
    /** 드라이브 폴더(또는 그 하위 폴더 하나)를 탐색기로 연다. */
    reveal(workProjectId: string, subfolder?: string): Promise<void>;
  };
  /**
   * 업무 프로젝트 자유 태그(`~/.multi-cli-work/project-tags.json`). `workProjects`와 별도 파일에
   * 사는 이유는 `src/shared/project-tags-types.ts` 상단 주석 참고.
   */
  projectTags: {
    list(): Promise<ProjectTagsV1>;
    /** 한 업무 프로젝트의 태그 목록을 통째로 덮어쓴다. 편집기가 칩을 커밋할 때 쓰는 그 형태다. */
    set(workProjectId: string, tags: string[]): Promise<ProjectTagsV1>;
  };
  /**
   * ws-root 워크스페이스 루트(`~/.multi-cli-work/workspace.json`). 등록된 루트가 없으면 스냅샷은
   * 비어 있고, 사이드바는 이 기능이 없던 때와 똑같이 그려진다.
   */
  workspace: {
    list(): Promise<WorkspaceSnapshot>;
    /** 폴더 대화상자를 열어 루트를 등록하고 곧바로 동기화한다. 취소하면 null. */
    add(): Promise<WorkspaceMutationResult | null>;
    /** 목록에서만 뺀다 — 디스크의 폴더도, 이미 만들어진 업무 프로젝트도 지우지 않는다. */
    remove(rootPath: string): Promise<WorkspaceMutationResult>;
    /** 셸을 다시 훑어 업무 프로젝트의 소속 폴더를 맞춘다. 수동 항목은 건드리지 않는다. */
    sync(): Promise<WorkspaceMutationResult>;
    /**
     * main이 워크스페이스 동기화로 업무 프로젝트·태그를 다시 썼다는 알림. 설정 창의 버튼뿐 아니라
     * 시작 시 백그라운드 동기화도 이걸 쏘므로, 받은 쪽은 세 목록을 다시 읽으면 된다.
     */
    onChange(listener: () => void): () => void;
  };
  /** 에이전트나 git이 만든 워크트리를 보여 주는 데 쓴다. 앱에서 만들거나 지우지 않는다. */
  worktrees: {
    list(): Promise<SharedWorktree[]>;
    sync(): Promise<WorktreeWorkspaceSnapshot>;
    reveal(worktreeId: string): Promise<void>;
    openInEditor(worktreeId: string): Promise<void>;
    gitStatus(worktreeId: string): Promise<GitStatusResult>;
    gitDiff(worktreeId: string): Promise<GitDiffResult>;
  };
  providers: {
    availability(): Promise<ProviderAvailability>;
  };
  agents: {
    list(): Promise<AgentsSnapshot>;
    /** Opens `agents.json` in the user's editor, writing a worked example first if it has none. */
    edit(): Promise<void>;
  };
  files: {
    /**
     * Absolute path of a file dragged in from the OS, or "" for a File with no backing path.
     * Synchronous — it never leaves the preload process.
     */
    pathFor(file: File): string;
  };
  workspaceFiles: {
    listDirectory(target: FileExplorerTarget, relativePath: string): Promise<FileTreeEntry[]>;
    search(target: FileExplorerTarget, query: string): Promise<FileTreeEntry[]>;
    readFile(target: FileExplorerTarget, relativePath: string): Promise<WorkspaceFileContent>;
    writeFile(
      target: FileExplorerTarget,
      relativePath: string,
      content: string,
      options?: WorkspaceFileWriteOptions,
    ): Promise<WorkspaceFileWriteResult | void>;
    /** Opens a file with its OS-associated program; run-confirm extensions need `confirmedRun: true`. */
    openEntry(target: FileExplorerTarget, relativePath: string, options: { confirmedRun: boolean }): Promise<void>;
    /** Absolute on-disk path of a file or folder, for "copy path" and for the OS shell. */
    absolutePath(target: FileExplorerTarget, relativePath: string): Promise<string>;
    /** Shows the entry selected in the OS file manager. */
    reveal(target: FileExplorerTarget, relativePath: string): Promise<void>;
    /** Opens in VS Code, at a line and column when given (both 1-based). */
    openInEditor(target: FileExplorerTarget, relativePath: string, position?: { line: number; column: number }): Promise<void>;
    /** A path a session printed, as a file under its own folder or worktree — null when it is not one. */
    resolveTerminalPath(sessionId: string, raw: string): Promise<{ target: FileExplorerTarget; relativePath: string } | null>;
    resolvePrintedPath(sessionId: string, raw: string): Promise<import("./terminal-path-types").TerminalPathEntry | null>;
    openPrintedPath(sessionId: string, raw: string): Promise<void>;
    /** Creates an empty file or folder, resolving to the new entry's relative path. */
    create(
      target: FileExplorerTarget,
      parentRelativePath: string,
      name: string,
      kind: "file" | "directory",
    ): Promise<string>;
    /** Renames in place, resolving to the new relative path. */
    rename(target: FileExplorerTarget, relativePath: string, name: string): Promise<string>;
    /** Copies the entry next to itself, resolving to the copy's relative path. */
    duplicate(target: FileExplorerTarget, relativePath: string): Promise<string>;
    /** Moves the entry to the OS recycle bin — never an unrecoverable delete. */
    trash(target: FileExplorerTarget, relativePath: string): Promise<void>;
    /** Files an agent edited in this target since the last clear, plus the "changed since" cutoff. */
    changedPaths(target: FileExplorerTarget): Promise<WorkspaceChangedPaths>;
    /** "변경 표시 지우기" — clears this target's highlights and resets its baseline to now. */
    clearChanges(target: FileExplorerTarget): Promise<void>;
  };
  git: {
    panelData(target: FileExplorerTarget): Promise<GitPanelData>;
    checkout(target: FileExplorerTarget, branch: string): Promise<void>;
    createBranch(target: FileExplorerTarget, branch: string): Promise<void>;
    /** Commits exactly the checked files; untracked ones are staged first. */
    commit(target: FileExplorerTarget, request: GitCommitRequest): Promise<void>;
    /** Publishes with `-u origin <branch>` when the branch has no upstream yet. */
    push(target: FileExplorerTarget): Promise<void>;
    fetch(target: FileExplorerTarget): Promise<void>;
    /** Fast-forward only — diverged branches are the terminal's job, not this button's. */
    pull(target: FileExplorerTarget): Promise<void>;
    /** What the pane header's pull button would bring in. Reads local refs only; null when there is nothing to offer. */
    basePullTarget(target: FileExplorerTarget): Promise<BasePullTarget | null>;
    /** Brings the remote's latest dev/main into the checked-out branch. Refusals and failures come back as a result. */
    pullBase(target: FileExplorerTarget): Promise<BasePullResult>;
    /** HEAD-side file content for the diff pane; the working-tree side comes from workspaceFiles. */
    fileOriginal(target: FileExplorerTarget, relativePath: string): Promise<GitFileOriginal>;
  };
  github: {
    remotes(projectId: string): Promise<GitHubRemote[]>;
    status(projectId: string, remoteName: string): Promise<GitHubIntegrationStatus>;
    authenticate(projectId: string, remoteName: string): Promise<TerminalSessionView>;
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
  };
  gitGraph: {
    /** 작업 폴더가 있는 Git 저장소인지. 패인 머리줄이 버튼을 보일지 정한다. */
    available(target: FileExplorerTarget): Promise<boolean>;
    /** 이 저장소의 Git Graph 창을 연다. 저장소마다 창은 하나라, 이미 있으면 그 창이 앞으로 나온다. */
    open(target: FileExplorerTarget): Promise<void>;
  };
  htmlPreview: {
    /** Renders the file as a browser page over the main area, resolving relative resources. */
    open(viewId: string, target: FileExplorerTarget, relativePath: string, bounds: HtmlPreviewBounds): Promise<void>;
    /** Keeps the embedded view aligned with the renderer's placeholder rect. */
    setBounds(viewId: string, bounds: HtmlPreviewBounds): Promise<void>;
    /** Re-loads the page from disk (after the source was edited and saved, or a manual refresh). */
    reload(viewId: string): Promise<void>;
    /** Disposes the embedded view when the user toggles to source or leaves the file. */
    close(viewId: string): Promise<void>;
  };
  shell: {
    /** http(s) only — the main process rejects any other scheme. */
    openExternal(url: string): Promise<void>;
  };
  attention: {
    /** The sessions currently waiting for the user off screen, and what each waits for. */
    state(): Promise<Record<string, SessionAttention>>;
    onEvent(listener: (unread: Record<string, SessionAttention>) => void): () => void;
  };
  navigation: {
    /** Selects and reveals the session that originated an operating-system notification. */
    onSessionRequested(listener: (sessionId: string) => void): () => void;
    /** 비서 우편 알림을 눌렀다. 홈에서 그 우편을 연다. */
    onAssistantMailRequested(listener: (file: string) => void): () => void;
    /** A remote screen asked to hide or show a session; the shelves live here, so this window moves it. */
    onShelfMoveRequested(listener: (sessionId: string, shelf: RemoteShelf) => void): () => void;
  };
  /** The native window actions the app's own title bar has to perform on the user's behalf. */
  window: {
    minimize(): Promise<void>;
    /** Maximizes or restores, whichever the current state calls for. */
    toggleMaximize(): Promise<void>;
    /** Keeps the app's close semantics — the window hides to the tray rather than quitting. */
    close(): Promise<void>;
    state(): Promise<WindowChromeState>;
    toggleFullScreen(): Promise<void>;
    toggleDevTools(): Promise<void>;
    reload(): Promise<void>;
    zoom(action: WindowZoomAction): Promise<void>;
    /** 파일▸종료: asks to stop every running session first. */
    quit(): Promise<void>;
    /** Fires for state the renderer did not cause — double-click drag, Win+Up, a tiling WM. */
    onStateChange(listener: (state: WindowChromeState) => void): () => void;
  };
  terminals: {
    fork(input: ForkTerminalInput): Promise<TerminalSessionView>;
    list(): Promise<TerminalSessionView[]>;
    state(): Promise<AppStateSnapshot>;
    create(input: CreateTerminalInput): Promise<TerminalSessionView>;
    createTool(input: CreateToolTerminalInput): Promise<TerminalSessionView>;
    /**
     * The size carries the pane the terminal is about to fill. A session resumed lazily by this
     * attach gets its PTY at that size, so the replay is written at the width it is read at instead
     * of at an 80x24 default the later fit cannot fully undo.
     */
    attach(sessionId: string, size?: { cols: number; rows: number }): Promise<TerminalAttachResult>;
    /** Re-reads replay and status without resuming or replacing the underlying process. */
    refresh(sessionId: string): Promise<TerminalAttachResult>;
    write(sessionId: string, data: string): Promise<void>;
    resize(sessionId: string, cols: number, rows: number): Promise<void>;
    /** Requests a redraw without reclaiming a remote device's size. */
    repaint(sessionId: string): Promise<void>;
    stop(sessionId: string): Promise<void>;
    resume(input: ResumeTerminalInput): Promise<TerminalSessionView>;
    remove(sessionId: string): Promise<void>;
    rename(sessionId: string, name: string | null): Promise<TerminalSessionView>;
    /** Saves the scrollback as plain text where the user picks. Resolves to the path, or null if cancelled. */
    exportLog(sessionId: string, fileLabel: string): Promise<string | null>;
    /** Opens the session's working folder in the OS file manager. */
    reveal(sessionId: string): Promise<void>;
    select(projectId: string | null, sessionId: string | null): Promise<AppStateSnapshot>;
    /** Which sessions fill the grid panes on the current page; an empty array collapses the grid. */
    setVisibleSessions(sessionIds: readonly string[]): Promise<AppStateSnapshot>;
    /** Transient foreground exposure, independent of the persisted layout and desktop badge policy. */
    setExposedSessions(sessionIds: readonly string[]): Promise<void>;
    /** The saved arrangements — each folder's grid and the curated workspaces. */
    setSlotViews(input: SlotViewsInput): Promise<AppStateSnapshot>;
    /** 세션에 "이어서"·"끝" 표시를 달거나(null이면 지운다) 바꾼다. */
    setFollowUp(input: SetFollowUpInput): Promise<TerminalSessionView>;
    onEvent(listener: (event: TerminalEvent) => void): () => void;
    /** 지금 원격 기기가 크기를 가진 세션들. */
    sizeOwners(): Promise<TerminalSizeOwner[]>;
    /** 크기 주인이 바뀌었다. */
    onSizeOwner(listener: (owner: TerminalSizeOwner) => void): () => void;
    /** 원격 기기가 가진 크기를 이 PC 패인 크기로 되찾는다. */
    reclaimSize(sessionId: string): Promise<void>;
    /** 지금 진행률이나 상태 칩을 보이는 세션들. */
    indicators(): Promise<SessionIndicatorsUpdate[]>;
    /** 한 세션의 진행률·칩이 바뀌었다. */
    onIndicators(listener: (update: SessionIndicatorsUpdate) => void): () => void;
  };
  linear: {
    status(): Promise<LinearKeyStatus>;
    /** 저장 전에 Linear가 키를 받아주는지 확인한다 — 거절되면 저장하지 않고 거부한다. */
    setKey(key: string): Promise<LinearKeyStatus>;
    clearKey(): Promise<LinearKeyStatus>;
    /**
     * 홈 흐름 보기: 폴더들이 속한 PRJ의 열린 이슈 수와 상위 이슈. 키가 없으면 Linear에 묻지 않고
     * `configured: false`다. 같은 PRJ는 5분 동안 캐시에서 답한다.
     */
    flowSummary(projectIds: string[]): Promise<LinearFlowSummary>;
  };
  remote: {
    status(): Promise<RemoteAccessStatus>;
    issuePairingCode(): Promise<RemotePairingCode>;
    listDevices(): Promise<RemoteDeviceInfo[]>;
    revokeDevice(deviceId: string): Promise<void>;
    /** 원격 화면이 이 창과 맞추는 테마와 세션 이름. 바뀔 때마다 보낸다. */
    publishMirror(mirror: RemoteMirror): Promise<void>;
  };
  /** 이 PC가 클라이언트로서 등록해 둔 다른 PC. 토큰은 main에만 있다. */
  remoteHosts: {
    list(): Promise<RemoteHostView[]>;
    add(input: RemoteHostAddInput): Promise<RemoteHostView>;
    remove(hostId: string): Promise<void>;
    /** 그 PC의 세션 화면을 별도 창으로 연다. */
    open(hostId: string): Promise<void>;
    /** 그 PC의 세션이 사람을 기다릴 때 이 PC에 알림을 띄울지. */
    setNotify(hostId: string, notify: boolean): Promise<void>;
    onChanged(listener: (hosts: RemoteHostView[]) => void): () => void;
  };
  settings: {
    get(): Promise<AppSettings>;
    update(patch: AppSettingsPatch): Promise<AppSettings>;
    /** 모든 저장이 모든 창으로 온다 — 다이얼로그와 앱 셸이 이 이벤트로 동기화된다. */
    onChange(listener: (settings: AppSettings) => void): () => void;
  };
  updates: {
    appVersion(): Promise<string>;
    status(): Promise<UpdaterStatus>;
    check(): Promise<void>;
    install(): Promise<void>;
    openReleases(): Promise<void>;
    openRepository(): Promise<void>;
    onEvent(listener: (status: UpdaterStatus) => void): () => void;
  };
}
