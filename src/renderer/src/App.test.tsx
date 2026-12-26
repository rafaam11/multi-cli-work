import type { AgentView } from "@shared/agent-types";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AppStateSnapshot } from "@shared/app-state-types";
import type { MultiCliWorkApi, ProjectWorkspaceSnapshot, SetFollowUpInput, TerminalSessionView, WindowChromeState } from "@shared/api-types";
import type { FileTreeEntry } from "@shared/file-explorer-types";
import type { SharedProject } from "@shared/project-types";
import type { WorkProject, WorkProjectRegistryV1 } from "@shared/work-project-types";
import type { ProjectTagsV1 } from "@shared/project-tags-types";
import type { WorkspaceSnapshot } from "@shared/workspace-types";
import type { SharedWorktree } from "@shared/worktree-types";
import type { TerminalEvent } from "@shared/terminal-types";
import { emptyLocalHandoffSnapshot } from "@shared/handoff-types";
import { emptyDriveStatus } from "@shared/cross-pc-types";
import { EMPTY_ASSISTANT_SNAPSHOT } from "@shared/assistant-types";
import { EMPTY_DUET_SNAPSHOT } from "@shared/duet-types";
import { DEFAULT_SETTINGS, mergeSettingsPatch, type AppSettings, type AppSettingsPatch } from "@shared/settings-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { SESSION_DRAG_TYPE } from "./session-drag";

const terminalHarness = vi.hoisted(() => ({
  instances: [] as Array<{
    cols: number;
    rows: number;
    options: { cursorBlink?: boolean; cursorStyle?: string };
    write: ReturnType<typeof vi.fn>;
    paste: ReturnType<typeof vi.fn>;
    selectAll: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    emitInput(data: string): void;
    emitKey(event: Partial<KeyboardEvent>): boolean;
    selection: string;
  }>,
  fit: vi.fn(),
  resizeObservers: [] as ResizeObserverCallback[],
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class TerminalMock {
    cols = 96;
    rows = 28;
    write = vi.fn((_data: string, callback?: () => void) => callback?.());
    paste = vi.fn();
    selectAll = vi.fn();
    clear = vi.fn();
    selection = "";
    readonly options: { cursorBlink?: boolean; cursorStyle?: string };
    private readonly inputListeners = new Set<(data: string) => void>();
    private keyHandler: ((event: KeyboardEvent) => boolean) | null = null;

    constructor(options: { cursorBlink?: boolean; cursorStyle?: string }) {
      this.options = options;
      terminalHarness.instances.push(this);
    }

    loadAddon() {}
    open() {}
    focus() {}
    dispose = vi.fn();

    onData(listener: (data: string) => void) {
      this.inputListeners.add(listener);
      return { dispose: () => this.inputListeners.delete(listener) };
    }

    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.keyHandler = handler;
    }

    registerLinkProvider() {
      return { dispose: () => undefined };
    }

    getSelection() {
      return this.selection;
    }

    emitInput(data: string) {
      for (const listener of this.inputListeners) listener(data);
    }

    emitKey(event: Partial<KeyboardEvent>) {
      const merged = { preventDefault: () => {}, ...event } as KeyboardEvent;
      return this.keyHandler?.(merged) ?? true;
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class FitAddonMock {
    fit = terminalHarness.fit;
    proposeDimensions() { return { cols: 96, rows: 28 }; }
    dispose() {}
  },
}));

/**
 * What every attach carries: the pane the terminal just fitted itself to. A session the main process
 * resumes lazily on attach gets its process at this size, so the replay is written at the width it
 * will be read at. These are the mocked xterm's own dimensions.
 */
const PANE_SIZE = { cols: 96, rows: 28 };

const atlas: SharedProject = {
  id: "project-atlas",
  rootPath: "C:\\work\\atlas",
  displayName: "Atlas",
  sources: ["manual", "codex"],
  providerRefs: { claude: [], codex: ["codex:atlas"] },
  status: "진행중",
  memo: "",
  tracks: [],
  hidden: false,
  order: 0,
  createdAt: "2026-07-11T00:00:00.000Z",
  updatedAt: "2026-07-11T01:00:00.000Z",
};

const dashboard: SharedProject = {
  ...atlas,
  id: "project-dashboard",
  rootPath: "C:\\work\\dashboard",
  displayName: "Dashboard",
  providerRefs: { claude: ["dashboard"], codex: [] },
  order: 1,
};

const powershellSession: TerminalSessionView = {
  id: "session-pwsh",
  projectId: atlas.id,
  tool: null,
  title: null,
  name: null,
  kind: "powershell",
  cwd: atlas.rootPath,
  providerConversationId: null,
  interruptedByShutdown: false,
  status: "idle",
  pid: 4100,
  exitCode: null,
  createdAt: "2026-07-11T01:00:00.000Z",
  updatedAt: "2026-07-11T01:00:00.000Z",
};

const toolSession: TerminalSessionView = {
  ...powershellSession,
  id: "session-tool",
  projectId: null,
  tool: "claude-update",
  cwd: "C:\\Users\\me",
  createdAt: "2026-07-11T05:00:00.000Z",
  updatedAt: "2026-07-11T05:00:00.000Z",
};

const claudeSession: TerminalSessionView = {
  ...powershellSession,
  id: "session-claude",
  kind: "claude",
  providerConversationId: "claude-conversation",
  status: "exited",
  pid: null,
  exitCode: 0,
  createdAt: "2026-07-11T02:00:00.000Z",
  updatedAt: "2026-07-11T02:30:00.000Z",
};

const codexSession: TerminalSessionView = {
  ...powershellSession,
  id: "session-codex",
  kind: "codex",
  createdAt: "2026-07-11T04:00:00.000Z",
  updatedAt: "2026-07-11T04:00:00.000Z",
};

/** A session left behind by an agent the user has since removed from `agents.json`. */
const removedAgentSession: TerminalSessionView = {
  ...powershellSession,
  id: "session-opencode",
  kind: "opencode",
  title: null,
  name: null,
  status: "exited",
  pid: null,
  createdAt: "2026-07-11T03:00:00.000Z",
  updatedAt: "2026-07-11T03:00:00.000Z",
};

/**
 * ws-root 워크스페이스 픽스처. 채널 한 겹은 트리의 맨 위 층이라 "채널 + 프로젝트" 두 층을 한꺼번에
 * 다루는 테스트가 여러 describe에 걸쳐 있으므로, 픽스처는 파일 맨 위에 둔다.
 */
// 3형제 배치: work·dev 는 드라이브 직하위 형제 폴더다.
const WS_ROOT = "C:" + String.fromCharCode(92) + "work";
const DEV_ROOT = "C:" + String.fromCharCode(92) + "dev";
const join = (...parts: string[]) => parts.join(String.fromCharCode(92));
const shellInfo = (channel: string, name: string, title: string, repos: string[] = []) => ({
  root: WS_ROOT,
  ref: channel + "/" + name,
  channel,
  groupLabel: channel.startsWith("O") ? "용역" : "개인",
  topics: [],
  shell: name,
  title,
  status: "active",
  mode: null,
  archived: false,
  path: join(WS_ROOT, channel, name),
  repos,
  externalPaths: [],
  data: [],
  drivePath: null,
  wikiPath: null,
});
const VSP = shellInfo("O_SMCH", "24_SMCH_VSP-1", "가상수술계획", ["VSP_FastAPI"]);
const CAREER = shellInfo("P_Personal", "26_Personal_Career-1", "진로");
const workspaceSnapshot = (
  shells: Array<ReturnType<typeof shellInfo>>,
  links: Array<{ workProjectId: string; channel: string; shell: string }>,
): WorkspaceSnapshot => ({
  registry: {
    schemaVersion: 1,
    updatedAt: "2026-08-30T00:00:00.000Z",
    roots: [{ work: WS_ROOT, dev: DEV_ROOT, data: join(WS_ROOT, "data"), label: "work-root" }],
    shellLinks: links.map((link) => ({ ...link, root: WS_ROOT })),
  },
  shells,
  repoOwners: Object.fromEntries(
    shells.flatMap((entry) =>
      entry.repos.map((repo) => [join(DEV_ROOT, repo).toLowerCase(), entry.ref] as const),
    ),
  ),
  warnings: [],
});

function registry(projects: SharedProject[] = [atlas]): ProjectWorkspaceSnapshot {
  return {
    source: "primary",
    writable: true,
    missingRootProjectIds: [],
    registry: {
      schemaVersion: 1,
      updatedAt: "2026-07-11T03:00:00.000Z",
      projects: Object.fromEntries(projects.map((project) => [project.id, project])),
    },
  };
}

/** The three built-ins, with Codex missing from PATH. */
function agentFixture(id: string, label: string, available: boolean): AgentView {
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
    available,
  };
}

const agentFixtures: AgentView[] = [
  agentFixture("powershell", "PowerShell", true),
  agentFixture("claude", "Claude Code", true),
  { ...agentFixture("codex", "Codex", false), shiftEnter: "alt-enter" },
];

/** An explorer row opens with the OS by default; the in-app viewer is behind its context menu. */
async function openFileInApp(name: string) {
  fireEvent.contextMenu(await screen.findByRole("button", { name }), { clientX: 12, clientY: 20 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "앱에서 열기" }));
}

function createApi(options?: {
  projects?: SharedProject[];
  sessions?: TerminalSessionView[];
  worktrees?: SharedWorktree[];
  warning?: string;
  source?: ProjectWorkspaceSnapshot["source"];
  writable?: boolean;
  missingRootProjectIds?: string[];
  workProjects?: WorkProject[];
  /** 업무 프로젝트 자유 태그. 기본값은 빈 레지스트리 — 이 기능이 없던 때와 같은 화면이다. */
  projectTags?: Record<string, string[]>;
  /** ws-root 워크스페이스. 기본값은 "루트 미등록" — 이 기능이 없던 때와 같은 화면이다. */
  workspace?: WorkspaceSnapshot;
  selection?: Pick<AppStateSnapshot["state"], "selectedProjectId" | "selectedSessionId">;
  /** Arrangements a previous run left on disk, as main would hand them back on startup. */
  savedViews?: Pick<AppStateSnapshot["state"], "folderViews" | "workspace" | "hiddenPanes">;
}) {
  const listeners = new Set<(event: TerminalEvent) => void>();
  const attentionListeners = new Set<(unread: Record<string, "input" | "approval">) => void>();
  const navigationListeners = new Set<(sessionId: string) => void>();
  const assistantMailListeners = new Set<(file: string) => void>();
  const shelfMoveListeners = new Set<(sessionId: string, shelf: "active" | "hidden") => void>();
  const windowStateListeners = new Set<(state: WindowChromeState) => void>();
  const workspaceListeners = new Set<() => void>();
  const projects = options?.projects ?? [atlas];
  const sessions = options?.sessions ?? [powershellSession, claudeSession];
  const snapshot = {
    ...registry(projects),
    source: options?.source ?? "primary",
    writable: options?.writable ?? true,
    warning: options?.warning,
    missingRootProjectIds: options?.missingRootProjectIds ?? [],
  };
  const created: TerminalSessionView = {
    ...powershellSession,
    id: "session-new",
    status: "starting",
    pid: 4200,
    createdAt: "2026-07-11T04:00:00.000Z",
    updatedAt: "2026-07-11T04:00:00.000Z",
  };
  let resumedSession: TerminalSessionView | null = null;
  const appState: AppStateSnapshot = {
    source: "primary",
    writable: true,
    state: {
      schemaVersion: 1,
      updatedAt: "2026-07-11T04:00:00.000Z",
      selectedProjectId: options?.selection?.selectedProjectId ?? atlas.id,
      selectedSessionId: options?.selection?.selectedSessionId ?? sessions[0]?.id ?? null,
      sessions: {},
      ...options?.savedViews,
    },
  };

  const settingsListeners = new Set<(settings: AppSettings) => void>();

  const workProjectRegistry: WorkProjectRegistryV1 = {
    schemaVersion: 1,
    updatedAt: "2026-07-11T04:00:00.000Z",
    teamsSyncRoot: null,
    workProjects: Object.fromEntries(
      (options?.workProjects ?? []).map((workProject) => [workProject.id, workProject]),
    ),
  };
  let projectTagsRegistry: ProjectTagsV1 = {
    schemaVersion: 1,
    updatedAt: "2026-07-11T04:00:00.000Z",
    tags: { ...(options?.projectTags ?? {}) },
  };
  const workspaceSnapshot: WorkspaceSnapshot = options?.workspace ?? {
    registry: { schemaVersion: 1, updatedAt: "2026-08-30T00:00:00.000Z", roots: [], shellLinks: [] },
    shells: [],
    repoOwners: {},
    warnings: [],
  };
  const noRoots = { dev: null, data: null, work: null, drive: null };
  const pcRootsInfo = {
    configured: noRoots,
    detected: noRoots,
    effective: noRoots,
    driveKind: { configured: null, effective: "folder" as const },
    home: "C:/Users/test",
  };
  const api: MultiCliWorkApi = {
    activity: { list: vi.fn(async () => []) },
    workbench: { state: vi.fn(), savePrompt: vi.fn(), removePrompt: vi.fn(), saveDraft: vi.fn(), importPrompts: vi.fn(), exportPrompts: vi.fn(), saveLaunchProfile: vi.fn(), removeLaunchProfile: vi.fn(), setDefaultLaunchProfile: vi.fn(), saveView: vi.fn(), removeView: vi.fn() },
    deliveries: { list: vi.fn(async () => []), send: vi.fn(), edit: vi.fn(), drop: vi.fn(), sendNow: vi.fn(), sendAll: vi.fn(async () => []), move: vi.fn() },
    platform: "win32",
    projects: {
      list: vi.fn().mockResolvedValue(snapshot),
      addFolder: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
      reorder: vi.fn().mockResolvedValue(registry(projects)),
      remove: vi.fn().mockImplementation(async (projectId: string) => registry(projects.filter((project) => project.id !== projectId))),
      relink: vi.fn().mockResolvedValue(null),
      restoreBackup: vi.fn().mockResolvedValue(registry(projects)),
      reveal: vi.fn().mockResolvedValue(undefined),
      openInEditor: vi.fn().mockResolvedValue(undefined),
      openOnGitHub: vi.fn().mockResolvedValue(undefined),
      gitStatus: vi.fn().mockResolvedValue({ isRepo: true, branch: "main", changedFileCount: 0 }),
      gitDiff: vi.fn().mockResolvedValue({ isRepo: true, diff: "", untracked: [], truncated: false }),
    },
    workProjects: {
      list: vi.fn().mockResolvedValue(workProjectRegistry),
      create: vi.fn().mockResolvedValue(workProjectRegistry),
      update: vi.fn().mockResolvedValue(workProjectRegistry),
      remove: vi.fn().mockResolvedValue(workProjectRegistry),
      addMember: vi.fn().mockResolvedValue(workProjectRegistry),
      removeMember: vi.fn().mockResolvedValue(workProjectRegistry),
      reorder: vi.fn().mockResolvedValue(workProjectRegistry),
      addMemberFolder: vi.fn().mockResolvedValue(null),
      chooseLocalFolder: vi.fn().mockResolvedValue(null),
      revealLocalFolder: vi.fn().mockResolvedValue(undefined),
      chooseTeamsSyncRoot: vi.fn().mockResolvedValue(null),
      clearTeamsSyncRoot: vi.fn().mockResolvedValue(workProjectRegistry),
      syncRepos: vi.fn().mockResolvedValue(null),
      lastRepoSync: vi.fn().mockResolvedValue(null),
      onRepoSyncNotice: vi.fn(() => () => undefined),
    },
    pcRoots: {
      get: vi.fn().mockResolvedValue(pcRootsInfo),
      redetect: vi.fn().mockResolvedValue(pcRootsInfo),
      choose: vi.fn().mockResolvedValue(null),
      clear: vi.fn().mockResolvedValue(pcRootsInfo),
      setDriveKind: vi.fn().mockResolvedValue(pcRootsInfo),
    },
    profile: {
      defaultPath: vi.fn().mockResolvedValue(null),
      export: vi.fn().mockResolvedValue(null),
      preview: vi.fn().mockResolvedValue(null),
      apply: vi.fn(),
    },
    drive: {
      overview: vi.fn().mockResolvedValue({ root: null, available: false, folders: [] }),
      alignPlan: vi.fn().mockResolvedValue({ root: null, available: false, projects: [], folders: [], categories: [] }),
      align: vi.fn().mockResolvedValue(undefined),
      status: vi.fn().mockResolvedValue({ root: null, folderPath: null, exists: false, subfolders: [], linkedProjectId: null, legacyDocs: [] }),
      link: vi.fn(),
      createFolder: vi.fn(),
      importFolders: vi.fn().mockResolvedValue(workProjectRegistry),
      migrateDocs: vi.fn(),
      reveal: vi.fn().mockResolvedValue(undefined),
    },
    projectTags: {
      list: vi.fn().mockImplementation(async () => projectTagsRegistry),
      set: vi.fn().mockImplementation(async (workProjectId: string, tags: string[]) => {
        projectTagsRegistry = { ...projectTagsRegistry, tags: { ...projectTagsRegistry.tags, [workProjectId]: tags } };
        return projectTagsRegistry;
      }),
    },
    workspace: {
      list: vi.fn().mockResolvedValue(workspaceSnapshot),
      add: vi.fn().mockResolvedValue(null),
      remove: vi.fn().mockResolvedValue({ workspace: workspaceSnapshot, workProjects: workProjectRegistry }),
      sync: vi.fn().mockResolvedValue({ workspace: workspaceSnapshot, workProjects: workProjectRegistry }),
      onChange: vi.fn((listener: () => void) => {
        workspaceListeners.add(listener);
        return () => workspaceListeners.delete(listener);
      }),
    },
    linear: {
      status: vi.fn().mockResolvedValue({ configured: false, encryptionAvailable: true, lastError: null }),
      setKey: vi.fn().mockResolvedValue({ configured: true, encryptionAvailable: true, lastError: null }),
      clearKey: vi.fn().mockResolvedValue({ configured: false, encryptionAvailable: true, lastError: null }),
      flowSummary: vi.fn().mockResolvedValue({ configured: false, lastError: null, prjKeyByProject: {}, projects: [] }),
    },
    remote: {
      status: vi.fn().mockResolvedValue({ state: "off", url: null, port: 47821, message: null }),
      issuePairingCode: vi.fn(),
      listDevices: vi.fn().mockResolvedValue([]),
      revokeDevice: vi.fn().mockResolvedValue(undefined),
      publishMirror: vi.fn().mockResolvedValue(undefined),
    },
    remoteHosts: {
      list: vi.fn().mockResolvedValue([]),
      add: vi.fn(),
      remove: vi.fn().mockResolvedValue(undefined),
      open: vi.fn().mockResolvedValue(undefined),
      setNotify: vi.fn().mockResolvedValue(undefined),
      onChanged: vi.fn(() => () => undefined),
    },
    usage: {
      history: vi.fn(async () => ({ samples: [] })),
      state: vi.fn().mockResolvedValue({ claude: null, codex: null }),
      refresh: vi.fn().mockResolvedValue({ snapshot: { claude: null, codex: null, agy: null }, issues: {} }),
      onChange: vi.fn(() => () => undefined),
    },
    duet: {
      snapshot: vi.fn(async () => EMPTY_DUET_SNAPSHOT),
      refresh: vi.fn(async () => EMPTY_DUET_SNAPSHOT),
      onChanged: vi.fn(() => () => undefined),
    },
    assistants: {
      snapshot: vi.fn(async () => EMPTY_ASSISTANT_SNAPSHOT),
      refresh: vi.fn(async () => EMPTY_ASSISTANT_SNAPSHOT),
      prompt: vi.fn(async () => ""),
      open: vi.fn(async () => undefined),
      send: vi.fn(async () => ({ group: "20261216-153012", results: [] })),
      chooseFolder: vi.fn(async () => undefined),
      clearFolder: vi.fn(async () => undefined),
      onChanged: vi.fn(() => () => undefined),
    },
    systemMap: { read: vi.fn(async () => ({ state: "missing" as const, nodes: [] })), open: vi.fn(async () => undefined) },
    remoteControl: {
      snapshot: vi.fn(async () => ({ servers: [] })),
      onChanged: vi.fn(() => () => undefined),
    },
    harness: {
      state: vi.fn(async () => ({ driveReady: false, location: null, publish: false, publishPaused: false, publishError: null, pcs: [], running: false })),
      preview: vi.fn(async () => ({ files: [], skipped: [] })),
      setPublish: vi.fn(async () => ({ driveReady: false, location: null, publish: false, publishPaused: false, publishError: null, pcs: [], running: false })),
      compare: vi.fn(async () => ({ token: "", source: "builtin", steps: [], onlyHere: [], skipped: [] })),
      apply: vi.fn(async () => ({ results: [], verify: [], cancelled: false })),
      cancel: vi.fn(async () => undefined),
      onEvent: vi.fn(() => () => undefined),
      qmd: { state: vi.fn(), install: vi.fn(), control: vi.fn(), preview: vi.fn(), confirm: vi.fn() },
    },
    handoff: {
      local: vi.fn(async () => emptyLocalHandoffSnapshot()),
      onChanged: vi.fn(() => () => undefined),
      driveStatus: vi.fn(async () => emptyDriveStatus()),
      onDriveStatusChanged: vi.fn(() => () => undefined),
      listPcs: vi.fn(async () => []),
      onPcsChanged: vi.fn(() => () => undefined),
      read: vi.fn(async () => null),
      clearOwn: vi.fn(async () => emptyDriveStatus()),
      claims: vi.fn(async () => []),
      resumePlan: vi.fn(async () => ({ state: "not-arrived" as const })),
      chooseFolder: vi.fn(async () => null),
      resume: vi.fn(async () => ({ sessionId: "resumed", sync: { state: "unknown" as const } })),
    },
    board: {
      list: vi.fn().mockResolvedValue([]),
      post: vi.fn(),
      onChange: vi.fn(() => () => undefined),
    },
    worktrees: {
      list: vi.fn().mockResolvedValue(options?.worktrees ?? []),
      sync: vi.fn().mockResolvedValue({
        workspaces: [
          ...projects.map((project) => ({ workspaceKey: `project:${project.id}:main`, kind: "main" as const, projectId: project.id, worktreeId: null, path: project.rootPath, branch: "main", head: "0123456789abcdef", changedFileCount: 0, availability: "available" as const, lockedReason: null, prunableReason: null })),
          ...(options?.worktrees ?? []).map((worktree) => ({ workspaceKey: `worktree:${worktree.id}`, kind: "worktree" as const, projectId: worktree.projectId, worktreeId: worktree.id, path: worktree.path, branch: worktree.branch, head: "0123456789abcdef", changedFileCount: 0, availability: "available" as const, lockedReason: null, prunableReason: null })),
        ],
        warnings: {},
      }),
      reveal: vi.fn().mockResolvedValue(undefined),
      openInEditor: vi.fn().mockResolvedValue(undefined),
      gitStatus: vi.fn().mockResolvedValue({ isRepo: true, branch: "feature", changedFileCount: 0 }),
      gitDiff: vi.fn().mockResolvedValue({ isRepo: true, diff: "", untracked: [], truncated: false }),
    },
    github: {
      remotes: vi.fn().mockResolvedValue([]), status: vi.fn(), authenticate: vi.fn(), list: vi.fn(),
      detail: vi.fn(), diff: vi.fn(), comment: vi.fn(), reply: vi.fn(),
      activeReviews: vi.fn().mockResolvedValue([]), startReview: vi.fn(), refillReview: vi.fn(), finishReview: vi.fn(),
      annotations: vi.fn().mockResolvedValue({ annotations: [] }), upsertAnnotation: vi.fn(),
      deleteAnnotation: vi.fn(), sendDraftAnnotations: vi.fn(),
    },
    providers: {
      availability: vi.fn().mockResolvedValue({ vscode: true }),
    },
    agents: {
      list: vi.fn().mockResolvedValue({ agents: agentFixtures }),
      edit: vi.fn().mockResolvedValue(undefined),
    },
    files: {
      pathFor: vi.fn((file: File) => `C:\\dropped\\${file.name}`),
    },
    workspaceFiles: {
      listDirectory: vi.fn().mockResolvedValue([]),
      search: vi.fn().mockResolvedValue([]),
      readFile: vi.fn().mockResolvedValue({ relativePath: "", encoding: "utf8", content: "", truncated: false, sizeBytes: 0 }),
      writeFile: vi.fn().mockResolvedValue(undefined),
      openEntry: vi.fn().mockResolvedValue(undefined),
      absolutePath: vi.fn().mockResolvedValue(""),
      reveal: vi.fn().mockResolvedValue(undefined),
      openInEditor: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue(""),
      rename: vi.fn().mockResolvedValue(""),
      duplicate: vi.fn().mockResolvedValue(""),
      trash: vi.fn().mockResolvedValue(undefined),
      changedPaths: vi.fn().mockResolvedValue({ agentPaths: [], baselineMs: 0 }),
      clearChanges: vi.fn().mockResolvedValue(undefined),
      resolveTerminalPath: vi.fn().mockResolvedValue(null),
      resolvePrintedPath: vi.fn().mockResolvedValue(null),
      openPrintedPath: vi.fn().mockResolvedValue(undefined),
    },
    git: {
      panelData: vi.fn().mockResolvedValue({
        isRepo: true,
        currentBranch: "main",
        upstream: null,
        ahead: null,
        behind: null,
        branches: ["main"],
        changes: [],
        ignored: [],
      }),
      checkout: vi.fn().mockResolvedValue(undefined),
      createBranch: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      fetch: vi.fn().mockResolvedValue(undefined),
      pull: vi.fn().mockResolvedValue(undefined),
      basePullTarget: vi.fn().mockResolvedValue(null),
      pullBase: vi.fn().mockResolvedValue({ status: "up-to-date", target: null }),
      fileOriginal: vi.fn().mockResolvedValue({ content: "", truncated: false }),
    },
    gitGraph: {
      available: vi.fn().mockResolvedValue(false),
      open: vi.fn().mockResolvedValue(undefined),
    },
    htmlPreview: {
      open: vi.fn().mockResolvedValue(undefined),
      setBounds: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    },
    clipboard: {
      readText: vi.fn().mockResolvedValue("clipboard paste"),
      writeText: vi.fn().mockResolvedValue(undefined),
    },
    shell: {
      openExternal: vi.fn().mockResolvedValue(undefined),
    },
    attention: {
      state: vi.fn().mockResolvedValue({}),
      onEvent: vi.fn((listener) => {
        attentionListeners.add(listener);
        return () => attentionListeners.delete(listener);
      }),
    },
    navigation: {
      onAssistantMailRequested: vi.fn((listener) => {
        assistantMailListeners.add(listener);
        return () => assistantMailListeners.delete(listener);
      }),
      onSessionRequested: vi.fn((listener) => {
        navigationListeners.add(listener);
        return () => navigationListeners.delete(listener);
      }),
      onShelfMoveRequested: vi.fn((listener) => {
        shelfMoveListeners.add(listener);
        return () => shelfMoveListeners.delete(listener);
      }),
    },
    window: {
      minimize: vi.fn().mockResolvedValue(undefined),
      toggleMaximize: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      state: vi.fn().mockResolvedValue({ maximized: false, fullScreen: false }),
      toggleFullScreen: vi.fn().mockResolvedValue(undefined),
      toggleDevTools: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn().mockResolvedValue(undefined),
      zoom: vi.fn().mockResolvedValue(undefined),
      quit: vi.fn().mockResolvedValue(undefined),
      onStateChange: vi.fn((listener) => {
        windowStateListeners.add(listener);
        return () => windowStateListeners.delete(listener);
      }),
    },
    terminals: {
      fork: vi.fn(),
      list: vi.fn().mockResolvedValue(sessions),
      state: vi.fn().mockResolvedValue(appState),
      create: vi.fn().mockResolvedValue(created),
      createTool: vi.fn().mockResolvedValue(toolSession),
      attach: vi.fn().mockImplementation(async (sessionId: string) => {
        const known = [...sessions, created, toolSession].find((session) => session.id === sessionId);
        return {
          session: sessionId === claudeSession.id ? (resumedSession ?? known ?? claudeSession) : (known ?? powershellSession),
          replay: `${sessionId} replay\r\n`,
          sequence: 0,
        };
      }),
      refresh: vi.fn().mockImplementation(async (sessionId: string) => {
        const known = [...sessions, created, toolSession].find((session) => session.id === sessionId);
        return {
          session: known ?? powershellSession,
          replay: `${sessionId} refreshed\r\n`,
          sequence: 1,
        };
      }),
      write: vi.fn().mockResolvedValue(undefined),
      resize: vi.fn().mockResolvedValue(undefined),
      repaint: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      resume: vi.fn().mockImplementation(async () => {
        resumedSession = { ...claudeSession, status: "starting", pid: 4300, exitCode: null };
        return resumedSession;
      }),
      remove: vi.fn().mockResolvedValue(undefined),
      exportLog: vi.fn().mockResolvedValue("C:/Users/me/Downloads/session.txt"),
      reveal: vi.fn().mockResolvedValue(undefined),
      rename: vi.fn().mockImplementation(async (sessionId: string, name: string | null) => ({
        ...[...sessions, created, toolSession].find((session) => session.id === sessionId)!,
        name,
      })),
      select: vi.fn().mockResolvedValue({
        source: "primary",
        writable: true,
        state: {
          schemaVersion: 1,
          updatedAt: "2026-07-11T04:00:00.000Z",
          selectedProjectId: atlas.id,
          selectedSessionId: powershellSession.id,
          sessions: {},
        },
      }),
      setVisibleSessions: vi.fn().mockResolvedValue(appState),
      setExposedSessions: vi.fn().mockResolvedValue(undefined),
      setSlotViews: vi.fn().mockResolvedValue(appState),
      setFollowUp: vi.fn().mockImplementation(async ({ sessionId, followUp }: SetFollowUpInput) => {
        const { followUp: _previous, ...known } = [...sessions, created, toolSession].find((session) => session.id === sessionId)!;
        return followUp ? { ...known, followUp } : known;
      }),
      onEvent: vi.fn((listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
      sizeOwners: vi.fn().mockResolvedValue([]),
      onSizeOwner: vi.fn(() => () => undefined),
      reclaimSize: vi.fn().mockResolvedValue(undefined),
      indicators: vi.fn().mockResolvedValue([]),
      onIndicators: vi.fn(() => () => undefined),
    },
    settings: {
      get: vi.fn().mockResolvedValue(DEFAULT_SETTINGS),
      update: vi.fn().mockImplementation(async (patch: AppSettingsPatch) => mergeSettingsPatch(DEFAULT_SETTINGS, patch)),
      onChange: vi.fn((listener: (settings: AppSettings) => void) => {
        settingsListeners.add(listener);
        return () => settingsListeners.delete(listener);
      }),
    },
    updates: {
      appVersion: vi.fn().mockResolvedValue("1.0.0"),
      status: vi.fn().mockResolvedValue({ state: "idle" }),
      check: vi.fn().mockResolvedValue(undefined),
      install: vi.fn().mockResolvedValue(undefined),
      openReleases: vi.fn().mockResolvedValue(undefined),
      openRepository: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(() => () => undefined),
    },
  };

  return {
    api,
    created,
    emit(event: TerminalEvent) {
      for (const listener of listeners) listener(event);
    },
    emitAttention(unread: Record<string, "input" | "approval">) {
      for (const listener of attentionListeners) listener(unread);
    },
    emitSettings(settings: AppSettings) {
      for (const listener of settingsListeners) listener(settings);
    },
    emitWorkspaceChanged() {
      for (const listener of workspaceListeners) listener();
    },
    requestSession(sessionId: string) {
      for (const listener of navigationListeners) listener(sessionId);
    },
    requestAssistantMail(file: string) {
      for (const listener of assistantMailListeners) listener(file);
    },
    requestShelfMove(sessionId: string, shelf: "active" | "hidden") {
      for (const listener of shelfMoveListeners) listener(sessionId, shelf);
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  terminalHarness.instances.length = 0;
  terminalHarness.fit.mockReset();
  terminalHarness.resizeObservers.length = 0;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024, writable: true });
  vi.stubGlobal(
    "ResizeObserver",
    class ResizeObserverMock {
      constructor(private readonly listener: ResizeObserverCallback) {
        terminalHarness.resizeObservers.push(listener);
      }
      observe() {
        this.listener([], this as unknown as ResizeObserver);
      }
      disconnect() {}
      unobserve() {}
    },
  );
});

afterEach(cleanup);

/**
 * The live xterm mock behind a pane. Panes are keyed by session, so instance order says nothing
 * about which terminal belongs to which session — the attach replay does.
 */
function xtermFor(sessionId: string) {
  return waitFor(() => {
    const instance = terminalHarness.instances
      .filter((candidate) => candidate.write.mock.calls.some((call) => call[0] === `${sessionId} replay\r\n`))
      .at(-1);
    if (!instance) throw new Error(`No xterm attached for ${sessionId}`);
    return instance;
  });
}

describe("folder workspace", () => {
  it("clears record scope on Home instead of keeping the previous folder's feed", async () => {
    window.multiCliWork = createApi().api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    fireEvent.click(screen.getByRole("button", { name: "홈 대시보드 열기" }));
    fireEvent.click(screen.getByRole("tab", { name: "기록" }));
    expect(await screen.findByText("폴더를 선택하면 기록을 표시합니다.")).toBeInTheDocument();
  });

  it.each(["palette", "settings"])("suspends auxiliary tools before opening %s and preserves unsaved text", async destination => {
    const harness = createApi();
    vi.mocked(harness.api.workbench.state).mockResolvedValue({ writable: true, state: { schemaVersion: 1, prompts: [], drafts: {} } });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    fireEvent.keyDown(window, { key: "p", ctrlKey: true, shiftKey: true });
    fireEvent.click(await screen.findByText("세션: 프롬프트 라이브러리"));
    fireEvent.change(screen.getByLabelText("프롬프트", { exact: true }), { target: { value: "keep unsaved text" } });
    // The commands live in the command palette (Ctrl+Shift+P), not in 빠른 열기.
    fireEvent.keyDown(window, { key: destination === "palette" ? "P" : ",", ctrlKey: true, shiftKey: destination === "palette" });
    expect(await screen.findByRole("dialog", { name: destination === "palette" ? "빠른 열기" : "설정" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "프롬프트 라이브러리" })).not.toBeInTheDocument();
    if (destination === "palette") {
      expect(screen.getByRole("textbox", { name: "빠른 열기 검색" })).toHaveFocus();
      fireEvent.click(screen.getByText("세션: 프롬프트 라이브러리"));
      expect(screen.getByLabelText("프롬프트", { exact: true })).toHaveValue("keep unsaved text");
    }
  });

  it("shows no favourites UI and still loads an old saved sidebar state that carries favourite fields", async () => {
    localStorage.setItem("multi-cli-work.sidebar.v1", JSON.stringify({ favoriteProjectIds: [dashboard.id], favoritesOpen: false }));
    window.multiCliWork = createApi({ projects: [atlas, dashboard] }).api;
    render(<App />);
    expect(await screen.findByRole("button", { name: "Dashboard 폴더 선택" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "즐겨찾기" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /즐겨찾기/ })).not.toBeInTheDocument();
  });

  it("loads opened folders and lays the restored folder's sessions out in the grid", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;

    render(<App />);

    expect(screen.getAllByText("작업 영역 불러오는 중")).toHaveLength(2);
    expect(await screen.findByRole("button", { name: "Atlas 폴더 선택" })).toBeInTheDocument();
    // The tree stops at the folder: sessions are panes, and the restored folder brings all of its
    // own onto the grid, most recently active first.
    expect(screen.getByRole("region", { name: "Claude Code" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "PowerShell" })).toBeInTheDocument();
    // The path belongs to the main window header now; the sidebar row keeps it as a tooltip only.
    expect(screen.getByText("C:\\work\\atlas")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Atlas 폴더 선택" })).toHaveAttribute("title", "C:\\work\\atlas");
    expect(harness.api.projects.list).toHaveBeenCalledOnce();
    expect(harness.api.terminals.list).toHaveBeenCalledOnce();
    expect(harness.api.terminals.state).toHaveBeenCalledOnce();
    expect(harness.api.providers.availability).toHaveBeenCalledOnce();
  });

  it("gives same-provider sessions stable visible and accessible ordinals", async () => {
    const secondPowerShell: TerminalSessionView = {
      ...powershellSession,
      id: "session-pwsh-second",
      createdAt: "2026-07-11T03:00:00.000Z",
      updatedAt: "2026-07-11T03:00:00.000Z",
    };
    const harness = createApi({ sessions: [secondPowerShell, powershellSession] });
    window.multiCliWork = harness.api;

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));

    expect(await screen.findByRole("region", { name: "PowerShell 1" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "PowerShell 2" })).toBeInTheDocument();
  });

  it("restores a persisted project and session selection when both still exist", async () => {
    const dashboardSession: TerminalSessionView = {
      ...powershellSession,
      id: "session-dashboard",
      projectId: dashboard.id,
      cwd: dashboard.rootPath,
    };
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession, dashboardSession],
      selection: { selectedProjectId: dashboard.id, selectedSessionId: dashboardSession.id },
    });
    window.multiCliWork = harness.api;

    render(<App />);

    const selectedProject = await screen.findByRole("button", { name: "Dashboard 폴더 선택" });
    expect(selectedProject.closest(".project-row")).toHaveClass("selected");
    expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "PowerShell");
    expect(document.querySelector(".workspace-title")).toHaveTextContent("Dashboard");
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalledWith(dashboardSession.id, PANE_SIZE));
  });

  it("renders a refresh button that reloads folders and sessions on click", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(harness.api.projects.list).toHaveBeenCalledOnce();

    const refreshButton = screen.getByRole("button", { name: "작업 영역 새로고침" });
    fireEvent.click(refreshButton);
    expect(refreshButton).toBeDisabled();

    await waitFor(() => expect(harness.api.projects.list).toHaveBeenCalledTimes(2));
    expect(harness.api.terminals.list).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(refreshButton).toBeEnabled());
  });

  it("keeps the selected folder and session across a manual refresh when they still exist", async () => {
    const dashboardSession: TerminalSessionView = {
      ...powershellSession,
      id: "session-dashboard",
      projectId: dashboard.id,
      cwd: dashboard.rootPath,
    };
    // appState stays pinned to Atlas/PowerShell throughout, simulating stale persisted state.
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession, dashboardSession],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    fireEvent.click(screen.getByRole("button", { name: "Dashboard 폴더 선택" }));
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalledWith(dashboardSession.id, PANE_SIZE));

    fireEvent.click(screen.getByRole("button", { name: "작업 영역 새로고침" }));
    await waitFor(() => expect(harness.api.projects.list).toHaveBeenCalledTimes(2));

    expect(screen.getByRole("button", { name: "Dashboard 폴더 선택" }).closest(".project-row")).toHaveClass(
      "selected",
    );
    expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "PowerShell");
    expect(document.querySelector(".workspace-title")).toHaveTextContent("Dashboard");
  });

  it("falls back to another folder when the selected folder disappears during a manual refresh", async () => {
    const harness = createApi({ projects: [atlas, dashboard], sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(screen.getByRole("button", { name: "Atlas 폴더 선택" }).closest(".project-row")).toHaveClass("selected");

    vi.mocked(harness.api.projects.list).mockResolvedValueOnce(registry([dashboard]));
    fireEvent.click(screen.getByRole("button", { name: "작업 영역 새로고침" }));

    await waitFor(() => expect(harness.api.projects.list).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "Atlas 폴더 선택" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dashboard 폴더 선택" }).closest(".project-row")).toHaveClass(
      "selected",
    );
  });

  it("offers a restore action when the registry fell back to its backup", async () => {
    const harness = createApi({
      writable: false,
      source: "backup",
      warning: "Primary project registry is invalid: bad json",
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const restoreButton = await screen.findByRole("button", { name: "백업에서 레지스트리 복구" });
    fireEvent.click(restoreButton);

    await waitFor(() => expect(harness.api.projects.restoreBackup).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "백업에서 레지스트리 복구" })).not.toBeInTheDocument(),
    );
  });

  it("renames a folder from the context menu and updates the tree", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    vi.mocked(harness.api.projects.update).mockResolvedValue({ ...atlas, displayName: "Atlas Prime" });
    render(<App />);

    const row = await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    fireEvent.contextMenu(row.closest(".project-row")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "이름 변경" }));

    const editor = screen.getByRole("dialog", { name: "Atlas 이름 변경" });
    fireEvent.change(screen.getByLabelText("표시 이름"), { target: { value: "Atlas Prime" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));

    await waitFor(() =>
      expect(harness.api.projects.update).toHaveBeenCalledWith(atlas.id, { displayName: "Atlas Prime" }),
    );
    await screen.findByRole("button", { name: "Atlas Prime 폴더 선택" });
    expect(editor).not.toBeInTheDocument();
  });

  it("opens a folder in the file explorer, VS Code, and GitHub from the context menu", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".project-row")!;

    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "파일 탐색기에서 열기" }));
    await waitFor(() => expect(harness.api.projects.reveal).toHaveBeenCalledWith(atlas.id));

    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "VS Code에서 열기" }));
    await waitFor(() => expect(harness.api.projects.openInEditor).toHaveBeenCalledWith(atlas.id));

    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "GitHub에서 열기" }));
    await waitFor(() => expect(harness.api.projects.openOnGitHub).toHaveBeenCalledWith(atlas.id));
  });

  it("copies a folder's path from the context menu", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".project-row")!;
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "경로 복사" }));

    await waitFor(() => expect(harness.api.clipboard.writeText).toHaveBeenCalledWith(atlas.rootPath));
  });

  it("keeps worktree creation out of a folder's context menu", async () => {
    window.multiCliWork = createApi().api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".project-row")!;
    fireEvent.contextMenu(row);

    const menu = screen.getByRole("menu", { name: "Atlas 작업" });
    expect(within(menu).getByRole("menuitem", { name: "경로 복사" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: /worktree/i })).not.toBeInTheDocument();
  });

  it("surfaces a failed path copy in the error banner", async () => {
    const harness = createApi();
    vi.mocked(harness.api.clipboard.writeText).mockRejectedValue(new Error("Clipboard is unavailable"));
    window.multiCliWork = harness.api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".project-row")!;
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "경로 복사" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Clipboard is unavailable");
  });

  it("disables the VS Code action when VS Code is not installed", async () => {
    const harness = createApi();
    vi.mocked(harness.api.providers.availability).mockResolvedValue({ vscode: false });
    window.multiCliWork = harness.api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".project-row")!;
    fireEvent.contextMenu(row);

    expect(screen.getByRole("menuitem", { name: "VS Code에서 열기" })).toBeDisabled();
  });

  it("surfaces a folder action failure in the error banner", async () => {
    const harness = createApi();
    vi.mocked(harness.api.projects.openOnGitHub).mockRejectedValue(new Error("This folder has no git remote named origin"));
    window.multiCliWork = harness.api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".project-row")!;
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "GitHub에서 열기" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("This folder has no git remote named origin");
  });

  it("confirms before removing a folder that still has sessions, and leaves the disk alone", async () => {
    const harness = createApi({ projects: [atlas, dashboard] });
    window.multiCliWork = harness.api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".project-row")!;
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "목록에서 제거" }));

    const dialog = screen.getByRole("dialog", { name: "목록에서 폴더 제거" });
    expect(dialog).toHaveTextContent("이 폴더의 세션 2개가 중지되고");
    expect(harness.api.projects.remove).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "제거" }));

    await waitFor(() => expect(harness.api.projects.remove).toHaveBeenCalledWith(atlas.id));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Atlas 폴더 선택" })).not.toBeInTheDocument(),
    );
    expect(document.querySelector(".grid-pane")).toBeNull();
  });

  it("removes a folder without a prompt when it has no sessions", async () => {
    const harness = createApi({ projects: [atlas, dashboard], sessions: [] });
    window.multiCliWork = harness.api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Dashboard 폴더 선택" })).closest(".project-row")!;
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "목록에서 제거" }));

    expect(screen.queryByRole("dialog", { name: "목록에서 폴더 제거" })).not.toBeInTheDocument();
    await waitFor(() => expect(harness.api.projects.remove).toHaveBeenCalledWith(dashboard.id));
  });

  it("relinks a folder from the sidebar context menu without selecting it first", async () => {
    const harness = createApi({ projects: [atlas, dashboard], missingRootProjectIds: [dashboard.id] });
    vi.mocked(harness.api.projects.relink).mockResolvedValue({ ...dashboard, rootPath: "D:\\restored\\dashboard" });
    window.multiCliWork = harness.api;
    render(<App />);

    const select = await screen.findByRole("button", { name: "Dashboard 폴더 선택" });
    expect(select.closest(".project-row")).toHaveClass("missing");
    // Dashboard is not the selected folder, so the workspace banner never appears: the tree is
    // the only way to reach this folder's relink.
    expect(screen.queryByText("폴더를 찾을 수 없습니다")).not.toBeInTheDocument();

    fireEvent.contextMenu(select.closest(".project-row")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "폴더 다시 연결" }));

    await waitFor(() => expect(harness.api.projects.relink).toHaveBeenCalledWith(dashboard.id));
    const relinked = await screen.findByRole("button", { name: "Dashboard 폴더 선택" });
    await waitFor(() => expect(relinked.closest(".project-row")).not.toHaveClass("missing"));
    expect(relinked).toHaveAttribute("title", "D:\\restored\\dashboard");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves a folder untouched when the relink dialog is cancelled", async () => {
    const harness = createApi({ projects: [atlas, dashboard], missingRootProjectIds: [dashboard.id] });
    window.multiCliWork = harness.api;
    render(<App />);

    const row = (await screen.findByRole("button", { name: "Dashboard 폴더 선택" })).closest(".project-row")!;
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "폴더 다시 연결" }));

    await waitFor(() => expect(harness.api.projects.relink).toHaveBeenCalledWith(dashboard.id));
    expect(screen.getByRole("button", { name: "Dashboard 폴더 선택" }).closest(".project-row")).toHaveClass("missing");
    expect(screen.getByRole("button", { name: "Dashboard 폴더 선택" })).toHaveAttribute("title", dashboard.rootPath);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the launchers exposed whether or not the folder already has sessions", async () => {
    const empty = createApi({ sessions: [] });
    window.multiCliWork = empty.api;
    const view = render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(screen.getByRole("button", { name: "새 PowerShell 세션" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "새 Codex 세션" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "새 세션" })).not.toBeInTheDocument();

    view.unmount();
    const busy = createApi();
    window.multiCliWork = busy.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(screen.queryByRole("button", { name: "새 세션" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "새 Claude Code 세션" }));

    await waitFor(() =>
      expect(busy.api.terminals.create).toHaveBeenCalledWith({
        projectId: atlas.id,
        kind: "claude",
        ...PANE_SIZE,
      }),
    );
  });

  it("persists selection and creates only available provider sessions", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    fireEvent.click(screen.getByRole("button", { name: "새 PowerShell 세션" }));

    await waitFor(() =>
      expect(harness.api.terminals.create).toHaveBeenCalledWith({
        projectId: atlas.id,
        kind: "powershell",
        ...PANE_SIZE,
      }),
    );
    expect(harness.api.terminals.select).toHaveBeenCalledWith(atlas.id, harness.created.id);
    expect((await screen.findAllByText("시작 중")).length).toBeGreaterThan(0);
  });

  it("collects a new session into 작업공간 without taking the grid off the folder", async () => {
    const harness = createApi({ sessions: [] });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    expect(screen.getByRole("button", { name: "세션 작업공간 열기 (패인 0개)" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "새 PowerShell 세션" }));

    // Nothing was dragged and no menu was opened — starting the session is the whole gesture.
    await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 1개)" });
    // Collecting is silent: the folder's own grid is still what the workspace body draws, and
    // a session nobody hid is not on 숨김.
    expect(screen.getByRole("button", { name: "숨김 열기 (패인 0개)" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "PowerShell" })).toBeInTheDocument();
  });

  /**
   * The picker used to vanish along with the grid, which took it away at the one moment arranging is
   * a decision rather than a correction — before the first session exists. The folder keeps its own
   * layoutId either way, so the row stays and the start page reports what that choice will do.
   */
  it("keeps the layout picker on a folder with no sessions, and says what it will do", async () => {
    const harness = createApi({ sessions: [] });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    expect(await screen.findByText("Atlas에서 시작")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "레이아웃 선택" })).toBeInTheDocument();
    expect(screen.getByText("첫 세션은 1열 배치로 열립니다")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "2열" }));
    expect(screen.getByText("첫 세션은 2열 배치로 열립니다")).toBeInTheDocument();
  });

  /** The start page reads the folder's branch, which is the thing the old empty state never said. */
  it("shows the folder's git state and shortcuts before any session exists", async () => {
    const harness = createApi({ sessions: [] });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    await waitFor(() => expect(harness.api.projects.gitStatus).toHaveBeenCalledWith(atlas.id));
    expect(await screen.findByText("main")).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole("region", { name: "바로가기" })).getByRole("button", { name: "파일 탐색기에서 열기" }));
    await waitFor(() => expect(harness.api.projects.reveal).toHaveBeenCalledWith(atlas.id));
  });

  it("follows a mark set elsewhere into the sidebar and the pane header", async () => {
    const harness = createApi({
      savedViews: {
        workspace: { layoutId: "auto", slots: [powershellSession.id] },
        hiddenPanes: { layoutId: "auto", slots: [claudeSession.id] },
      },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "숨김 열기 (패인 1개)" }));
    await screen.findByRole("region", { name: "Claude Code" });
    // 숨김 선반 목록은 프로젝트 내비 밖에 서고, 트리와 다른 코드(renderShelfPane)가 그린다.
    fireEvent.click(screen.getByRole("button", { name: "숨김 펼치기" }));
    const shelf = () => screen.getByRole("group", { name: "숨김 패인" });
    const group = () =>
      within(screen.getByRole("navigation", { name: "프로젝트" })).getByRole("group", { name: "Atlas 패인" });

    await act(async () => {
      harness.emit({
        type: "follow-up",
        sessionId: claudeSession.id,
        session: { ...claudeSession, followUp: "done" },
      });
    });
    expect(within(group()).getByTitle("끝낸 세션")).toBeInTheDocument();
    expect(within(shelf()).getByTitle("끝낸 세션")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Claude Code" })).getByTitle("끝낸 세션")).toBeInTheDocument();

    await act(async () => {
      harness.emit({ type: "follow-up", sessionId: claudeSession.id, session: { ...claudeSession } });
    });
    expect(within(group()).queryByTitle("끝낸 세션")).toBeNull();
    expect(within(shelf()).queryByTitle("끝낸 세션")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Claude Code" })).queryByTitle("끝낸 세션")).toBeNull();
  });

  it("marks a session from the sidebar menu and clears it from the pane's 🔒 button", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "Claude Code" });

    fireEvent.contextMenu(screen.getByRole("button", { name: /Claude Code 세션 열기/ }), { clientX: 12, clientY: 20 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "이어서 할 세션으로 표시" }));
    await waitFor(() =>
      expect(harness.api.terminals.setFollowUp).toHaveBeenCalledWith({ sessionId: claudeSession.id, followUp: "continue" }),
    );
    const toggle = () => within(screen.getByRole("region", { name: "Claude Code" })).getByRole("button", { name: "이어서 할 세션" });
    await waitFor(() => expect(toggle()).toHaveAttribute("aria-pressed", "true"));

    fireEvent.click(toggle());
    await waitFor(() =>
      expect(harness.api.terminals.setFollowUp).toHaveBeenLastCalledWith({ sessionId: claudeSession.id, followUp: null }),
    );
    await waitFor(() => expect(toggle()).toHaveAttribute("aria-pressed", "false"));
  });

  it("lists 🔒 sessions first in their folder without moving any pane", async () => {
    const harness = createApi({
      sessions: [powershellSession, { ...claudeSession, followUp: "continue" }],
      savedViews: { workspace: { layoutId: "auto", slots: [powershellSession.id, claudeSession.id] } },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "Claude Code" });

    const group = within(screen.getByRole("navigation", { name: "프로젝트" })).getByRole("group", { name: "Atlas 패인" });
    expect(within(group).getAllByRole("button", { name: / 세션 열기$/ }).map((button) => button.getAttribute("aria-label"))).toEqual([
      "Claude Code 세션 열기",
      "PowerShell 세션 열기",
    ]);
    const saved = vi.mocked(harness.api.terminals.setSlotViews).mock.lastCall?.[0];
    expect(saved).toBeDefined();
    expect(saved?.workspace.slots).toEqual([powershellSession.id, claudeSession.id]);
  });

  it("asks once more before deleting a 🔒 session", async () => {
    const harness = createApi({ sessions: [powershellSession, { ...claudeSession, followUp: "continue" }] });
    window.multiCliWork = harness.api;
    render(<App />);
    const pane = await screen.findByRole("region", { name: "Claude Code" });

    fireEvent.click(within(pane).getByRole("button", { name: "세션 제거" }));
    const dialog = await screen.findByRole("dialog", { name: "Claude Code — 이어서 할 세션입니다. 삭제할까요?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(harness.api.terminals.remove).not.toHaveBeenCalled();

    fireEvent.contextMenu(document.querySelector(".pane-header")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "제거" }));
    const again = await screen.findByRole("dialog", { name: "Claude Code — 이어서 할 세션입니다. 삭제할까요?" });
    fireEvent.click(within(again).getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(harness.api.terminals.remove).toHaveBeenCalledWith(claudeSession.id));
  });

  it("shows why a mark could not be saved", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    vi.mocked(harness.api.terminals.setFollowUp).mockRejectedValueOnce(new Error("세션 표시를 저장하지 못했습니다"));
    render(<App />);
    await screen.findByRole("region", { name: "Claude Code" });

    fireEvent.click(within(screen.getByRole("region", { name: "Claude Code" })).getByRole("button", { name: "이어서 할 세션" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("세션 표시를 저장하지 못했습니다");
  });

  it("lists a session announced by a created event even though this window never started it", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });

    // Started outside the renderer — a jk-coding-cli spawn or a lazy auto-resume elsewhere.
    await act(async () => {
      harness.emit({
        type: "created",
        sessionId: "session-spawned",
        session: { ...powershellSession, id: "session-spawned", name: "스폰된 세션", status: "starting" },
      });
    });

    // It gets a sidebar row straight away, but no slot: nothing on screen is pushed off for it.
    const row = await screen.findByRole("button", { name: /스폰된 세션 세션 열기/ });
    expect(row).not.toHaveClass("on-screen");
    expect(screen.queryByRole("region", { name: "스폰된 세션" })).not.toBeInTheDocument();

    // Clicking the row is what gives it one.
    fireEvent.click(row);
    expect(await screen.findByRole("region", { name: "스폰된 세션" })).toBeInTheDocument();
  });

  it("drops a session removed elsewhere, even the one on screen", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });
    await act(async () => {
      harness.emit({
        type: "created",
        sessionId: "session-other",
        session: { ...powershellSession, id: "session-other", name: "남는 세션", status: "starting" },
      });
    });
    await screen.findByRole("button", { name: /남는 세션 세션 열기/ });

    // A remote client removed it — this window never asked for the removal.
    await act(async () => {
      harness.emit({ type: "removed", sessionId: powershellSession.id });
    });

    await waitFor(() => expect(screen.queryByRole("region", { name: "PowerShell" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /남는 세션 세션 열기/ })).toBeInTheDocument();
    expect(harness.api.terminals.remove).not.toHaveBeenCalled();
  });

  it("sends a new session to its own page instead of collapsing the grid onto it", async () => {
    const crowd = Array.from({ length: 6 }, (_, index): TerminalSessionView => ({
      ...powershellSession,
      id: `session-crowd-${index}`,
      createdAt: `2026-07-10T0${index}:00:00.000Z`,
      updatedAt: `2026-07-10T0${index}:00:00.000Z`,
    }));
    const harness = createApi({ sessions: crowd });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    await waitFor(() => expect(document.querySelector(".workspace-grid")).toHaveAttribute("data-slots", "6"));

    // The reported v1.13 bug: a seventh session folded the grid onto itself and the other six had
    // no way back but reopening the folder. Now it opens on a page of its own.
    fireEvent.click(screen.getByRole("button", { name: "새 PowerShell 세션" }));
    expect(await screen.findByRole("region", { name: "PowerShell 7" })).toBeInTheDocument();
    expect(screen.getByLabelText("2페이지 중 2페이지")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /^페이지 1/ }));
    await waitFor(() => expect(document.querySelector(".workspace-grid")).toHaveAttribute("data-slots", "6"));
    expect(screen.getByRole("region", { name: "PowerShell 1" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "PowerShell 6" })).toBeInTheDocument();
  });

  it("names a session after the work it is doing, and carries its status onto the pane header", async () => {
    const titled: TerminalSessionView = {
      ...claudeSession,
      id: "session-titled",
      title: "레지스트리 분리",
      status: "working",
      pid: 4400,
      exitCode: null,
    };
    const harness = createApi({ sessions: [powershellSession, titled] });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));

    const pane = await screen.findByRole("region", { name: "레지스트리 분리" });
    expect(pane.querySelector(".pane-header .status-dot")).toHaveClass("status-working");
    expect(
      screen.getByRole("region", { name: "PowerShell" }).querySelector(".pane-header .status-dot"),
    ).toHaveClass("status-idle");

    // A title that arrives mid-session renames the pane without a reload.
    await act(async () => {
      harness.emit({ type: "title", sessionId: powershellSession.id, title: "빌드 로그 확인" });
    });

    expect(await screen.findByRole("region", { name: "빌드 로그 확인" })).toBeInTheDocument();
  });

  it("renames a session from its pane's context menu and can hand the name back to the provider", async () => {
    const titled: TerminalSessionView = { ...claudeSession, id: "session-titled", title: "레지스트리 분리" };
    const harness = createApi({ sessions: [titled] });
    window.multiCliWork = harness.api;
    render(<App />);

    const pane = await screen.findByRole("region", { name: "레지스트리 분리" });
    fireEvent.contextMenu(pane.querySelector(".pane-header")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "이름 변경" }));

    const input = screen.getByLabelText("세션 이름");
    expect(input).toHaveValue("레지스트리 분리");
    fireEvent.change(input, { target: { value: "  내 작업  " } });
    fireEvent.submit(screen.getByRole("form", { name: "세션 이름 변경" }));

    await waitFor(() => expect(harness.api.terminals.rename).toHaveBeenCalledWith(titled.id, "내 작업"));
    const renamed = await screen.findByRole("region", { name: "내 작업" });

    fireEvent.contextMenu(renamed.querySelector(".pane-header")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "제공자 제목 사용" }));

    await waitFor(() => expect(harness.api.terminals.rename).toHaveBeenLastCalledWith(titled.id, null));
    expect(await screen.findByRole("region", { name: "레지스트리 분리" })).toBeInTheDocument();
  });

  it("keeps the grid's pane order steady when a pane takes focus or changes status", async () => {
    const second: TerminalSessionView = {
      ...powershellSession,
      id: "session-pwsh-second",
      createdAt: "2026-07-11T03:00:00.000Z",
      updatedAt: "2026-07-11T03:00:00.000Z",
    };
    const harness = createApi({ sessions: [powershellSession, second] });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    await screen.findByRole("region", { name: "PowerShell 2" });
    const order = () =>
      [...document.querySelectorAll(".grid-pane")].map((pane) => pane.getAttribute("aria-label"));
    // The grid fills most-recently-active first, and nothing after that reshuffles it.
    expect(order()).toEqual(["PowerShell 2", "PowerShell 1"]);

    fireEvent.mouseDown(screen.getByRole("region", { name: "PowerShell 1" }));
    await act(async () => {
      harness.emit({ type: "status", sessionId: second.id, status: "working" });
    });

    expect(order()).toEqual(["PowerShell 2", "PowerShell 1"]);
  });

  it("updates a CLI in a maintenance session that belongs to no folder", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    // The CLI updates live under 세션 › 에이전트 — the old 도구 menu folded into 세션.
    fireEvent.click(screen.getByRole("menuitem", { name: "세션" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "에이전트" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Claude Code 업데이트" }));

    await waitFor(() =>
      expect(harness.api.terminals.createTool).toHaveBeenCalledWith({ tool: "claude-update", ...PANE_SIZE }),
    );
    expect(harness.api.terminals.select).toHaveBeenCalledWith(null, toolSession.id);
    // A tool belongs to no folder, so it takes the grid rather than joining the folder's panes.
    expect(await screen.findByRole("region", { name: "Claude Code 업데이트" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "PowerShell" })).not.toBeInTheDocument();
    expect(document.querySelector(".workspace-title")).toHaveTextContent("도구");
  });

  it("restores a maintenance session without silently selecting the first folder", async () => {
    const harness = createApi({
      sessions: [powershellSession, toolSession],
      selection: { selectedProjectId: null, selectedSessionId: toolSession.id },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(document.querySelector(".project-row.selected")).toBeNull();
    expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute(
      "aria-label",
      "Claude Code 업데이트",
    );
    expect(document.querySelector(".workspace-title")).toHaveTextContent("도구");
  });

  it("keeps the CLI updates usable when no folder is open, but not for a missing CLI", async () => {
    const harness = createApi({ projects: [], sessions: [] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByText("아직 프로젝트가 없습니다");
    fireEvent.click(screen.getByRole("menuitem", { name: "세션" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "에이전트" }));

    // Codex is absent in this harness, so its update must not be offered.
    expect(await screen.findByRole("menuitem", { name: "Codex 업데이트" })).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Claude Code 업데이트" }));

    await waitFor(() =>
      expect(harness.api.terminals.createTool).toHaveBeenCalledWith({ tool: "claude-update", cols: 80, rows: 24 }),
    );
  });

  it("manually resumes, stops, and removes a finished session from its pane", async () => {
    const harness = createApi({ sessions: [claudeSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "Claude Code" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalledWith(claudeSession.id, PANE_SIZE));
    await new Promise((resolve) => window.setTimeout(resolve, 60));
    expect(harness.api.terminals.resize).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "세션 재개" }));
    await waitFor(() =>
      expect(harness.api.terminals.resume).toHaveBeenCalledWith({
        sessionId: claudeSession.id,
        ...PANE_SIZE,
      }),
    );
    await waitFor(() =>
      expect(harness.api.terminals.resize).toHaveBeenCalledWith(claudeSession.id, 96, 28),
    );

    fireEvent.click(await screen.findByRole("button", { name: "세션 중지" }));
    expect(harness.api.terminals.stop).toHaveBeenCalledWith(claudeSession.id);

    await act(async () => {
      harness.emit({ type: "exit", sessionId: claudeSession.id, exitCode: 0 });
    });
    // Removal takes effect on the click itself — no confirmation dialog stands in between.
    fireEvent.contextMenu(document.querySelector(".pane-header")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "제거" }));
    expect(screen.queryByRole("dialog", { name: "세션 제거" })).not.toBeInTheDocument();

    await waitFor(() => expect(harness.api.terminals.remove).toHaveBeenCalledWith(claudeSession.id));
    expect(harness.api.terminals.select).toHaveBeenLastCalledWith(atlas.id, null);
    expect(screen.getByText("Atlas에서 시작")).toBeInTheDocument();
  });

  it("saves a session's scrollback from its context menu", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    const row = await screen.findByRole("button", { name: /^PowerShell 세션 열기/ });
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "스크롤백 저장…" }));

    await waitFor(() => expect(harness.api.terminals.exportLog).toHaveBeenCalledWith(powershellSession.id, "PowerShell"));
  });

  it("copies a session's working folder from its context menu", async () => {
    // A working folder apart from the project root, so the copy cannot pass by using the root.
    const cwd = "C:\\work\\atlas\\packages\\api";
    const harness = createApi({ sessions: [{ ...powershellSession, cwd }] });
    window.multiCliWork = harness.api;
    render(<App />);

    const row = await screen.findByRole("button", { name: /^PowerShell 세션 열기/ });
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "경로 복사" }));

    await waitFor(() => expect(harness.api.clipboard.writeText).toHaveBeenCalledWith(cwd));
  });

  it("opens a session's working folder from its context menu", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    const row = await screen.findByRole("button", { name: /^PowerShell 세션 열기/ });
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "파일 탐색기에서 열기" }));

    await waitFor(() => expect(harness.api.terminals.reveal).toHaveBeenCalledWith(powershellSession.id));
  });

  it("surfaces a failed folder open from a session's context menu", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    vi.mocked(harness.api.terminals.reveal).mockRejectedValue(new Error("폴더가 없습니다"));
    window.multiCliWork = harness.api;
    render(<App />);

    const row = await screen.findByRole("button", { name: /^PowerShell 세션 열기/ });
    fireEvent.contextMenu(row, { clientX: 20, clientY: 30 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "파일 탐색기에서 열기" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("폴더가 없습니다");
  });

  it("keeps the terminal grid in a dedicated flexible workspace body", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    const terminalRegion = await screen.findByRole("region", { name: "powershell 터미널" });
    // The tab bar, the layout row and the grid share one flexible column inside the body.
    const panes = terminalRegion.closest(".workspace-grid")!.parentElement!;
    expect(panes).toHaveClass("workspace-panes");
    expect(panes.parentElement).toHaveClass("workspace-body");
  });

  it("attaches replay, forwards input and live output, and resizes the PTY", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalledWith(powershellSession.id, PANE_SIZE));
    const terminal = terminalHarness.instances.at(-1)!;
    expect(terminal.options).toMatchObject({ cursorBlink: false, cursorStyle: "bar" });
    expect(terminal.write).toHaveBeenCalledWith(`${powershellSession.id} replay\r\n`);

    terminal.emitInput("Get-Location\r");
    expect(harness.api.terminals.write).toHaveBeenCalledWith(powershellSession.id, "Get-Location\r");

    await act(async () => {
      harness.emit({ type: "data", sessionId: powershellSession.id, data: "C:\\work\\atlas\r\n", sequence: 1 });
    });
    expect(terminal.write).toHaveBeenCalledWith("C:\\work\\atlas\r\n");
    await waitFor(() => expect(harness.api.terminals.resize).toHaveBeenCalledWith(powershellSession.id, 96, 28));
  });

  it("accepts keyboard input after a shutdown-interrupted Codex session resumes on attach", async () => {
    const interrupted: TerminalSessionView = {
      ...codexSession,
      providerConversationId: "codex-conversation",
      interruptedByShutdown: true,
      status: "exited",
      pid: null,
      exitCode: null,
    };
    const resumed: TerminalSessionView = {
      ...interrupted,
      interruptedByShutdown: false,
      status: "awaiting-input",
      pid: 4400,
      updatedAt: "2026-07-11T04:01:00.000Z",
    };
    const harness = createApi({
      sessions: [interrupted],
      selection: { selectedProjectId: atlas.id, selectedSessionId: interrupted.id },
    });
    vi.mocked(harness.api.terminals.attach).mockResolvedValue({
      session: resumed,
      replay: `${interrupted.id} replay\r\n`,
      sequence: 0,
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const terminal = await xtermFor(interrupted.id);
    await waitFor(() => expect(document.querySelector(".grid-pane")).toHaveClass("status-awaiting-input"));
    terminal.emitInput("continue this session\r");

    expect(harness.api.terminals.write).toHaveBeenCalledWith(interrupted.id, "continue this session\r");
  });

  it("keeps a real exit read-only when it arrives before a resumed attachment", async () => {
    const interrupted: TerminalSessionView = {
      ...codexSession,
      providerConversationId: "codex-conversation",
      interruptedByShutdown: true,
      status: "exited",
      pid: null,
      exitCode: null,
    };
    const resumed: TerminalSessionView = {
      ...interrupted,
      interruptedByShutdown: false,
      status: "awaiting-input",
      pid: 4400,
      updatedAt: "2026-07-11T04:01:00.000Z",
    };
    const harness = createApi({
      sessions: [interrupted],
      selection: { selectedProjectId: atlas.id, selectedSessionId: interrupted.id },
    });
    let resolveAttach!: (value: Awaited<ReturnType<MultiCliWorkApi["terminals"]["attach"]>>) => void;
    vi.mocked(harness.api.terminals.attach).mockImplementation(
      () => new Promise((resolve) => { resolveAttach = resolve; }),
    );
    window.multiCliWork = harness.api;
    render(<App />);

    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalled());
    await act(async () => {
      harness.emit({ type: "created", sessionId: interrupted.id, session: resumed });
      harness.emit({ type: "exit", sessionId: interrupted.id, exitCode: 0 });
      resolveAttach({ session: resumed, replay: `${interrupted.id} replay\r\n`, sequence: 0 });
    });

    const terminal = await xtermFor(interrupted.id);
    await waitFor(() => expect(document.querySelector(".grid-pane")).toHaveClass("status-exited"));
    vi.mocked(harness.api.terminals.write).mockClear();
    terminal.emitInput("must not be sent\r");
    expect(harness.api.terminals.write).not.toHaveBeenCalled();
  });

  it("does not duplicate live output that is already included in attach replay", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    let resolveAttach!: (value: Awaited<ReturnType<MultiCliWorkApi["terminals"]["attach"]>>) => void;
    vi.mocked(harness.api.terminals.attach).mockImplementation(
      () => new Promise((resolve) => { resolveAttach = resolve; }),
    );
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalled());
    const terminal = terminalHarness.instances.at(-1)!;
    await act(async () => {
      harness.emit({ type: "data", sessionId: powershellSession.id, data: "during attach\r\n", sequence: 2 });
      resolveAttach({
        session: powershellSession,
        replay: "before\r\nduring attach\r\n",
        sequence: 2,
      });
    });

    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith("before\r\nduring attach\r\n"));
    expect(terminal.write).not.toHaveBeenCalledWith("during attach\r\n");

    await act(async () => {
      harness.emit({ type: "data", sessionId: powershellSession.id, data: "after attach\r\n", sequence: 3 });
    });
    expect(terminal.write).toHaveBeenCalledWith("after attach\r\n");
  });

  it("preserves erase commands and arbitrary sequence boundaries for xterm's native parser", async () => {
    const harness = createApi({
      sessions: [codexSession],
      selection: { selectedProjectId: atlas.id, selectedSessionId: codexSession.id },
    });
    const syncStart = "\u001b[?2026h";
    const syncEnd = "\u001b[?2026l";
    vi.mocked(harness.api.terminals.attach).mockResolvedValue({
      session: codexSession,
      replay: `${syncStart}\u001b[2Jreplay frame${syncEnd}`,
      sequence: 1,
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "codex 터미널" });
    const terminal = terminalHarness.instances.at(-1)!;
    await waitFor(() => expect(terminal.write).toHaveBeenCalledWith(`${syncStart}\u001b[2Jreplay frame${syncEnd}`));
    expect(terminal.options).toMatchObject({ scrollOnEraseInDisplay: true });

    await act(async () => {
      harness.emit({ type: "data", sessionId: codexSession.id, data: syncStart, sequence: 2 });
      harness.emit({ type: "data", sessionId: codexSession.id, data: "\u001b[", sequence: 3 });
      harness.emit({ type: "data", sessionId: codexSession.id, data: `2Jlive frame${syncEnd}`, sequence: 4 });
      harness.emit({ type: "data", sessionId: codexSession.id, data: "\u001b[2J", sequence: 5 });
    });

    expect(terminal.write).toHaveBeenCalledWith(syncStart);
    expect(terminal.write).toHaveBeenCalledWith("\u001b[2J");
    expect(terminal.write).toHaveBeenCalledWith("\u001b[");
    expect(terminal.write).toHaveBeenCalledWith(`2Jlive frame${syncEnd}`);
  });

  it("maps both copy and paste shortcuts to the native clipboard without duplicate terminal input", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    const terminal = terminalHarness.instances.at(-1)!;
    terminal.selection = "selected output";

    const copyPreventDefault = vi.fn();
    expect(
      terminal.emitKey({
        type: "keydown",
        ctrlKey: true,
        code: "KeyC",
        preventDefault: copyPreventDefault,
      }),
    ).toBe(false);
    expect(copyPreventDefault).toHaveBeenCalledOnce();
    await waitFor(() => expect(harness.api.clipboard.writeText).toHaveBeenCalledWith("selected output"));

    terminal.selection = "shift selected output";
    expect(terminal.emitKey({ type: "keydown", ctrlKey: true, shiftKey: true, code: "KeyC" })).toBe(false);
    await waitFor(() => expect(harness.api.clipboard.writeText).toHaveBeenCalledWith("shift selected output"));

    vi.mocked(harness.api.terminals.write).mockClear();
    const pastePreventDefault = vi.fn();
    expect(
      terminal.emitKey({
        type: "keydown",
        ctrlKey: true,
        code: "KeyV",
        preventDefault: pastePreventDefault,
      }),
    ).toBe(false);
    expect(pastePreventDefault).toHaveBeenCalledOnce();
    await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith("clipboard paste"));
    expect(harness.api.terminals.write).not.toHaveBeenCalled();

    expect(terminal.emitKey({ type: "keydown", ctrlKey: true, shiftKey: true, code: "KeyV" })).toBe(false);
    await waitFor(() => expect(terminal.paste).toHaveBeenCalledTimes(2));
    // With nothing selected, a plain Ctrl+C stays the terminal interrupt rather than a copy.
    terminal.selection = "";
    expect(terminal.emitKey({ type: "keydown", ctrlKey: true, code: "KeyC" })).toBe(true);
  });

  it("consumes Ctrl+Shift+C without a selection but leaves Ctrl+C available for terminal interrupt", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    const terminal = terminalHarness.instances.at(-1)!;

    expect(terminal.emitKey({ type: "keydown", ctrlKey: true, shiftKey: true, code: "KeyC" })).toBe(false);
    expect(harness.api.clipboard.writeText).not.toHaveBeenCalled();
    expect(terminal.emitKey({ type: "keydown", ctrlKey: true, code: "KeyC" })).toBe(true);
  });

  it("does not paste into a read-only terminal", async () => {
    const harness = createApi({ sessions: [{ ...powershellSession, status: "exited", pid: null, exitCode: 0 }] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    const terminal = terminalHarness.instances.at(-1)!;
    expect(terminal.emitKey({ type: "keydown", ctrlKey: true, code: "KeyV" })).toBe(false);
    await Promise.resolve();
    expect(harness.api.clipboard.readText).not.toHaveBeenCalled();
    expect(terminal.paste).not.toHaveBeenCalled();
  });

  it("does not resize after a running session transitions to exited", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "powershell 터미널" });
    await waitFor(() => expect(harness.api.terminals.resize).toHaveBeenCalled());
    vi.mocked(harness.api.terminals.resize).mockClear();

    await act(async () => {
      harness.emit({ type: "exit", sessionId: powershellSession.id, exitCode: 0 });
    });
    for (const observer of terminalHarness.resizeObservers) {
      observer([], {} as ResizeObserver);
    }
    await new Promise((resolve) => window.setTimeout(resolve, 60));

    expect(harness.api.terminals.resize).not.toHaveBeenCalled();
  });

  it("keeps the mounted terminal and final live output when a session exits", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalledOnce());
    const terminal = terminalHarness.instances.at(-1)!;

    await act(async () => {
      harness.emit({
        type: "data",
        sessionId: powershellSession.id,
        data: "final output\r\n",
        sequence: 1,
      });
      harness.emit({ type: "exit", sessionId: powershellSession.id, exitCode: 0 });
    });

    expect(terminal.write).toHaveBeenCalledWith("final output\r\n");
    expect(terminalHarness.instances).toHaveLength(1);
    expect(harness.api.terminals.attach).toHaveBeenCalledOnce();
  });

  it("keeps backup registry data visible and read-only", async () => {
    const harness = createApi({
      source: "backup",
      writable: false,
      warning: "Registry backup is in use.",
    });
    window.multiCliWork = harness.api;

    render(<App />);

    expect(await screen.findByRole("button", { name: "Atlas 폴더 선택" })).toBeInTheDocument();
    expect(screen.getByText(/Registry backup is in use/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "폴더 열기" })).toBeDisabled();
    expect(screen.queryByText("작업 영역을 불러오지 못했습니다")).not.toBeInTheDocument();
  });

  it("marks missing folder roots, offers relink, and disables new sessions until relinked", async () => {
    const harness = createApi({ missingRootProjectIds: [atlas.id] });
    vi.mocked(harness.api.projects.relink).mockResolvedValue({ ...atlas, rootPath: "D:\\restored\\atlas" });
    window.multiCliWork = harness.api;
    render(<App />);

    expect(await screen.findByText("폴더를 찾을 수 없습니다")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "새 PowerShell 세션" })).toBeDisabled();
    // The notice carries the one 다시 연결 button; the header no longer repeats it.
    expect(screen.getByRole("button", { name: "누락된 폴더 다시 연결" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "폴더 다시 연결" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Atlas 폴더 선택" }).closest(".project-row")).toHaveClass(
      "missing",
    );

    fireEvent.click(screen.getByRole("button", { name: "사이드바 접기" }));
    expect(screen.getByRole("button", { name: "Atlas 폴더 선택 (폴더 없음)" })).toHaveClass(
      "missing",
      "folder-idle",
    );

    fireEvent.click(screen.getByRole("button", { name: "누락된 폴더 다시 연결" }));
    await waitFor(() => expect(harness.api.projects.relink).toHaveBeenCalledWith(atlas.id));
    expect(screen.queryByText("폴더를 찾을 수 없습니다")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "새 PowerShell 세션" })).toBeEnabled();
  });

  it("keeps the sidebar's collapse button in the session panel's own row", async () => {
    window.multiCliWork = createApi().api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(screen.queryByText("로컬 워크스페이스")).not.toBeInTheDocument();
    const panel = screen.getByRole("region", { name: "세션 패널" });
    fireEvent.click(within(panel).getByRole("button", { name: "사이드바 접기" }));
    expect(screen.queryByRole("region", { name: "세션 패널" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "사이드바 펼치기" }));
    expect(screen.getByRole("region", { name: "세션 패널" })).toBeInTheDocument();
  });

  it("leaves the assistants' mails out of the home button's name", async () => {
    const harness = createApi();
    const now = new Date().toISOString();
    const stuck = {
      file: "2026-12-15-muse-to-duet-a.md",
      archived: false,
      taskId: null,
      parentTask: null,
      from: "muse",
      to: "duet",
      status: "blocked" as const,
      priority: null,
      title: "막힌 일감",
      sentAt: now,
      sentAtExact: true,
      updatedAt: now,
      sections: [],
    };
    harness.api.assistants.snapshot = vi.fn(async () => ({ state: "ready" as const, folder: "D:/mail", writable: true, checkedAt: now, mails: [stuck], broken: 0 }));
    window.multiCliWork = harness.api;
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    fireEvent.click(await screen.findByRole("button", { name: "홈 대시보드 열기" }));
    await waitFor(() => expect(harness.api.assistants.snapshot).toHaveBeenCalled());
    expect(await screen.findByRole("region", { name: "내 차례" })).toBeInTheDocument();
    expect(screen.queryByText("막힌 일감")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /내가 볼 일감/ })).not.toBeInTheDocument();
  });

  it("clamps a draggable sidebar between stable minimum and viewport-aware maximum widths", async () => {
    // The right-hand file explorer also reserves its default width against the same viewport, so
    // this needs headroom beyond the old single-sidebar 900px to still land on a mid-range max
    // (900 - 480 workspace - 4 resizer - 280 file explorer - 4 resizer would floor straight to 200).
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1184 });
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    const separator = screen.getByRole("separator", { name: "폴더 사이드바 크기 조절" });
    const shell = separator.parentElement!;

    fireEvent.mouseDown(separator, { clientX: 260 });
    fireEvent.mouseMove(window, { clientX: 800 });
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("416px");
    fireEvent.mouseMove(window, { clientX: 40 });
    expect(shell.style.getPropertyValue("--sidebar-width")).toBe("200px");
    fireEvent.mouseUp(window);
  });

  it("shows actionable empty, warning, and load-error states", async () => {
    const emptyHarness = createApi({ projects: [], sessions: [], warning: "Registry backup is in use." });
    window.multiCliWork = emptyHarness.api;
    const view = render(<App />);

    expect(await screen.findByText("아직 프로젝트가 없습니다")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Registry backup is in use.");

    view.unmount();
    const retryHarness = createApi();
    vi.mocked(retryHarness.api.projects.list)
      .mockRejectedValueOnce(new Error("Registry unavailable"))
      .mockResolvedValueOnce(registry());
    window.multiCliWork = retryHarness.api;
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Registry unavailable");
    fireEvent.click(screen.getByRole("button", { name: "재시도" }));
    expect(await screen.findByRole("button", { name: "Atlas 폴더 선택" })).toBeInTheDocument();
  });

  it("opens the home dashboard from the logo without disturbing the current selection", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    fireEvent.click(screen.getByRole("button", { name: "홈 대시보드 열기" }));

    expect(screen.getByRole("region", { name: "홈 대시보드" })).toBeInTheDocument();
    expect(document.querySelector(".project-row.selected")).toBeNull();
    expect(document.querySelector(".grid-pane")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    expect(screen.queryByRole("region", { name: "홈 대시보드" })).not.toBeInTheDocument();
  });

  it("reaches the project detail page from the header rather than on the folder click", async () => {
    const harness = createApi({ sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    // Clicking the folder fills the grid with its terminals — the detail page is a button away.
    await screen.findByRole("region", { name: "powershell 터미널" });
    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    expect(screen.getByRole("region", { name: "powershell 터미널" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "폴더 상세" }));

    expect(screen.getByRole("region", { name: "프로젝트 상세" })).toBeInTheDocument();
    expect(document.querySelector(".grid-pane")).toBeNull();
  });

  it("restores straight to the project detail page when a folder but no session was persisted", async () => {
    // No sessions exist at all, so the "selectedSessionId" fallback in the test harness (which
    // otherwise defaults to the first session) also resolves to null here — the folder itself is
    // still the persisted selection.
    const harness = createApi({
      sessions: [],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    expect(await screen.findByRole("region", { name: "프로젝트 상세" })).toBeInTheDocument();
    expect(screen.getByText("Atlas에서 세션 시작")).toBeInTheDocument();
  });

  /**
   * Session labels used to index a fixed provider table by kind, so a session whose agent was no
   * longer listed took the whole view down. It now falls back to the agent's id.
   */
  it("still opens a session whose agent was removed from agents.json", async () => {
    const harness = createApi({
      sessions: [removedAgentSession],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    expect(await screen.findByRole("region", { name: "opencode" })).toBeInTheDocument();
  });
});

describe("done sessions", () => {
  const doneClaude: TerminalSessionView = { ...claudeSession, followUp: "done" };
  const auto = (slots: string[]) => ({ layoutId: "auto", slots });
  /** ✓ Claude는 숨김에 있고, 작업공간과 Atlas 그리드에는 PowerShell만 있는 저장본. */
  const putAway = () => {
    const harness = createApi({
      sessions: [powershellSession, doneClaude],
      savedViews: {
        workspace: auto([powershellSession.id]),
        hiddenPanes: auto([claudeSession.id]),
        folderViews: { [atlas.id]: auto([powershellSession.id]) },
      },
    });
    // main의 attach는 지금 표시를 실은 view를 돌려준다. 기본 가짜는 Claude를 늘 표시 없는 사본으로
    // 돌려주므로, 패인이 붙는 순간 ✓가 사라진 것처럼 보이지 않게 마지막으로 저장한 표시를 싣는다.
    let claudeNow: TerminalSessionView = doneClaude;
    const saveMark = vi.mocked(harness.api.terminals.setFollowUp).getMockImplementation()!;
    vi.mocked(harness.api.terminals.setFollowUp).mockImplementation(async (input: SetFollowUpInput) => {
      const saved = await saveMark(input);
      if (saved.id === claudeSession.id) claudeNow = saved;
      return saved;
    });
    vi.mocked(harness.api.terminals.attach).mockImplementation(async (sessionId: string) => ({
      session: sessionId === claudeSession.id ? claudeNow : powershellSession,
      replay: `${sessionId} replay\r\n`,
      sequence: 0,
    }));
    return harness;
  };
  const lastSaved = (harness: ReturnType<typeof createApi>) =>
    vi.mocked(harness.api.terminals.setSlotViews).mock.lastCall?.[0];

  it("moves a session marked done to 숨김 and out of its folder grid", async () => {
    const harness = createApi({
      savedViews: {
        workspace: auto([powershellSession.id, claudeSession.id]),
        hiddenPanes: auto([]),
        folderViews: { [atlas.id]: auto([powershellSession.id, claudeSession.id]) },
      },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "Claude Code" });

    fireEvent.contextMenu(screen.getByRole("button", { name: "Claude Code 세션 열기" }), { clientX: 12, clientY: 20 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "끝냄으로 표시" }));

    await waitFor(() => {
      const saved = lastSaved(harness);
      expect(saved?.workspace.slots).toEqual([powershellSession.id]);
      expect(saved?.hiddenPanes.slots).toEqual([claudeSession.id]);
      expect(saved?.folderViews[atlas.id]?.slots).toEqual([powershellSession.id]);
    });
    expect(screen.queryByRole("region", { name: "Claude Code" })).toBeNull();
  });

  it("files a done session that no shelf lists yet under 숨김", async () => {
    const harness = createApi({
      sessions: [powershellSession, doneClaude],
      savedViews: { workspace: auto([powershellSession.id]), hiddenPanes: auto([]) },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });

    await waitFor(() => {
      const saved = lastSaved(harness);
      expect(saved?.hiddenPanes.slots).toEqual([claudeSession.id]);
      expect(saved?.workspace.slots).toEqual([powershellSession.id]);
    });
  });

  it("leaves a done session out when its folder grid catches up", async () => {
    const harness = putAway();
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "숨김 열기 (패인 1개)" }));
    await screen.findByRole("region", { name: "Claude Code" });
    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));

    await screen.findByRole("region", { name: "PowerShell" });
    expect(screen.queryByRole("region", { name: "Claude Code" })).toBeNull();
    await waitFor(() => expect(lastSaved(harness)?.folderViews[atlas.id]?.slots).not.toContain(claudeSession.id));
  });

  it("opens a done session on 숨김 instead of its folder grid", async () => {
    const harness = putAway();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });
    expect(screen.queryByRole("region", { name: "Claude Code" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Claude Code 세션 열기" }));

    expect(await screen.findByRole("region", { name: "Claude Code" })).toBeInTheDocument();
    expect(lastSaved(harness)?.folderViews[atlas.id]?.slots).toEqual([powershellSession.id]);
    expect(harness.api.terminals.setFollowUp).not.toHaveBeenCalled();

    // 알림·트레이가 main을 거쳐 여는 길도 같다.
    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Claude Code" })).toBeNull());
    act(() => harness.requestSession(claudeSession.id));

    expect(await screen.findByRole("region", { name: "Claude Code" })).toBeInTheDocument();
    expect(lastSaved(harness)?.folderViews[atlas.id]?.slots).toEqual([powershellSession.id]);
    expect(harness.api.terminals.setFollowUp).not.toHaveBeenCalled();
  });

  it("brings a session back to 작업공간 and its folder grid when its ✓ is cleared", async () => {
    const harness = putAway();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });

    fireEvent.contextMenu(screen.getByRole("button", { name: "Claude Code 세션 열기" }), { clientX: 12, clientY: 20 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "표시 지우기" }));

    await waitFor(() =>
      expect(harness.api.terminals.setFollowUp).toHaveBeenCalledWith({ sessionId: claudeSession.id, followUp: null }),
    );
    await waitFor(() => {
      const saved = lastSaved(harness);
      expect(saved?.workspace.slots).toContain(claudeSession.id);
      expect(saved?.hiddenPanes.slots).toEqual([]);
      expect(saved?.folderViews[atlas.id]?.slots).toContain(claudeSession.id);
    });
    expect(await screen.findByRole("region", { name: "Claude Code" })).toBeInTheDocument();
  });

  it("lets a remote unhide put a done session back without moving it again", async () => {
    const harness = putAway();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });

    act(() => harness.requestShelfMove(claudeSession.id, "active"));
    await waitFor(() =>
      expect(lastSaved(harness)?.workspace.slots).toEqual([powershellSession.id, claudeSession.id]),
    );

    // main이 저장본을 보고 ✓를 지울 때까지(Task 3) 렌더러는 그 자리를 건드리지 않는다.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lastSaved(harness)?.workspace.slots).toEqual([powershellSession.id, claudeSession.id]);
    expect(lastSaved(harness)?.hiddenPanes.slots).toEqual([]);

    await act(async () => {
      harness.emit({ type: "follow-up", sessionId: claudeSession.id, session: { ...claudeSession } });
    });
    expect(lastSaved(harness)?.workspace.slots).toEqual([powershellSession.id, claudeSession.id]);
    expect(lastSaved(harness)?.hiddenPanes.slots).toEqual([]);
  });

  it("keeps a second done pane put back while main clears only the first one's ✓", async () => {
    const doneCodex: TerminalSessionView = { ...codexSession, followUp: "done" };
    const harness = createApi({
      sessions: [powershellSession, doneClaude, doneCodex],
      savedViews: {
        workspace: auto([powershellSession.id]),
        hiddenPanes: auto([claudeSession.id, codexSession.id]),
        folderViews: { [atlas.id]: auto([powershellSession.id]) },
      },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });

    // 저장 한 번이 오가기 전에 두 ✓ 패인을 연달아 꺼낸다.
    act(() => harness.requestShelfMove(claudeSession.id, "active"));
    act(() => harness.requestShelfMove(codexSession.id, "active"));
    await waitFor(() =>
      expect(lastSaved(harness)?.workspace.slots).toEqual([powershellSession.id, claudeSession.id, codexSession.id]),
    );

    // main이 첫 패인의 ✓만 먼저 지웠다. 둘째 패인도 사람이 놓은 자리에 남는다.
    await act(async () => {
      harness.emit({ type: "follow-up", sessionId: claudeSession.id, session: { ...claudeSession } });
    });
    expect(lastSaved(harness)?.workspace.slots).toEqual([powershellSession.id, claudeSession.id, codexSession.id]);
    expect(lastSaved(harness)?.hiddenPanes.slots).toEqual([]);
  });

  it("files a done session the reloaded arrangement leaves out under 숨김", async () => {
    const harness = createApi({
      sessions: [powershellSession, doneClaude],
      savedViews: { workspace: auto([powershellSession.id]), hiddenPanes: auto([]) },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });
    await waitFor(() => expect(lastSaved(harness)?.hiddenPanes.slots).toEqual([claudeSession.id]));

    // 다시 읽어도 ✓ 목록은 그대로라 ✓를 치우는 효과는 돌지 않는다. 어느 선반에도 없는 ✓ 패인을
    // 숨김에 두는 것은 작업공간 따라잡기 몫이다.
    const savesBefore = vi.mocked(harness.api.terminals.setSlotViews).mock.calls.length;
    vi.mocked(harness.api.terminals.list).mockResolvedValueOnce([powershellSession, doneClaude]);
    fireEvent.click(screen.getByRole("button", { name: "작업 영역 새로고침" }));

    await waitFor(() => expect(harness.api.terminals.list).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const calls = vi.mocked(harness.api.terminals.setSlotViews).mock.calls;
      expect(calls.length).toBeGreaterThan(savesBefore);
      expect(calls.at(-1)?.[0].workspace.slots).toEqual([powershellSession.id]);
      expect(calls.at(-1)?.[0].hiddenPanes.slots).toEqual([claudeSession.id]);
    });
  });
});

describe("work project categories", () => {
  const workProject = (id: string, name: string, category: string, extra?: Partial<WorkProject>): WorkProject => ({
    id,
    name,
    category,
    status: "진행중",
    memo: "",
    localFolders: [],
    members: [],
    order: 0,
    createdAt: "2026-07-11T00:00:00.000Z",
    updatedAt: "2026-07-11T00:00:00.000Z",
    ...extra,
  });

  // The home dashboard cards carry the same aria-label, so every lookup is scoped to the sidebar.
  const groupOf = async (name: string) => {
    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    return (await within(nav).findByRole("button", { name: `${name} 프로젝트 열기` })).closest(
      ".work-project-node",
    )!;
  };

  describe("워크스페이스 프로젝트 목록", () => {
    it.each([false, true])("태그와 예전 묶기 설정(%s)이 있어도 프로젝트 순서와 폴더를 그대로 보여 준다", async (savedGrouping) => {
      if (savedGrouping) {
        localStorage.setItem("multi-cli-work.sidebar.v1", JSON.stringify({
          groupingTags: ["개인", "용역"],
          expandedWorkspaces: ["tag:개인", "tag:용역"],
        }));
      }
      const harness = createApi({
        projects: [atlas],
        sessions: [],
        workProjects: [
          workProject("wp-vsp", "가상수술계획", "개인", {
            members: [{ projectId: atlas.id, role: "repo" }],
          }),
          workProject("wp-career", "진로", "기타", { order: 1 }),
        ],
        // 워크스페이스에서 받은 태그가 있어도 프로젝트를 한 단계 더 묶지 않는다.
        projectTags: { "wp-vsp": ["용역"], "wp-career": ["개인"] },
        workspace: workspaceSnapshot(
          [VSP, CAREER],
          [
            { workProjectId: "wp-vsp", channel: "O_SMCH", shell: "24_SMCH_VSP-1" },
            { workProjectId: "wp-career", channel: "P_Personal", shell: "26_Personal_Career-1" },
          ],
        ),
      });
      window.multiCliWork = harness.api;
      render(<App />);

      const nav = await screen.findByRole("navigation", { name: "프로젝트" });
      // 업무 프로젝트는 만들 때 받은 셸 title(가상수술계획)을 이름으로 쓴다(스펙 D11).
      const group = (await within(nav).findByRole("button", { name: "가상수술계획 프로젝트 열기" })).closest(
        ".work-project-node",
      )!;
      const tree = within(nav).getByRole("tree");
      expect(group.parentElement).toBe(tree);
      expect([...tree.children].map((node) => node.querySelector(".work-project-select")?.textContent)).toEqual([
        "가상수술계획용역", "진로개인",
      ]);
      expect(within(group as HTMLElement).getByRole("button", { name: "Atlas 폴더 선택" })).toBeInTheDocument();
      expect(harness.api.projectTags.set).not.toHaveBeenCalled();
    });

    it("워크스페이스가 다시 동기화되면 재시작 없이 새 업무 프로젝트와 태그를 그린다", async () => {
      const harness = createApi({ projects: [atlas], sessions: [] });
      window.multiCliWork = harness.api;
      render(<App />);
      const nav = await screen.findByRole("navigation", { name: "프로젝트" });
      expect(within(nav).queryByRole("button", { name: "가상수술계획 프로젝트 열기" })).not.toBeInTheDocument();

      // main이 동기화로 새 업무 프로젝트와 태그를 써 둔 뒤 변경을 알린다.
      vi.mocked(harness.api.workProjects.list).mockResolvedValue({
        schemaVersion: 1,
        updatedAt: "2026-09-28T00:00:00.000Z",
        teamsSyncRoot: null,
        workProjects: {
          "wp-vsp": workProject("wp-vsp", "가상수술계획", "개인", { members: [{ projectId: atlas.id, role: "repo" }] }),
        },
      });
      vi.mocked(harness.api.projectTags.list).mockResolvedValue({
        schemaVersion: 1,
        updatedAt: "2026-09-28T00:00:00.000Z",
        tags: { "wp-vsp": ["용역"] },
      });
      act(() => harness.emitWorkspaceChanged());

      expect(await within(nav).findByRole("button", { name: "가상수술계획 프로젝트 열기" })).toBeInTheDocument();
      expect(harness.api.workspace.list).toHaveBeenCalledTimes(2);
    });

    describe("드라이브 이름에 맞추기", () => {
      const openDialog = async () => {
        const harness = createApi({
          projects: [atlas],
          sessions: [],
          workProjects: [workProject("wp-tool", "R_도구", "기타", { members: [{ projectId: atlas.id, role: "repo" }] })],
        });
        vi.mocked(harness.api.drive.alignPlan).mockResolvedValue({
          root: "G:/drive",
          available: true,
          projects: [
            {
              workProjectId: "wp-tool",
              name: "R_도구",
              category: "기타",
              folder: { name: "D_도구", code: "D" },
              aligned: false,
              relinks: [],
              displayNames: [],
              missing: [],
            },
          ],
          folders: [{ name: "D_도구", code: "D" }],
          categories: [{ code: "D", name: "회사" }],
        });
        // 적용되면 main이 이름·구분을 바꿔 둔다.
        const renamed = {
          schemaVersion: 1 as const,
          updatedAt: "2026-12-15T00:00:00.000Z",
          teamsSyncRoot: null,
          workProjects: {
            "wp-tool": workProject("wp-tool", "D_도구", "회사", { members: [{ projectId: atlas.id, role: "repo" }] }),
          },
        };
        window.multiCliWork = harness.api;
        render(<App />);
        const nav = await screen.findByRole("navigation", { name: "프로젝트" });
        await within(nav).findByRole("button", { name: "R_도구 프로젝트 열기" });
        fireEvent.click(within(nav).getByRole("button", { name: "드라이브 이름에 맞추기" }));
        const apply = await screen.findByRole("button", { name: "1개 맞추기" });
        return { harness, nav, apply, renamed };
      };

      it("사이드바에서 열어 적용하면 창을 닫고 바뀐 이름과 구분으로 다시 그린다", async () => {
        const { harness, nav, apply, renamed } = await openDialog();
        vi.mocked(harness.api.drive.align).mockImplementation(async () => {
          vi.mocked(harness.api.workProjects.list).mockResolvedValue(renamed);
        });
        const projectReads = vi.mocked(harness.api.projects.list).mock.calls.length;
        const settingsReads = vi.mocked(harness.api.settings.get).mock.calls.length;

        fireEvent.click(apply);

        expect(await within(nav).findByRole("button", { name: "D_도구 프로젝트 열기" })).toBeInTheDocument();
        expect(harness.api.drive.align).toHaveBeenCalledWith({
          projects: [{ workProjectId: "wp-tool", folder: "D_도구" }],
          categories: [{ code: "D", name: "회사" }],
          removeUnusedCategories: true,
        });
        expect(vi.mocked(harness.api.projects.list).mock.calls.length).toBeGreaterThan(projectReads);
        expect(vi.mocked(harness.api.settings.get).mock.calls.length).toBeGreaterThan(settingsReads);
        await waitFor(() => expect(screen.queryByRole("dialog", { name: /이름에 맞추기/ })).not.toBeInTheDocument());
      });

      it("중간에 실패하면 이유를 보여 주며 창을 남기고, 이미 바뀐 것은 다시 그린다", async () => {
        const { harness, nav, apply, renamed } = await openDialog();
        vi.mocked(harness.api.drive.align).mockImplementation(async () => {
          vi.mocked(harness.api.workProjects.list).mockResolvedValue(renamed);
          throw new Error("폴더를 다시 연결하지 못했습니다");
        });

        fireEvent.click(apply);

        expect(await screen.findByText("폴더를 다시 연결하지 못했습니다")).toBeInTheDocument();
        expect(screen.getByRole("dialog", { name: /이름에 맞추기/ })).toBeInTheDocument();
        expect(await within(nav).findByRole("button", { name: "D_도구 프로젝트 열기" })).toBeInTheDocument();
      });
    });

    it("프로젝트를 맨 아래 아카이브로 보내고, 아카이브의 같은 자리 버튼으로 되돌린다", async () => {
      const harness = createApi({
        projects: [atlas],
        sessions: [],
        workProjects: [
          workProject("wp-vsp", "가상수술계획", "개인", { members: [{ projectId: atlas.id, role: "repo" }] }),
          workProject("wp-career", "진로", "기타", { order: 1 }),
        ],
      });
      window.multiCliWork = harness.api;
      const view = render(<App />);

      let nav = await screen.findByRole("navigation", { name: "프로젝트" });
      await within(nav).findByRole("button", { name: "가상수술계획 프로젝트 열기" });
      // 비어 있는 아카이브는 자리를 차지하지 않는다.
      expect(within(nav).queryByRole("region", { name: "아카이브" })).not.toBeInTheDocument();

      fireEvent.click(within(nav).getByRole("button", { name: "가상수술계획 아카이브" }));

      const tree = within(nav).getByRole("tree", { name: "프로젝트 목록" });
      expect(within(tree).queryByRole("button", { name: "가상수술계획 프로젝트 열기" })).not.toBeInTheDocument();
      expect(within(tree).queryByRole("button", { name: "Atlas 폴더 선택" })).not.toBeInTheDocument();
      let archive = within(nav).getByRole("region", { name: "아카이브" });
      // 목록 맨 아래에 서고, 처음엔 접혀서 머리 줄의 개수만 보인다.
      expect(tree.compareDocumentPosition(archive) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(archive).getByRole("button", { name: "아카이브 펼치기" })).toHaveTextContent("1");
      expect(within(archive).queryByRole("button", { name: "가상수술계획 프로젝트 열기" })).not.toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem("multi-cli-work.sidebar.v1")!)).toMatchObject({
        archivedWorkProjectIds: ["wp-vsp"],
      });

      view.unmount();
      render(<App />);
      nav = await screen.findByRole("navigation", { name: "프로젝트" });
      archive = await within(nav).findByRole("region", { name: "아카이브" });
      fireEvent.click(within(archive).getByRole("button", { name: "아카이브 펼치기" }));
      const archived = within(archive).getByRole("button", { name: "가상수술계획 프로젝트 열기" }).closest(".work-project-node")!;
      expect(within(archived as HTMLElement).getByRole("button", { name: "Atlas 폴더 선택" })).toBeInTheDocument();

      fireEvent.click(within(archive).getByRole("button", { name: "가상수술계획 아카이브에서 꺼내기" }));

      expect(within(nav).queryByRole("region", { name: "아카이브" })).not.toBeInTheDocument();
      expect(
        [...within(nav).getByRole("tree", { name: "프로젝트 목록" }).children].map(
          (node) => node.querySelector(".work-project-select")?.textContent,
        ),
      ).toEqual(["가상수술계획", "진로"]);
      expect(JSON.parse(localStorage.getItem("multi-cli-work.sidebar.v1")!).archivedWorkProjectIds).toEqual([]);
    });

    it("draws the tree exactly as before when no workspace root is registered", async () => {
      const harness = createApi({
        projects: [atlas],
        sessions: [],
        workProjects: [workProject("wp-grant", "스마트팩토리 과제", "업무")],
      });
      window.multiCliWork = harness.api;
      render(<App />);

      const nav = await screen.findByRole("navigation", { name: "프로젝트" });
      await within(nav).findByRole("button", { name: "스마트팩토리 과제 프로젝트 열기" });
      expect(nav.querySelector(".tag-group-node")).toBeNull();
    });

    it("files an unassigned folder under its shell through the reverse index", async () => {
      const repo: SharedProject = { ...atlas, id: "project-vsp", rootPath: join(DEV_ROOT, "VSP_FastAPI"), displayName: "VSP_FastAPI" };
      const harness = createApi({
        projects: [repo],
        sessions: [],
        // 이 폴더는 어느 업무 프로젝트의 members에도 없다 — 방금 연 레포와 같은 상황.
        workProjects: [workProject("wp-vsp", "가상수술계획", "개인")],
        workspace: workspaceSnapshot([VSP], [
          { workProjectId: "wp-vsp", channel: "O_SMCH", shell: "24_SMCH_VSP-1" },
        ]),
      });
      window.multiCliWork = harness.api;
      render(<App />);

      const nav = await screen.findByRole("navigation", { name: "프로젝트" });
      const group = (await within(nav).findByRole("button", { name: "가상수술계획 프로젝트 열기" })).closest(
        ".work-project-node",
      )!;
      expect(within(group as HTMLElement).getByRole("button", { name: "VSP_FastAPI 폴더 선택" })).toBeInTheDocument();
    });

    it("셸 연결 업무 프로젝트도 사용자가 고친 이름으로 불린다 — 사이드바·빠른 열기·상세 화면", async () => {
      const harness = createApi({
        projects: [atlas],
        sessions: [],
        workProjects: [
          // 만들 때 title을 받았다가 사용자가 고친 이름 — 셸 title(가상수술계획)과 다르다.
          workProject("wp-vsp", "VSP 수술계획 고도화", "개인", {
            members: [{ projectId: atlas.id, role: "repo" }],
          }),
        ],
        workspace: workspaceSnapshot([VSP], [
          { workProjectId: "wp-vsp", channel: "O_SMCH", shell: "24_SMCH_VSP-1" },
        ]),
      });
      window.multiCliWork = harness.api;
      render(<App />);

      const nav = await screen.findByRole("navigation", { name: "프로젝트" });
      const open = await within(nav).findByRole("button", { name: "VSP 수술계획 고도화 프로젝트 열기" });
      expect(within(nav).queryByRole("button", { name: "가상수술계획 프로젝트 열기" })).not.toBeInTheDocument();

      fireEvent.keyDown(window, { key: "p", ctrlKey: true });
      const dialog = await screen.findByRole("dialog", { name: "빠른 열기" });
      fireEvent.change(within(dialog).getByRole("textbox", { name: "빠른 열기 검색" }), {
        target: { value: "고도화" },
      });
      expect(await within(dialog).findByText("VSP 수술계획 고도화")).toBeInTheDocument();
      fireEvent.keyDown(within(dialog).getByRole("textbox", { name: "빠른 열기 검색" }), { key: "Escape" });

      fireEvent.click(open);
      expect(await screen.findByRole("heading", { name: "VSP 수술계획 고도화" })).toBeInTheDocument();
    });

    it("_archive로 옮겨진 v2 Project도 저장된 링크(channel projects)로 제 셸을 찾는다", async () => {
      const bolt: SharedProject = { ...atlas, id: "project-bolt", rootPath: join(DEV_ROOT, "bolt"), displayName: "bolt" };
      // 만들 때는 projects/<key>였다 — 링크는 그대로 두고 셸만 _archive 아래로 옮겨졌다.
      const archived = {
        ...shellInfo("projects/_archive", "PRJ-0017-secondbrain", "세컨드브레인", ["bolt"]),
        groupLabel: "개인",
        status: "archived",
        archived: true,
      };
      const harness = createApi({
        projects: [bolt],
        sessions: [],
        // bolt는 어느 members에도 없다 — 역인덱스만이 제자리를 찾아 줄 수 있다.
        workProjects: [workProject("wp-sb", "세컨드브레인", "개인")],
        projectTags: { "wp-sb": ["개인"] },
        workspace: workspaceSnapshot([archived], [
          { workProjectId: "wp-sb", channel: "projects", shell: "PRJ-0017-secondbrain" },
        ]),
      });
      window.multiCliWork = harness.api;
      render(<App />);

      const nav = await screen.findByRole("navigation", { name: "프로젝트" });
      const group = (await within(nav).findByRole("button", { name: "세컨드브레인 프로젝트 열기" })).closest(
        ".work-project-node",
      )!;
      expect(group.parentElement).toBe(within(nav).getByRole("tree"));
      expect(within(group as HTMLElement).getByRole("button", { name: "bolt 폴더 선택" })).toBeInTheDocument();
    });
  });

  it("gives each 구분 its own accent class, and the rail covers the folders inside", async () => {
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [],
      workProjects: [
        workProject("wp-grant", "스마트팩토리 과제", "업무", {
          members: [{ projectId: atlas.id, role: "repo" }],
        }),
        workProject("wp-vendor", "A사 관제", "개인", { order: 1 }),
      ],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const grant = await groupOf("스마트팩토리 과제");
    expect(grant).toHaveClass("accent-1", "categorized");
    // The folder sits inside the group node, so the rail on that node runs past it.
    expect(grant.querySelector(".project-row")).toBeInTheDocument();
    expect(await groupOf("A사 관제")).toHaveClass("accent-4");
  });

  it("업무 프로젝트 행에 태그 칩을 달고, 넘치면 +N으로 접는다", async () => {
    const harness = createApi({
      projects: [atlas],
      sessions: [],
      workProjects: [
        workProject("wp-vsp", "가상수술계획", "개인", {
          members: [{ projectId: atlas.id, role: "repo" }],
        }),
      ],
      projectTags: { "wp-vsp": ["용역", "긴급", "고객사", "내부"] },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    const button = await within(nav).findByRole("button", { name: "가상수술계획 프로젝트 열기" });
    // 4개 중 3개만 칩으로 서고, 나머지는 +1 배지로 접힌다 — 그래도 버튼의 접근성 이름은 그대로다.
    expect(button.querySelectorAll(".tag-chip")).toHaveLength(3);
    expect(button.querySelector(".tag-chip-more")).toHaveTextContent("+1");
    expect(button).toHaveAccessibleName("가상수술계획 프로젝트 열기");
  });

  /** A session name says nothing about where the session lives; the line above it does. */
  it("opens a pane header with the folder the session runs in and the work project that owns it", async () => {
    const harness = createApi({
      projects: [atlas],
      sessions: [powershellSession],
      workProjects: [
        workProject("wp-grant", "스마트팩토리 과제", "업무", {
          members: [{ projectId: atlas.id, role: "repo" }],
        }),
      ],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));

    const header = (await screen.findByRole("region", { name: "PowerShell" })).querySelector(".pane-header")!;
    const context = header.querySelector(".pane-context")!;
    expect(context).toHaveTextContent("Atlas");
    expect(context).toHaveTextContent("스마트팩토리 과제");
    expect(context).toHaveAttribute("title", "Atlas · 스마트팩토리 과제");
    expect(header).toHaveClass("accent-1");
  });

  it("marks a member folder with what it holds — GitHub for 레포, the docs icon its path calls for", async () => {
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [],
      workProjects: [
        workProject("wp-grant", "스마트팩토리 과제", "업무", {
          members: [
            { projectId: atlas.id, role: "repo" },
            { projectId: dashboard.id, role: "docs" },
          ],
        }),
      ],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const group = (await groupOf("스마트팩토리 과제")) as HTMLElement;
    const folder = (name: string) => within(group).getByRole("button", { name: `${name} 폴더 선택` });

    expect(folder("Atlas").querySelector(".brand-icon-github")).toBeInTheDocument();
    // 문서 아이콘은 경로가 정한다(docs-folder-icon.test.ts) — 드라이브·팀즈 밖의 폴더는 일반 문서 아이콘이다.
    expect(folder("Dashboard").querySelector(".brand-icon-docs")).toBeInTheDocument();
  });

  it("구분 순서가 먼저고 그 안에서는 만든 순서이며, 같은 구분 안에서만 끌어 옮긴다", async () => {
    const harness = createApi({
      projects: [atlas],
      sessions: [],
      workProjects: [
        workProject("wp-etc", "기타 일", "기타", { order: null, createdAt: "2026-07-01T00:00:00.000Z" }),
        workProject("wp-late", "나중 업무", "업무", { order: null, createdAt: "2026-07-12T00:00:00.000Z" }),
        workProject("wp-early", "먼저 업무", "업무", { order: null, createdAt: "2026-07-10T00:00:00.000Z" }),
      ],
    });
    vi.mocked(harness.api.workProjects.reorder).mockResolvedValue(await harness.api.workProjects.list());
    window.multiCliWork = harness.api;
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    await within(nav).findByRole("button", { name: "기타 일 프로젝트 열기" });
    const names = () =>
      [...nav.querySelectorAll(".work-project-select .project-name")].map((node) => node.textContent);
    expect(names()).toEqual(["먼저 업무", "나중 업무", "기타 일"]);

    const row = (name: string) =>
      within(nav).getByRole("button", { name: `${name} 프로젝트 열기` }).closest(".work-project-row") as HTMLElement;
    const store = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => store.set(type, value),
      getData: (type: string) => store.get(type) ?? "",
      dropEffect: "move",
      effectAllowed: "move",
      types: ["text/plain"],
    };

    // 다른 구분 자리에는 내려놓을 수 없다.
    fireEvent.dragStart(row("기타 일"), { dataTransfer });
    fireEvent.dragOver(row("먼저 업무"), { dataTransfer });
    fireEvent.drop(row("먼저 업무"), { dataTransfer });
    expect(harness.api.workProjects.reorder).not.toHaveBeenCalled();

    // 같은 구분 안에서는 옮긴다(jsdom의 행 높이가 0이라 늘 "뒤"에 떨어진다).
    fireEvent.dragStart(row("먼저 업무"), { dataTransfer });
    fireEvent.dragOver(row("나중 업무"), { dataTransfer });
    expect(row("나중 업무")).toHaveClass("drop-after");
    fireEvent.drop(row("나중 업무"), { dataTransfer });
    await waitFor(() =>
      expect(harness.api.workProjects.reorder).toHaveBeenCalledWith(["wp-late", "wp-early", "wp-etc"]),
    );
  });

  it("leaves a 미분류 folder on the plain folder icon, having no role to brand it with", async () => {
    const harness = createApi({
      projects: [atlas],
      sessions: [],
      workProjects: [workProject("wp-grant", "스마트팩토리 과제", "업무")],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const folder = await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(folder.querySelector(".brand-icon-github")).not.toBeInTheDocument();
    expect(folder.querySelector(".brand-icon-teams")).not.toBeInTheDocument();
    expect(folder.querySelector("svg")).toBeInTheDocument();
  });

  it("leaves the 구분 to the colour in the sidebar, spelling it out on the home card instead", async () => {
    const harness = createApi({
      projects: [],
      sessions: [],
      workProjects: [workProject("wp-product", "사내 제품", "연구")],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const group = (await groupOf("사내 제품")) as HTMLElement;
    expect(group).toHaveClass("accent-3");
    // groupOf scopes to the sidebar nav, so the home card's chip cannot satisfy this.
    expect(within(group).queryByText("연구")).not.toBeInTheDocument();
    // The word itself still exists on screen — just not in the sidebar.
    expect(screen.getByText("연구")).toHaveClass("category-chip");
  });

  it("설정 목록에 없는 구분은 회색으로 남는다", async () => {
    const harness = createApi({
      projects: [],
      sessions: [],
      workProjects: [workProject("wp-legacy", "사내연구 과제", "사내연구")],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    expect(await groupOf("사내연구 과제")).toHaveClass("category-etc");
  });

  it("recolours the rail the moment the settings list changes", async () => {
    const harness = createApi({
      projects: [],
      sessions: [],
      workProjects: [workProject("wp-grant", "스마트팩토리 과제", "업무")],
    });
    window.multiCliWork = harness.api;
    render(<App />);
    expect(await groupOf("스마트팩토리 과제")).toHaveClass("accent-1");

    act(() => {
      harness.emitSettings({
        ...DEFAULT_SETTINGS,
        projects: { categories: [{ name: "업무", color: 6 }], defaultCategory: "업무", folderTemplates: [] },
      });
    });
    await waitFor(async () => expect(await groupOf("스마트팩토리 과제")).toHaveClass("accent-6"));
  });

  it("dims a 완료 group so live work stays in front", async () => {
    const harness = createApi({
      projects: [],
      sessions: [],
      workProjects: [
        workProject("wp-done", "종료된 과제", "업무", { status: "완료" }),
        workProject("wp-live", "진행 과제", "업무", { order: 1 }),
      ],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    expect(await groupOf("종료된 과제")).toHaveClass("dormant");
    expect(await groupOf("진행 과제")).not.toHaveClass("dormant");
  });

  it("gives the home dashboard card the same accent as the sidebar group", async () => {
    const harness = createApi({
      projects: [],
      sessions: [],
      workProjects: [
        workProject("wp-vendor", "A사 관제", "개인"),
        workProject("wp-done", "종료된 과제", "기타", { status: "보관", order: 1 }),
      ],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const home = within(await screen.findByRole("region", { name: "업무 프로젝트" }));
    const card = (await home.findByRole("button", { name: "A사 관제 프로젝트 열기" })).closest(
      ".work-project-card",
    )!;
    expect(card).toHaveClass("accent-4");
    expect(card).not.toHaveClass("dormant");
    // 기타 is a listed default (palette 5, the grey), not the unlisted fallback.
    expect(
      home.getByRole("button", { name: "종료된 과제 프로젝트 열기" }).closest(".work-project-card"),
    ).toHaveClass("accent-5", "dormant");
  });

  it("leaves the tree unrailed when no work project exists at all", async () => {
    const harness = createApi({ projects: [atlas], sessions: [] });
    window.multiCliWork = harness.api;
    render(<App />);

    const node = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".work-project-node")!;
    expect(node).not.toHaveClass("categorized");
  });
});

describe("file viewer", () => {
  const markdownEntry: FileTreeEntry = {
    name: "README.md",
    relativePath: "README.md",
    kind: "file",
    extension: "md",
    executable: false,
    mtimeMs: 0,
  };

  it("opens an explorer file with its associated program on a double click, not a single click", async () => {
    const harness = createApi({ sessions: [] });
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([markdownEntry]);
    window.multiCliWork = harness.api;
    render(<App />);

    const row = await screen.findByRole("button", { name: "README.md" });
    fireEvent.click(row);
    expect(harness.api.workspaceFiles.openEntry).not.toHaveBeenCalled();

    fireEvent.doubleClick(row);
    await waitFor(() =>
      expect(harness.api.workspaceFiles.openEntry).toHaveBeenCalledWith(
        { kind: "project", id: atlas.id },
        "README.md",
        { confirmedRun: false },
      ),
    );
    expect(harness.api.workspaceFiles.readFile).not.toHaveBeenCalled();
  });

  it("serializes rapid Markdown task saves and keeps a failed optimistic change retryable", async () => {
    const harness = createApi({ sessions: [] });
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([markdownEntry]);
    vi.mocked(harness.api.workspaceFiles.readFile).mockResolvedValue({
      relativePath: "README.md",
      encoding: "utf8",
      content: "- [ ] first\n- [ ] second\n",
      truncated: false,
      sizeBytes: 27,
    });
    const writes: Array<{ content: string; resolve(): void; reject(error: Error): void }> = [];
    vi.mocked(harness.api.workspaceFiles.writeFile).mockImplementation((_target, _path, content) =>
      new Promise<void>((resolve, reject) => writes.push({ content, resolve, reject })),
    );
    window.multiCliWork = harness.api;
    render(<App />);

    await openFileInApp("README.md");
    const first = (await screen.findAllByRole("checkbox"))[0];
    fireEvent.click(first);
    await waitFor(() => expect(writes).toHaveLength(1));
    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    expect(writes).toHaveLength(1);
    expect(screen.getAllByRole<HTMLInputElement>("checkbox").every((box) => box.checked)).toBe(true);

    await act(async () => writes[0].resolve());
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes.map((write) => write.content)).toEqual([
      "- [x] first\n- [ ] second\n",
      "- [x] first\n- [x] second\n",
    ]);
    await act(async () => writes[1].reject(new Error("disk full")));

    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
    expect(screen.getAllByRole<HTMLInputElement>("checkbox").every((box) => box.checked)).toBe(true);
    const retry = screen.getByRole("button", { name: "저장" });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() => expect(writes).toHaveLength(3));
    await act(async () => writes[2].resolve());
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
  });

  it("opens normalized relative Markdown links in an existing file-tab flow", async () => {
    const harness = createApi({ sessions: [] });
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([markdownEntry]);
    vi.mocked(harness.api.workspaceFiles.readFile).mockImplementation(async (_target, relativePath) => ({
      relativePath,
      encoding: "utf8",
      content: relativePath === "README.md" ? "[Guide](docs/guide.md)" : "# Guide title",
      truncated: false,
      sizeBytes: 24,
    }));
    window.multiCliWork = harness.api;
    render(<App />);

    await openFileInApp("README.md");
    fireEvent.click(await screen.findByRole("link", { name: "Guide" }));
    expect(await screen.findByRole("heading", { name: "Guide title" })).toBeInTheDocument();
    expect(harness.api.workspaceFiles.readFile).toHaveBeenLastCalledWith(
      { kind: "project", id: atlas.id },
      "docs/guide.md",
    );

    // Back to README through its sidebar row, where every open document is listed. The row focuses
    // the pane the document already has; it must not read the file off disk a second time.
    fireEvent.click(screen.getByRole("button", { name: "README.md 문서 열기" }));
    fireEvent.click(await screen.findByRole("link", { name: "Guide" }));
    expect(harness.api.workspaceFiles.readFile).toHaveBeenCalledTimes(2);
  });

  /**
   * A document is a pane like any other, so it is listed where panes are listed — in the session
   * panel, carrying the folder it was opened from. Its secondary action puts it on the hidden shelf
   * without closing the document.
   */
  it("lists an opened document in the session panel with its folder, and hides it from there", async () => {
    const harness = createApi({ sessions: [] });
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([markdownEntry]);
    vi.mocked(harness.api.workspaceFiles.readFile).mockResolvedValue({
      relativePath: "README.md",
      encoding: "utf8",
      content: "# Readme",
      truncated: false,
      sizeBytes: 9,
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await openFileInApp("README.md");
    // 패널 행은 `패인 열기`다 — 같은 문서가 트리에도 `문서 열기`로 서므로 이름이 갈린다(R8).
    const row = await screen.findByRole("button", { name: "README.md 패인 열기" });
    expect(row.closest(".session-panel")).not.toBeNull();
    expect(within(row).getByText("Atlas")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "README.md 작업공간에서 숨기기" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "README.md 패인 열기" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "숨김 열기 (패인 1개)" })).toBeInTheDocument();
    expect(document.querySelector('.grid-pane[aria-label="README.md"]')).toBeInTheDocument();
  });

  /**
   * 같은 문서가 트리에도 선다 — 어느 폴더에서 연 것인지가 그 자리로 말해진다. 트리 행의 ✕는
   * 패널의 눈 버튼과 달리 문서를 정말 닫는다.
   */
  it("hangs an opened document under its folder in the tree, and closes it from there", async () => {
    const harness = createApi({ sessions: [] });
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([markdownEntry]);
    vi.mocked(harness.api.workspaceFiles.readFile).mockResolvedValue({
      relativePath: "README.md",
      encoding: "utf8",
      content: "# Readme",
      truncated: false,
      sizeBytes: 9,
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await openFileInApp("README.md");
    const row = await screen.findByRole("button", { name: "README.md 문서 열기" });
    expect(row.closest(".session-tree")).toBeTruthy();
    expect(
      within(screen.getByRole("navigation", { name: "프로젝트" })).getByRole("group", { name: "Atlas 패인" }),
    ).toContainElement(row);

    fireEvent.click(screen.getByRole("button", { name: "README.md 닫기" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "README.md 문서 열기" })).not.toBeInTheDocument(),
    );
    // 닫힌 문서는 패널에서도 사라진다 — 숨기기와 달리 패인 자체가 없어진다.
    expect(screen.queryByRole("button", { name: "README.md 패인 열기" })).not.toBeInTheDocument();
  });

  /**
   * A tab id is derived from the file's path, so a rename in the explorer would otherwise strand the
   * pane under an id nothing points at. The open document follows the file instead — without being
   * read off disk again.
   */
  it("follows an explorer rename with the open tab", async () => {
    const harness = createApi({ sessions: [] });
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([markdownEntry]);
    vi.mocked(harness.api.workspaceFiles.readFile).mockResolvedValue({
      relativePath: "README.md",
      encoding: "utf8",
      content: "# Readme",
      truncated: false,
      sizeBytes: 9,
    });
    vi.mocked(harness.api.workspaceFiles.rename).mockResolvedValue("GUIDE.md");
    window.multiCliWork = harness.api;
    render(<App />);

    await openFileInApp("README.md");
    await screen.findByRole("button", { name: "README.md 문서 열기" });

    fireEvent.contextMenu(screen.getByRole("button", { name: "README.md" }), { clientX: 8, clientY: 8 });
    fireEvent.click(screen.getByRole("menuitem", { name: "이름 변경" }));
    const field = await screen.findByLabelText("파일 이름");
    fireEvent.change(field, { target: { value: "GUIDE.md" } });
    fireEvent.submit(field);

    expect(await screen.findByRole("button", { name: "GUIDE.md 문서 열기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "README.md 문서 열기" })).not.toBeInTheDocument();
    expect(harness.api.workspaceFiles.readFile).toHaveBeenCalledTimes(1);
  });

  it("closes the tab of a file the explorer moved to the trash", async () => {
    const harness = createApi({ sessions: [] });
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([markdownEntry]);
    vi.mocked(harness.api.workspaceFiles.readFile).mockResolvedValue({
      relativePath: "README.md",
      encoding: "utf8",
      content: "# Readme",
      truncated: false,
      sizeBytes: 9,
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await openFileInApp("README.md");
    await screen.findByRole("button", { name: "README.md 문서 열기" });

    fireEvent.contextMenu(screen.getByRole("button", { name: "README.md" }), { clientX: 8, clientY: 8 });
    fireEvent.click(screen.getByRole("menuitem", { name: "삭제" }));
    const dialog = await screen.findByRole("dialog", { name: "휴지통으로 이동" });
    fireEvent.click(within(dialog).getByRole("button", { name: "휴지통으로 이동" }));

    await waitFor(() =>
      expect(harness.api.workspaceFiles.trash).toHaveBeenCalledWith({ kind: "project", id: atlas.id }, "README.md"),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "README.md 문서 열기" })).not.toBeInTheDocument(),
    );
  });

  it("saves ordinary UTF-8 text with the shared dirty and saving states", async () => {
    const harness = createApi({ sessions: [] });
    const notes: FileTreeEntry = {
      name: "notes.txt",
      relativePath: "notes.txt",
      kind: "file",
      extension: "txt",
      executable: false,
      mtimeMs: 0,
    };
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([notes]);
    vi.mocked(harness.api.workspaceFiles.readFile).mockResolvedValue({
      relativePath: "notes.txt",
      encoding: "utf8",
      content: "old",
      truncated: false,
      sizeBytes: 3,
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await openFileInApp("notes.txt");
    fireEvent.change(await screen.findByRole("textbox", { name: "notes.txt 편집" }), { target: { value: "new" } });
    const save = screen.getByRole("button", { name: "저장" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(harness.api.workspaceFiles.writeFile).toHaveBeenCalledWith(
      { kind: "project", id: atlas.id },
      "notes.txt",
      "new",
    ));
    await waitFor(() => expect(screen.getByRole("button", { name: "저장" })).toBeDisabled());
  });
});

describe("quick open palette", () => {
  it("opens on Ctrl+P, jumps to the matched session, and closes on Escape", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    const input = await screen.findByRole("textbox", { name: "빠른 열기 검색" });
    fireEvent.change(input, { target: { value: "claude" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.queryByRole("dialog", { name: "빠른 열기" })).not.toBeInTheDocument();
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalledWith(claudeSession.id, PANE_SIZE));

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "빠른 열기 검색" }), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "빠른 열기" })).not.toBeInTheDocument();
  });

  it("lists folders alongside sessions, and the commands under Ctrl+Shift+P", async () => {
    const harness = createApi({ projects: [atlas, dashboard] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "빠른 열기" });
    const input = within(dialog).getByRole("textbox", { name: "빠른 열기 검색" });

    fireEvent.change(input, { target: { value: "dash" } });
    fireEvent.keyDown(input, { key: "Enter" });
    // A folder opens into its grid, which is empty here — every session belongs to Atlas.
    expect(await screen.findByText("Dashboard에서 시작")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    const reopened = await screen.findByRole("dialog", { name: "빠른 열기" });
    fireEvent.change(within(reopened).getByRole("textbox", { name: "빠른 열기 검색" }), {
      target: { value: "홈 대시보드" },
    });
    fireEvent.keyDown(within(reopened).getByRole("textbox", { name: "빠른 열기 검색" }), { key: "Enter" });
    expect(screen.getByRole("region", { name: "홈 대시보드" })).toBeInTheDocument();
  });

  it("finds a work project by #tag and opens its detail page", async () => {
    const workProject: WorkProject = {
      id: "wp-personal",
      name: "진로",
      category: "기타",
      status: "진행중",
      memo: "",
      localFolders: [],
      members: [],
      order: 0,
      createdAt: "2026-07-11T00:00:00.000Z",
      updatedAt: "2026-07-11T00:00:00.000Z",
    };
    const harness = createApi({
      projects: [atlas],
      workProjects: [workProject],
      projectTags: { "wp-personal": ["개인"] },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "빠른 열기" });
    const input = within(dialog).getByRole("textbox", { name: "빠른 열기 검색" });

    fireEvent.change(input, { target: { value: "#개인" } });
    expect(await within(dialog).findByText("진로")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByRole("region", { name: "업무 프로젝트 상세" })).toBeInTheDocument();
  });
});

describe("unread badges", () => {
  it("rolls an off-screen session's wait up onto its folder row, and clears it afterwards", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    // Claude Code sits behind the grid here, so the folder row is the only place left to say so.
    act(() => harness.emitAttention({ [claudeSession.id]: "approval" }));

    expect(screen.getByRole("status", { name: "승인 대기 세션 있음" })).toHaveClass(
      "unread-approval",
    );

    act(() => harness.emitAttention({}));

    expect(screen.queryByRole("status", { name: "승인 대기 세션 있음" })).not.toBeInTheDocument();
  });

  it("keeps input and approval waits neutral while showing their distinct folder alerts", async () => {
    const input: TerminalSessionView = { ...powershellSession, status: "awaiting-input" };
    const approval: TerminalSessionView = {
      ...claudeSession,
      id: "session-dashboard-approval",
      projectId: dashboard.id,
      cwd: dashboard.rootPath,
      status: "awaiting-approval",
      pid: 4201,
      exitCode: null,
    };
    const harness = createApi({ projects: [atlas, dashboard], sessions: [input, approval] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Dashboard 폴더 선택" });

    act(() => harness.emitAttention({ [input.id]: "input", [approval.id]: "approval" }));

    const atlasRow = screen.getByRole("button", { name: "Atlas 폴더 선택" }).closest(".project-row") as HTMLElement;
    const dashboardRow = screen.getByRole("button", { name: "Dashboard 폴더 선택" }).closest(".project-row") as HTMLElement;
    expect(atlasRow).toHaveClass("folder-idle");
    expect(dashboardRow).toHaveClass("folder-idle");
    expect(within(atlasRow).getByRole("status", { name: "입력 대기 세션 있음" })).toHaveClass(
      "unread-input",
    );
    expect(within(dashboardRow).getByRole("status", { name: "승인 대기 세션 있음" })).toHaveClass(
      "unread-approval",
    );
  });
});

describe("notification navigation", () => {
  it("selects and reveals the session requested by main", async () => {
    const harness = createApi({ sessions: [powershellSession, claudeSession] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });

    act(() => harness.requestSession(claudeSession.id));

    await waitFor(() => expect(harness.api.terminals.select).toHaveBeenLastCalledWith(atlas.id, claudeSession.id));
    expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Claude Code");
  });

  it("moves a session between shelves when a remote screen asks, and saves it", async () => {
    const harness = createApi({
      savedViews: {
        workspace: { layoutId: "auto", slots: [powershellSession.id, claudeSession.id] },
        hiddenPanes: { layoutId: "auto", slots: [] },
      },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });

    act(() => harness.requestShelfMove(claudeSession.id, "hidden"));
    await waitFor(() =>
      expect(harness.api.terminals.setSlotViews).toHaveBeenLastCalledWith(
        expect.objectContaining({
          workspace: { layoutId: "auto", slots: [powershellSession.id] },
          hiddenPanes: { layoutId: "auto", slots: [claudeSession.id] },
        }),
      ),
    );

    act(() => harness.requestShelfMove(claudeSession.id, "active"));
    await waitFor(() =>
      expect(harness.api.terminals.setSlotViews).toHaveBeenLastCalledWith(
        expect.objectContaining({
          workspace: { layoutId: "auto", slots: [powershellSession.id, claudeSession.id] },
          hiddenPanes: { layoutId: "auto", slots: [] },
        }),
      ),
    );

    // An id this window does not know is ignored rather than becoming a phantom pane.
    vi.mocked(harness.api.terminals.setSlotViews).mockClear();
    act(() => harness.requestShelfMove("session-unknown", "hidden"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(harness.api.terminals.setSlotViews).not.toHaveBeenCalled();
  });

  it("publishes only the theme and the session names for remote screens", async () => {
    const harness = createApi({ sessions: [powershellSession, claudeSession] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });
    const lastMirror = () => vi.mocked(harness.api.remote.publishMirror).mock.lastCall?.[0];

    await waitFor(() =>
      expect(lastMirror()).toEqual({
        theme: expect.stringMatching(/^(dark|light)$/),
        labels: { [powershellSession.id]: "PowerShell", [claudeSession.id]: "Claude Code" },
      }),
    );
  });

  it("jumps to the waiting session with Ctrl+Shift+U and with the title bar mark", async () => {
    const harness = createApi({ sessions: [powershellSession, { ...claudeSession, status: "working", pid: 4200 }] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "PowerShell" });

    act(() => harness.emit({ type: "status", sessionId: claudeSession.id, status: "awaiting-approval" }));
    fireEvent.keyDown(window, { key: "U", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(harness.api.terminals.select).toHaveBeenLastCalledWith(atlas.id, claudeSession.id));
    expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Claude Code");

    fireEvent.click(screen.getByRole("button", { name: "PowerShell 세션 열기" }));
    await act(async () => {
      harness.emitAttention({ [claudeSession.id]: "approval" });
    });
    fireEvent.click(screen.getByRole("button", { name: "승인을 기다리는 세션이 있습니다" }));
    await waitFor(() =>
      expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Claude Code"),
    );
  });
});

const atlasWorktree: SharedWorktree = {
  id: "worktree-1",
  projectId: atlas.id,
  path: "C:\\work\\atlas-wt\\feature-x",
  branch: "feature-x",
  createdAt: "2026-07-13T00:00:00.000Z",
  updatedAt: "2026-07-13T00:00:00.000Z",
};

describe("세션 패널", () => {
  const approvalSession: TerminalSessionView = {
    ...powershellSession,
    id: "session-approval",
    name: "승인 필요",
    status: "awaiting-approval",
    updatedAt: "2026-07-11T00:30:00.000Z",
  };
  const workingSession: TerminalSessionView = {
    ...powershellSession,
    id: "session-working",
    name: "돌아가는 중",
    status: "working",
    updatedAt: "2026-07-11T03:00:00.000Z",
  };
  const panel = () => screen.getByRole("region", { name: "세션 패널" });
  // 패널 행의 동사는 `패인 열기`다 — 트리에도 같은 세션의 행이 `세션 열기`로 서니까(R8).
  const rows = () =>
    within(panel())
      .getAllByRole("button", { name: /패인 열기/ })
      .map((button) => button.getAttribute("aria-label"));

  it("상단에서 작업공간 선반을 대체하고 숨김 패인은 제외한다", async () => {
    const harness = createApi({
      savedViews: {
        workspace: { layoutId: "auto", slots: [powershellSession.id] },
        hiddenPanes: { layoutId: "auto", slots: [claudeSession.id] },
      },
    });
    window.multiCliWork = harness.api;
    const { container } = render(<App />);

    const sessionPanel = await screen.findByRole("region", { name: "세션 패널" });
    const projectNavigation = screen.getByRole("navigation", { name: "프로젝트" });
    expect(sessionPanel.compareDocumentPosition(projectNavigation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^작업공간 열기/ })).not.toBeInTheDocument();
    expect(within(sessionPanel).getByRole("button", { name: "PowerShell 패인 열기" })).toBeInTheDocument();
    expect(within(sessionPanel).queryByRole("button", { name: "Claude Code 패인 열기" })).not.toBeInTheDocument();

    fireEvent.click(within(sessionPanel).getByRole("button", { name: "세션 작업공간 열기 (패인 1개)" }));
    expect([...container.querySelectorAll(".workspace-grid .grid-pane")].map((pane) => pane.getAttribute("aria-label"))).toEqual([
      "PowerShell",
    ]);
  });

  it("작업공간 슬롯 순서로 세션을 놓고, 폴더 소속과 대기 수를 단다", async () => {
    const harness = createApi({ sessions: [workingSession, powershellSession, approvalSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "세션 패널" });
    expect(rows()).toEqual(["돌아가는 중 패인 열기", "PowerShell 패인 열기", "승인 필요 패인 열기"]);
    // 소속은 폴더가 바뀌는 첫 행에만 적고, 이어지는 같은 폴더 행은 title로만 말한다 — 이름에 폭을 준다.
    const first = within(panel()).getByRole("button", { name: "돌아가는 중 패인 열기" });
    expect(within(first).getByText("Atlas")).toBeInTheDocument();
    const row = within(panel()).getByRole("button", { name: "승인 필요 패인 열기" });
    expect(within(row).queryByText("Atlas")).not.toBeInTheDocument();
    expect(row).toHaveAttribute("title", expect.stringContaining("Atlas"));
    expect(within(panel()).getByText("대기 1")).toBeInTheDocument();
    // 같은 세션이 트리에도 서지만 이름의 동사가 다르고 순서도 다르다 — 위는 "지금 화면에 모은
    // 것"을 급한 순으로, 아래는 "어느 폴더의 것"을 만든 순으로 세운다. (파일 탐색기도 tree라서
    // 사이드바 안으로 좁힌다.)
    const tree = within(screen.getByRole("navigation", { name: "프로젝트" })).getByRole("tree");
    expect(
      within(tree)
        .getAllByRole("button", { name: /세션 열기/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["승인 필요 세션 열기", "PowerShell 세션 열기", "돌아가는 중 세션 열기"]);
    expect(within(tree).queryByRole("button", { name: /패인 열기/ })).not.toBeInTheDocument();
  });

  it("도구 세션이 '도구' 소속으로 같은 패널에 서고, 별도 도구 그룹은 없다", async () => {
    const harness = createApi({ sessions: [powershellSession, toolSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "세션 패널" });
    const row = within(panel()).getByRole("button", { name: "Claude Code 업데이트 패인 열기" });
    expect(within(row).getByText("도구")).toBeInTheDocument();
    expect(document.querySelector(".tools-group")).toBeNull();
  });

  it("예전 '여기' 설정을 무시하고 전체·대기를 전환하며 폴더를 바꿔도 세션을 유지한다", async () => {
    localStorage.setItem("multi-cli-work.sidebar.v1", JSON.stringify({ sessionScope: "here" }));
    const dashboardSession: TerminalSessionView = {
      ...powershellSession,
      id: "session-dashboard",
      name: "대시보드 작업",
      projectId: dashboard.id,
      cwd: dashboard.rootPath,
      status: "awaiting-input",
    };
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession, dashboardSession],
      selection: { selectedProjectId: atlas.id, selectedSessionId: powershellSession.id },
    });
    window.multiCliWork = harness.api;
    const { unmount } = render(<App />);

    await screen.findByRole("region", { name: "세션 패널" });
    await within(panel()).findByRole("button", { name: "PowerShell 패인 열기" });
    expect(rows()).toHaveLength(2);
    expect(within(panel()).queryByRole("button", { name: "여기" })).not.toBeInTheDocument();
    fireEvent.click(within(panel()).getByRole("button", { name: "대기" }));
    expect(rows()).toEqual(["대시보드 작업 패인 열기"]);
    expect(within(panel()).getByRole("button", { name: "전체" })).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "홈 대시보드 열기" }));
    expect(rows()).toEqual(["대시보드 작업 패인 열기"]);

    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    expect(rows()).toEqual(["대시보드 작업 패인 열기"]);
    fireEvent.click(within(panel()).getByRole("button", { name: "전체" }));
    expect(rows()).toHaveLength(2);
    expect(within(panel()).getByRole("button", { name: "대기" })).toHaveAttribute("aria-pressed", "false");
    expect(JSON.parse(localStorage.getItem("multi-cli-work.sidebar.v1") ?? "{}").sessionWaitingOnly).toBe(false);

    unmount();
    render(<App />);
    await screen.findByRole("region", { name: "세션 패널" });
    await within(panel()).findByRole("button", { name: "PowerShell 패인 열기" });
    expect(rows()).toHaveLength(2);
  });

  it("전체를 보고 있으면 폴더 이름을 대지 않고 그냥 비었다고 말한다", async () => {
    const harness = createApi({ sessions: [] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "세션 패널" });
    expect(within(panel()).getByText("열린 세션이 없습니다")).toBeInTheDocument();
  });

  it("패널을 접어도 대기 수는 헤더에 남고, 다시 열면 접힘이 localStorage에서 되살아난다", async () => {
    const harness = createApi({ sessions: [approvalSession] });
    window.multiCliWork = harness.api;
    const { unmount } = render(<App />);

    await screen.findByRole("region", { name: "세션 패널" });
    fireEvent.click(within(panel()).getByRole("button", { name: "세션 패널 접기" }));
    expect(within(panel()).queryByRole("group", { name: "세션 목록" })).not.toBeInTheDocument();
    expect(within(panel()).getByText("대기 1")).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("multi-cli-work.sidebar.v1") ?? "{}")).toMatchObject({
      sessionPanelOpen: false,
    });

    unmount();
    render(<App />);
    await screen.findByRole("region", { name: "세션 패널" });
    expect(within(panel()).getByRole("button", { name: "세션 패널 펼치기" })).toBeInTheDocument();
  });

  it("선택한 폴더에 세션이 없어도 다른 폴더의 세션이 보인다", async () => {
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession],
      selection: { selectedProjectId: dashboard.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "세션 패널" });
    expect(rows()).toEqual(["PowerShell 패인 열기"]);
  });
});

describe("worktrees", () => {
  const worktreeSession: TerminalSessionView = {
    ...powershellSession,
    id: "session-wt",
    name: "WT 세션",
    worktreeId: atlasWorktree.id,
    cwd: atlasWorktree.path,
  };

  it("opens a worktree pane from the session panel without changing the workspace into a folder scope", async () => {
    const harness = createApi({
      sessions: [powershellSession, worktreeSession],
      worktrees: [atlasWorktree],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const panel = await screen.findByRole("region", { name: "세션 패널" });
    const row = await within(panel).findByRole("button", { name: "WT 세션 패인 열기" });
    // 브랜치가 행에 붙어 있어 어느 체크아웃인지 읽힌다.
    expect(within(row).getByText("feature-x")).toBeInTheDocument();
    fireEvent.click(row);

    // 세션 패널은 작업공간을 대체하므로, 행은 worktree만 고립시키지 않고 그 패인이 든 선반을 연다.
    expect(await screen.findByRole("region", { name: "WT 세션" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "PowerShell" })).toBeInTheDocument();
  });

  it("nests worktree sessions under a third tree level and scopes the grid and detail page to it", async () => {
    const harness = createApi({
      sessions: [powershellSession, worktreeSession],
      worktrees: [atlasWorktree],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const worktreeButton = await screen.findByRole("button", { name: "feature-x worktree 선택" });
    fireEvent.click(worktreeButton);

    // A worktree behaves like a folder: it fills the grid with its own sessions and nothing else.
    expect(await screen.findByRole("region", { name: "WT 세션" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "PowerShell" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "폴더 상세" }));
    const detail = await screen.findByRole("region", { name: "프로젝트 상세" });
    expect(within(detail).getByRole("button", { name: "WT 세션 세션 보기" })).toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: /PowerShell.*세션 보기/ })).not.toBeInTheDocument();

    // A session started while the worktree is selected runs in the worktree, not the root.
    fireEvent.click(screen.getByRole("button", { name: "새 PowerShell 세션" }));
    await waitFor(() =>
      expect(harness.api.terminals.create).toHaveBeenCalledWith(
        expect.objectContaining({ worktreeId: atlasWorktree.id }),
      ),
    );
  });

  /**
   * worktree 층은 있을 때만 값을 한다 — 체크아웃이 하나뿐인 폴더에서는 "메인" 한 줄이 폴더 줄을
   * 되풀이할 뿐이라, 세션이 폴더 바로 아래에 선다.
   */
  it("worktree가 없는 폴더는 세션이 폴더 바로 아래에 선다", async () => {
    const harness = createApi({ sessions: [powershellSession], worktrees: [] });
    window.multiCliWork = harness.api;
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    const row = await within(nav).findByRole("button", { name: "PowerShell 세션 열기" });
    expect(row.closest(".session-tree")).toBeTruthy();
    expect(row.closest(".worktree-sessions")).toBeNull();
    expect(within(nav).getByRole("group", { name: "Atlas 패인" })).toContainElement(row);
    expect(nav.querySelector(".worktree-tree")).toBeNull();
  });

  it("자동화 worktree만 있으면 메인 한 개처럼 보이고 열린 세션은 숨기지 않는다", async () => {
    const harness = createApi({
      sessions: [powershellSession, worktreeSession],
      worktrees: [{ ...atlasWorktree, branch: "dependabot/npm_and_yarn/vitest-4" }],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    await within(nav).findByRole("button", { name: "PowerShell 세션 열기" });
    expect(nav.querySelector(".worktree-tree")).toBeNull();
    expect(within(nav).getByRole("group", { name: "Atlas 패인" })).toContainElement(
      within(nav).getByRole("button", { name: "WT 세션 세션 열기" }),
    );
    expect(within(nav).queryByText("dependabot/npm_and_yarn/vitest-4")).not.toBeInTheDocument();
    fireEvent.click(within(nav).getByRole("button", { name: "WT 세션 세션 열기" }));
    fireEvent.click(screen.getByRole("tab", { name: "Git" }));
    // Git 패널은 그 세션의 체크아웃을 따라가고, 어디인지는 제목이 말한다.
    await waitFor(() => expect(document.querySelector(".git-panel .section-heading")).toHaveTextContent(
      "Atlas · dependabot/npm_and_yarn/vitest-4",
    ));
  });

  it("일반 작업 worktree와 자동화 worktree가 섞이면 작업 브랜치만 계층에 남긴다", async () => {
    const harness = createApi({
      sessions: [powershellSession],
      worktrees: [atlasWorktree, { ...atlasWorktree, id: "renovate-wt", branch: "renovate/react", path: "/tmp/renovate" }],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    await within(nav).findByRole("button", { name: "feature-x worktree 선택" });
    expect(nav.querySelectorAll(".worktree-node")).toHaveLength(2);
    expect(within(nav).queryByText("renovate/react")).not.toBeInTheDocument();
  });

  it("worktree가 하나라도 있으면 메인·worktree 층이 생기고 각자 자기 세션만 품는다", async () => {
    const harness = createApi({
      sessions: [powershellSession, worktreeSession],
      worktrees: [atlasWorktree],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    await within(nav).findByRole("button", { name: "feature-x worktree 선택" });
    expect(nav.querySelector(".worktree-tree")).not.toBeNull();

    // 루트 체크아웃의 세션은 메인 아래, worktree의 세션은 그 worktree 아래. 서로 섞이지 않는다.
    const main = within(nav).getByRole("group", { name: "Atlas 메인 패인" });
    expect(within(main).getByRole("button", { name: "PowerShell 세션 열기" })).toBeInTheDocument();
    expect(within(main).queryByRole("button", { name: "WT 세션 세션 열기" })).not.toBeInTheDocument();

    const branch = within(nav).getByRole("group", { name: "feature-x 패인" });
    expect(within(branch).getByRole("button", { name: "WT 세션 세션 열기" })).toBeInTheDocument();
    expect(within(branch).queryByRole("button", { name: "PowerShell 세션 열기" })).not.toBeInTheDocument();

    // 폴더 바로 아래의 평면 목록은 이때 서지 않는다 — 층이 그 자리를 대신한다.
    expect(within(nav).queryByRole("group", { name: "Atlas 패인" })).not.toBeInTheDocument();

    // 트리의 worktree 줄도 상세 페이지 카드와 같은 메뉴를 연다.
    fireEvent.contextMenu(within(nav).getByRole("button", { name: "feature-x worktree 선택" }));
    expect(await screen.findByRole("menu", { name: "feature-x worktree 작업" })).toBeInTheDocument();
  });

  /** 워크트리는 에이전트나 git이 만든 것을 트리에 보여 줄 뿐, 앱에서 만들거나 지우지 않는다. */
  it("worktree 메뉴에는 여는 동작만 있고 만들기·제거는 어느 화면에도 없다", async () => {
    window.multiCliWork = createApi({
      sessions: [],
      worktrees: [atlasWorktree],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    }).api;
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    fireEvent.contextMenu(await within(nav).findByRole("button", { name: "feature-x worktree 선택" }));
    const menu = await screen.findByRole("menu", { name: "feature-x worktree 작업" });
    const items = within(menu).getAllByRole("menuitem").map((item) => item.textContent);
    expect(items.slice(items.indexOf("파일 탐색기에서 열기"))).toEqual([
      "파일 탐색기에서 열기", "VS Code에서 열기", "경로 복사", "변경 보기", "Git에서 동기화", "Fetch --prune",
    ]);
    fireEvent.keyDown(window, { key: "Escape" });

    // 시작 화면과 폴더 상세에는 워크트리 칸이 없다.
    fireEvent.click(await within(nav).findByRole("button", { name: "Atlas 폴더 선택" }));
    const start = await screen.findByRole("region", { name: "Atlas 시작" });
    expect(screen.queryByRole("region", { name: /워크트리/ })).not.toBeInTheDocument();
    fireEvent.click(within(start).getByRole("button", { name: "폴더 상세" }));
    expect(await screen.findByRole("region", { name: "프로젝트 상세" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /워크트리/ })).not.toBeInTheDocument();
  });

  it("copies a worktree's path from its context menu", async () => {
    const harness = createApi({
      worktrees: [atlasWorktree],
      selection: { selectedProjectId: atlas.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    fireEvent.contextMenu(await within(nav).findByRole("button", { name: "feature-x worktree 선택" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "경로 복사" }));

    await waitFor(() => expect(harness.api.clipboard.writeText).toHaveBeenCalledWith(atlasWorktree.path));
  });
});

describe("prompt fan-out", () => {
  it("sends the prompt to every checked alive session and skips exited ones", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    fireEvent.click(screen.getByRole("button", { name: "폴더 상세" }));
    fireEvent.click(screen.getByRole("button", { name: "프롬프트 팬아웃" }));

    const dialog = await screen.findByRole("dialog", { name: "프롬프트 팬아웃" });
    // claudeSession is exited, so only the PowerShell session is offered.
    expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "팬아웃 프롬프트" }), {
      target: { value: "상태를 보고해줘" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "1개 세션에 전송" }));

    await waitFor(() => expect(harness.api.deliveries.send).toHaveBeenCalledWith(powershellSession.id, "상태를 보고해줘"));
    expect(harness.api.terminals.write).not.toHaveBeenCalled();
  });
});

describe("workspace grid", () => {
  it("reports only exposed terminals as mobile views, excluding detail and zoom-hidden panes", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "claude 터미널" });
    await waitFor(() => expect(harness.api.terminals.setExposedSessions).toHaveBeenLastCalledWith([claudeSession.id, powershellSession.id]));
    fireEvent.click(screen.getByRole("button", { name: "폴더 상세" }));
    await waitFor(() => expect(harness.api.terminals.setExposedSessions).toHaveBeenLastCalledWith([]));
    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    await screen.findByRole("region", { name: "claude 터미널" });
    fireEvent.click(screen.getAllByRole("button", { name: "패인 확대" })[0]!);
    await waitFor(() => expect(harness.api.terminals.setExposedSessions).toHaveBeenLastCalledWith([claudeSession.id]));
    fireEvent.click(screen.getByRole("button", { name: "홈 대시보드 열기" }));
    await waitFor(() => expect(harness.api.terminals.setExposedSessions).toHaveBeenLastCalledWith([]));
  });

  it("opens a folder straight into a grid of its sessions, most recent first", async () => {
    // Boots on Dashboard, which owns no session at all, so the grid starts empty.
    const harness = createApi({
      projects: [atlas, dashboard],
      selection: { selectedProjectId: dashboard.id, selectedSessionId: null },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(screen.queryByRole("region", { name: "powershell 터미널" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));

    expect(await screen.findByRole("region", { name: "claude 터미널" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "powershell 터미널" })).toBeInTheDocument();
    expect(harness.api.terminals.setVisibleSessions).toHaveBeenLastCalledWith([
      claudeSession.id,
      powershellSession.id,
    ]);
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalledWith(claudeSession.id, PANE_SIZE));
  });

  it("empties a slot without ending the session, and the sidebar row puts it back", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    // The app boots into Atlas's own grid, so its tree row is already open and showing.
    await screen.findByRole("region", { name: "claude 터미널" });

    // The first pane is the most recent session — Claude Code.
    fireEvent.click(screen.getAllByRole("button", { name: "슬롯 비우기" })[0]!);
    expect(screen.queryByRole("region", { name: "claude 터미널" })).not.toBeInTheDocument();
    expect(harness.api.terminals.setVisibleSessions).toHaveBeenLastCalledWith([powershellSession.id]);
    expect(harness.api.terminals.stop).not.toHaveBeenCalled();
    expect(harness.api.terminals.remove).not.toHaveBeenCalled();

    // The sidebar row outlives the slot, so one click is the whole way back — no swap menu between.
    fireEvent.click(screen.getByRole("button", { name: /Claude Code 세션 열기/ }));

    expect(await screen.findByRole("region", { name: "claude 터미널" })).toBeInTheDocument();
    expect(harness.api.terminals.setVisibleSessions).toHaveBeenLastCalledWith([
      powershellSession.id,
      claudeSession.id,
    ]);
  });

  it("opens a session from the workspace panel without flashing its folder", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "claude 터미널" });
    const row = screen.getByRole("button", { name: "Atlas 폴더 선택" }).closest(".project-row")!;
    expect(row).not.toHaveClass("flash");

    // 패널 행이다 — 트리 행은 폴더로 데려가며 그 줄을 깜빡이지만, 패널 행은 선반을 열 뿐이다.
    fireEvent.click(screen.getByRole("button", { name: /PowerShell 패인 열기/ }));
    expect(row).not.toHaveClass("flash");
    expect(screen.getByRole("region", { name: "PowerShell" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "claude 터미널" })).toBeInTheDocument();
  });

  it("recreates xterm and uses refresh without stopping or resuming the selected session", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalledWith(powershellSession.id, PANE_SIZE));
    const previous = await xtermFor(powershellSession.id);

    // Refreshing redraws the window rather than one session, so the one button in the header takes
    // every pane on screen with it — no pane header carries one of its own any more.
    const paneHeaderButtons = within(screen.getByRole("region", { name: "PowerShell" }));
    expect(paneHeaderButtons.queryByRole("button", { name: /새로고침/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "화면 새로고침" }));

    await waitFor(() => expect(harness.api.terminals.refresh).toHaveBeenCalledWith(powershellSession.id));
    expect(harness.api.terminals.refresh).toHaveBeenCalledWith(claudeSession.id);
    // The replacement is the xterm that replayed the refreshed scrollback — with a grid of panes,
    // the newest instance on the list says nothing about which session it belongs to.
    const replacement = await waitFor(() => {
      const instance = terminalHarness.instances.find((candidate) =>
        candidate.write.mock.calls.some((call) => call[0] === `${powershellSession.id} refreshed\r\n`),
      );
      if (!instance) throw new Error("No refreshed xterm yet");
      return instance;
    });
    expect(replacement).not.toBe(previous);
    expect(previous.dispose).toHaveBeenCalledOnce();
    expect(harness.api.terminals.stop).not.toHaveBeenCalled();
    expect(harness.api.terminals.resume).not.toHaveBeenCalled();
  });

  it("refreshes an exited session's scrollback without resuming it", async () => {
    const harness = createApi({
      sessions: [claudeSession],
      selection: { selectedProjectId: atlas.id, selectedSessionId: claudeSession.id },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "claude 터미널" });
    fireEvent.click(screen.getByRole("button", { name: "화면 새로고침" }));

    await waitFor(() => expect(harness.api.terminals.refresh).toHaveBeenCalledWith(claudeSession.id));
    expect(harness.api.terminals.resume).not.toHaveBeenCalled();
    // Redrawing an exited pane leaves it exited — 재개 is still the pane's own, separate button.
    expect(screen.getByRole("button", { name: "세션 재개" })).toBeInTheDocument();
  });

  it("refreshes only the pane whose header opened the menu, and leaves the focus where it was", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "claude 터미널" });
    // Hand the focus to Claude Code, so the refresh below acts on the pane that does not have it.
    fireEvent.click(screen.getByRole("button", { name: /Claude Code 세션 열기/ }));
    const focused = await xtermFor(claudeSession.id);
    const other = await xtermFor(powershellSession.id);

    fireEvent.contextMenu(screen.getByRole("region", { name: "PowerShell" }).querySelector(".pane-header")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "새로고침" }));

    await waitFor(() => expect(harness.api.terminals.refresh).toHaveBeenCalledWith(powershellSession.id));
    expect(other.dispose).toHaveBeenCalledOnce();
    expect(focused.dispose).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "claude 터미널" })).toBeInTheDocument();
    // Acting on a pane is not selecting it: the keyboard stays with the pane that had it.
    expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Claude Code");
  });

  it("shows refresh failures and restores the header button's busy state", async () => {
    const harness = createApi();
    vi.mocked(harness.api.terminals.refresh).mockRejectedValueOnce(new Error("refresh unavailable"));
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    const button = screen.getByRole("button", { name: "화면 새로고침" });
    fireEvent.click(button);

    expect(button).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent("refresh unavailable");
    await waitFor(() => expect(button).toBeEnabled());
  });
});

/**
 * The sidebar is the one place every pane is listed, so these cover the paths that used to belong to
 * the tab bar: reaching a pane, moving one into a workspace, and taking it back out.
 */
describe("sidebar panes", () => {
  /** Drag payloads are plain objects here — jsdom has no DataTransfer of its own. */
  const dragPayload = () => {
    const values = new Map<string, string>();
    return {
      types: [SESSION_DRAG_TYPE],
      effectAllowed: "none",
      dropEffect: "none",
      setData: (type: string, value: string) => values.set(type, value),
      getData: (type: string) => values.get(type) ?? "",
    };
  };

  const shelfPaneRow = (group: HTMLElement, label: string) =>
    within(group).getByRole("button", { name: `${label} 패인 열기` }).closest(".session-row") as HTMLElement;

  const dragAtShelfRow = (
    row: HTMLElement,
    type: "dragover" | "drop",
    position: "before" | "after",
    dataTransfer: ReturnType<typeof dragPayload>,
  ) => {
    Object.defineProperty(row, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        top: 0,
        right: 200,
        bottom: 40,
        left: 0,
        width: 200,
        height: 40,
        toJSON: () => ({}),
      }),
    });
    // jsdom has no DragEvent, so a MouseEvent carries the vertical coordinate and receives the
    // DataTransfer separately — the same bridge the grid's coordinate-based drag tests use.
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientY: position === "before" ? 5 : 35,
    });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    fireEvent(row, event);
  };

  const paneLabelsOnGrid = (container: HTMLElement) =>
    [...container.querySelectorAll(".workspace-grid .grid-pane")].map((pane) => pane.getAttribute("aria-label"));

  it("counts a folder's sessions beside its name, and says nothing for a folder with none", async () => {
    const harness = createApi({ projects: [atlas, dashboard] });
    window.multiCliWork = harness.api;
    render(<App />);

    const atlasRow = (await screen.findByRole("button", { name: "Atlas 폴더 선택" })).closest(".project-row")!;
    expect(atlasRow.querySelector(".folder-session-count")).toHaveTextContent("2");

    const dashboardRow = screen.getByRole("button", { name: "Dashboard 폴더 선택" }).closest(".project-row")!;
    expect(dashboardRow.querySelector(".folder-session-count")).toBeNull();
  });

  it("puts a pane away by dragging it out of the tree onto 숨김", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    // Atlas boots open, so its session rows are already in the tree to drag out of — and both of
    // them are already on 작업공간, which collected them without being asked.
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" });
    const row = screen.getByRole("button", { name: /PowerShell 세션 열기/ });
    const shelf = screen.getByRole("button", { name: "숨김 열기 (패인 0개)" }).closest(".workspace-shelf-row")!;

    const dataTransfer = dragPayload();
    fireEvent.dragStart(row, { dataTransfer });
    fireEvent.dragOver(shelf, { dataTransfer });
    fireEvent.drop(shelf, { dataTransfer });

    // The pane moved rather than being copied: a pane belongs to exactly one of the two shelves.
    expect(await screen.findByRole("button", { name: "숨김 열기 (패인 1개)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "세션 작업공간 열기 (패인 1개)" })).toBeInTheDocument();
    // The folder keeps its own grid, untouched.
    expect(screen.getByRole("region", { name: "powershell 터미널" })).toBeInTheDocument();
  });

  it("hides a session from its context menu and restores it from the hidden shelf", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" });
    fireEvent.contextMenu(screen.getByRole("button", { name: /PowerShell 세션 열기/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "작업공간에서 숨기기" }));

    expect(await screen.findByRole("button", { name: "숨김 열기 (패인 1개)" })).toBeInTheDocument();
    // Hiding is not navigating: the folder's own grid is still what the body draws.
    expect(screen.getByRole("region", { name: "claude 터미널" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "숨김 펼치기" }));
    const hidden = screen.getByRole("group", { name: "숨김 패인" });
    fireEvent.click(within(hidden).getByRole("button", { name: "PowerShell 작업공간에 다시 표시" }));
    expect(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "숨김 열기 (패인 0개)" })).toBeInTheDocument();
  });

  it("lists a shelf's panes in slot order and hands one to the other shelf without ending it", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" });

    const panes = screen.getByRole("group", { name: "세션 목록" });
    expect(within(panes).getAllByRole("button", { name: /패인 열기$/ }).map((pane) => pane.getAttribute("aria-label"))).toEqual([
      "PowerShell 패인 열기",
      "Claude Code 패인 열기",
    ]);

    fireEvent.click(within(panes).getByRole("button", { name: "PowerShell 작업공간에서 숨기기" }));

    // The pane moved, not the session: it is still running, and still in its own folder's grid.
    expect(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 1개)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "숨김 열기 (패인 1개)" })).toBeInTheDocument();
    expect(harness.api.terminals.remove).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "powershell 터미널" })).toBeInTheDocument();

    // And 숨김 lists it back, with the ✕ that returns it.
    fireEvent.click(screen.getByRole("button", { name: "숨김 펼치기" }));
    const hidden = screen.getByRole("group", { name: "숨김 패인" });
    expect(within(hidden).getByRole("button", { name: "PowerShell 작업공간에 다시 표시" })).toBeInTheDocument();
  });

  it("세션 패널에서 작업공간 순서를 바꾼다", async () => {
    const harness = createApi({
      sessions: [powershellSession, claudeSession, codexSession],
      savedViews: {
        workspace: {
          layoutId: "cols:1-1-1",
          slots: [powershellSession.id, claudeSession.id, codexSession.id],
        },
        hiddenPanes: { layoutId: "auto", slots: [] },
      },
    });
    window.multiCliWork = harness.api;
    const { container } = render(<App />);

    const panel = await screen.findByRole("region", { name: "세션 패널" });
    fireEvent.click(within(panel).getByRole("button", { name: "세션 작업공간 열기 (패인 3개)" }));
    await waitFor(() => expect(harness.api.terminals.setSlotViews).toHaveBeenCalled());
    vi.mocked(harness.api.terminals.setSlotViews).mockClear();
    const source = within(panel).getByRole("button", { name: "Codex 패인 열기" }).closest(".session-row") as HTMLElement;
    const target = within(panel).getByRole("button", { name: "PowerShell 패인 열기" }).closest(".session-row") as HTMLElement;
    const dataTransfer = dragPayload();
    fireEvent.dragStart(source, { dataTransfer });
    dragAtShelfRow(target, "dragover", "before", dataTransfer);
    expect(target).toHaveClass("pane-drop-before");
    dragAtShelfRow(target, "drop", "before", dataTransfer);

    expect(
      within(panel)
        .getAllByRole("button", { name: /패인 열기/ })
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual(["Codex 패인 열기", "PowerShell 패인 열기", "Claude Code 패인 열기"]);
    expect(paneLabelsOnGrid(container)).toEqual(["Codex", "PowerShell", "Claude Code"]);
    await waitFor(() =>
      expect(harness.api.terminals.setSlotViews).toHaveBeenLastCalledWith(
        expect.objectContaining({
          workspace: {
            layoutId: "cols:1-1-1",
            slots: [codexSession.id, powershellSession.id, claudeSession.id],
          },
        }),
      ),
    );
  });

  it("숨김 패인을 세션 작업공간 헤더로 끌어 되돌린다", async () => {
    const harness = createApi({
      savedViews: {
        workspace: { layoutId: "auto", slots: [powershellSession.id] },
        hiddenPanes: { layoutId: "auto", slots: [claudeSession.id] },
      },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "숨김 펼치기" }));
    const hidden = screen.getByRole("group", { name: "숨김 패인" });
    const source = shelfPaneRow(hidden, "Claude Code");
    const target = screen.getByRole("button", { name: "세션 작업공간 열기 (패인 1개)" }).closest(".session-panel-heading")!;
    const dataTransfer = dragPayload();
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    expect(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "숨김 열기 (패인 0개)" })).toBeInTheDocument();
  });

  it("reorders 숨김 rows downward and keeps its central grid synchronized", async () => {
    const harness = createApi({
      sessions: [powershellSession, claudeSession, codexSession],
      savedViews: {
        workspace: { layoutId: "auto", slots: [] },
        hiddenPanes: {
          layoutId: "cols:1-1-1",
          slots: [powershellSession.id, claudeSession.id, codexSession.id],
        },
      },
    });
    window.multiCliWork = harness.api;
    const { container } = render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "숨김 열기 (패인 3개)" }));
    fireEvent.click(screen.getByRole("button", { name: "숨김 펼치기" }));
    const group = screen.getByRole("group", { name: "숨김 패인" });
    const source = shelfPaneRow(group, "PowerShell");
    const target = shelfPaneRow(group, "Claude Code");
    const dataTransfer = dragPayload();
    fireEvent.dragStart(source, { dataTransfer });
    dragAtShelfRow(target, "dragover", "after", dataTransfer);
    expect(target).toHaveClass("pane-drop-after");
    dragAtShelfRow(target, "drop", "after", dataTransfer);

    expect(within(group).getAllByRole("button", { name: /패인 열기$/ }).map((pane) => pane.textContent)).toEqual([
      "Claude CodeAtlas",
      "PowerShellAtlas",
      "CodexAtlas",
    ]);
    expect(paneLabelsOnGrid(container)).toEqual(["Claude Code", "PowerShell", "Codex"]);
  });

  it("moves a document between mixed shelf lists at the chosen position and persists both views", async () => {
    const markdownEntry: FileTreeEntry = {
      name: "README.md",
      relativePath: "README.md",
      kind: "file",
      extension: "md",
      executable: false,
      mtimeMs: 0,
    };
    const harness = createApi({
      sessions: [powershellSession, claudeSession],
      savedViews: {
        workspace: { layoutId: "auto", slots: [powershellSession.id] },
        hiddenPanes: { layoutId: "auto", slots: [claudeSession.id] },
      },
    });
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([markdownEntry]);
    vi.mocked(harness.api.workspaceFiles.readFile).mockResolvedValue({
      relativePath: "README.md",
      encoding: "utf8",
      content: "# Readme",
      truncated: false,
      sizeBytes: 8,
    });
    window.multiCliWork = harness.api;
    const { container } = render(<App />);

    await openFileInApp("README.md");
    await screen.findByRole("button", { name: "README.md 패인 열기" });
    await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" });
    fireEvent.click(screen.getByRole("button", { name: "숨김 펼치기" }));
    const active = screen.getByRole("group", { name: "세션 목록" });
    const hidden = screen.getByRole("group", { name: "숨김 패인" });
    await waitFor(() => expect(harness.api.terminals.setSlotViews).toHaveBeenCalled());
    vi.mocked(harness.api.terminals.setSlotViews).mockClear();

    const source = within(active).getByRole("button", { name: "README.md 패인 열기" }).closest(".session-row") as HTMLElement;
    const target = shelfPaneRow(hidden, "Claude Code");
    const dataTransfer = dragPayload();
    fireEvent.dragStart(source, { dataTransfer });
    dragAtShelfRow(target, "dragover", "before", dataTransfer);
    dragAtShelfRow(target, "drop", "before", dataTransfer);

    expect(within(active).getAllByRole("button", { name: /패인 열기$/ }).map((pane) => pane.getAttribute("aria-label"))).toEqual([
      "PowerShell 패인 열기",
    ]);
    expect(within(hidden).getAllByRole("button", { name: /패인 열기$/ }).map((pane) => pane.getAttribute("aria-label"))).toEqual([
      "README.md 패인 열기",
      "Claude Code 패인 열기",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "숨김 열기 (패인 2개)" }));
    expect(paneLabelsOnGrid(container)).toEqual(["README.md", "Claude Code"]);
    await waitFor(() =>
      expect(harness.api.terminals.setSlotViews).toHaveBeenLastCalledWith(
        expect.objectContaining({
          workspace: { layoutId: "auto", slots: [powershellSession.id] },
          hiddenPanes: {
            layoutId: "auto",
            slots: ["file:project:project-atlas:README.md", claudeSession.id],
          },
        }),
      ),
    );
  });
});

describe("새 세션 from an empty slot", () => {
  const EMPTY_SLOT_2 = "빈 슬롯 2 — 세션을 시작하거나 끌어다 놓기";

  /** What main hands back for the launcher's create call: another folder's session, in the background. */
  const startedInDashboard: TerminalSessionView = {
    ...powershellSession,
    id: "session-dashboard-claude",
    projectId: dashboard.id,
    kind: "claude",
    cwd: dashboard.rootPath,
    status: "starting",
    pid: 4400,
    createdAt: "2026-07-11T06:00:00.000Z",
    updatedAt: "2026-07-11T06:00:00.000Z",
  };

  /**
   * The pane attaches as soon as it mounts, and the attached session is what the app keeps. Stubbing
   * create alone would leave attach answering from the harness's own fixtures, quietly replacing the
   * session the launcher just started.
   */
  function answerCreateWith(harness: ReturnType<typeof createApi>, session: TerminalSessionView) {
    vi.mocked(harness.api.terminals.create).mockResolvedValue(session);
    const attach = vi.mocked(harness.api.terminals.attach);
    const others = attach.getMockImplementation()!;
    attach.mockImplementation(async (...args) =>
      args[0] === session.id ? { session, replay: `${session.id} replay\r\n`, sequence: 0 } : others(...args),
    );
  }

  function gridAreas(container: HTMLElement): string[] {
    return [...container.querySelectorAll(".grid-pane")].map((pane) => (pane as HTMLElement).style.gridArea);
  }

  it("starts another folder's session in the slot that asked for it, without going there", async () => {
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession],
      savedViews: { folderViews: { [atlas.id]: { layoutId: "cols:1-1-1", slots: [powershellSession.id] } } },
    });
    answerCreateWith(harness, startedInDashboard);
    window.multiCliWork = harness.api;
    const { container } = render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    fireEvent.click(within(screen.getByLabelText(EMPTY_SLOT_2)).getByRole("button", { name: "새 세션" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Dashboard에서 Claude Code 시작" }));

    await waitFor(() =>
      expect(harness.api.terminals.create).toHaveBeenCalledWith(
        // The session belongs to Dashboard; `background` keeps the launch from rewriting the
        // persisted selection out from under the folder the user is still looking at.
        expect.objectContaining({ projectId: dashboard.id, kind: "claude", background: true }),
      ),
    );

    // Slot 2 is where it landed, and the pane that was in slot 1 has not moved.
    await waitFor(() => expect(gridAreas(container)).toEqual(["s1", "s2"]));
    expect((await screen.findByRole("region", { name: "Claude Code" })).style.gridArea).toBe("s2");
    expect(screen.getByRole("region", { name: "PowerShell" }).style.gridArea).toBe("s1");
    expect(screen.getByLabelText("빈 슬롯 3 — 세션을 시작하거나 끌어다 놓기")).toBeInTheDocument();

    // And nothing navigated: this is still Atlas's grid.
    expect(document.querySelector(".workspace-title")).toHaveTextContent("Atlas");
    expect(screen.getByRole("button", { name: "Atlas 폴더 선택" }).closest(".project-row")).toHaveClass("selected");
  });

  it("lands on the slot the user pressed on page 2, not on the one with the same number on page 1", async () => {
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession, claudeSession, codexSession],
      savedViews: {
        folderViews: {
          [atlas.id]: {
            layoutId: "cols:1-1",
            slots: [powershellSession.id, claudeSession.id, codexSession.id],
          },
        },
      },
    });
    answerCreateWith(harness, startedInDashboard);
    window.multiCliWork = harness.api;
    const { container } = render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    fireEvent.click(screen.getByRole("tab", { name: /^페이지 2/ }));
    await screen.findByLabelText("2페이지 중 2페이지");

    fireEvent.click(within(screen.getByLabelText(EMPTY_SLOT_2)).getByRole("button", { name: "새 세션" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Dashboard에서 Claude Code 시작" }));

    // Page 2's second slot is the fourth of the arrangement — the page offset is what makes it so.
    await waitFor(() => expect(gridAreas(container)).toEqual(["s1", "s2"]));
    expect((await screen.findByRole("region", { name: "Claude Code" })).style.gridArea).toBe("s2");
    expect(screen.getByRole("region", { name: "Codex" }).style.gridArea).toBe("s1");
    expect(screen.getByLabelText("2페이지 중 2페이지")).toBeInTheDocument();

    // Page 1 kept the two panes it had, in the order it had them.
    fireEvent.click(screen.getByRole("tab", { name: /^페이지 1/ }));
    await screen.findByLabelText("2페이지 중 1페이지");
    expect([...container.querySelectorAll(".grid-pane")].map((pane) => pane.getAttribute("aria-label"))).toEqual([
      "PowerShell",
      "Claude Code",
    ]);
  });

  it("numbers each page on its tab with the panes' names in its tooltip, marks the page someone is waiting on, and turns by keyboard", async () => {
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession, claudeSession, codexSession],
      savedViews: {
        folderViews: {
          [atlas.id]: {
            layoutId: "cols:1-1",
            slots: [powershellSession.id, claudeSession.id, codexSession.id],
          },
        },
      },
    });
    window.multiCliWork = harness.api;
    const { container } = render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    const first = await screen.findByRole("tab", { name: "페이지 1: PowerShell, Claude Code" });
    const second = screen.getByRole("tab", { name: "페이지 2: Codex" });
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(second).toHaveAttribute("aria-selected", "false");

    // The tab reads "페이지 N" and nothing more — a first pane's title made a poor name for a page.
    // Which panes it holds is tooltip material.
    expect(first).toHaveTextContent(/^페이지 1$/);
    expect(first).toHaveAttribute("title", "페이지 1 — PowerShell, Claude Code");
    expect(second).toHaveTextContent(/^페이지 2$/);

    // The page out of sight is the one that has to say someone is waiting there.
    act(() => harness.emitAttention({ [codexSession.id]: "approval" }));
    await waitFor(() => expect(second.querySelector(".unread-dot.unread-approval")).not.toBeNull());
    expect(first.querySelector(".unread-dot")).toBeNull();

    fireEvent.keyDown(window, { key: "PageDown", ctrlKey: true });
    await screen.findByLabelText("2페이지 중 2페이지");
    await waitFor(() => expect(container.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Codex"));

    // Past the last page there is nowhere to go; the key stays put rather than wrapping.
    fireEvent.keyDown(window, { key: "PageDown", ctrlKey: true });
    expect(screen.getByLabelText("2페이지 중 2페이지")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "PageUp", ctrlKey: true });
    await screen.findByLabelText("2페이지 중 1페이지");

    // Ctrl+Tab no longer stops at the edge of the page: from the last pane here it turns the page.
    fireEvent.mouseDown(screen.getByRole("region", { name: "Claude Code" }));
    await waitFor(() =>
      expect(container.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Claude Code"),
    );
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    await screen.findByLabelText("2페이지 중 2페이지");
    await waitFor(() => expect(container.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Codex"));
  });

  it("refuses to start in a folder whose root is gone, and says why on every one of its buttons", async () => {
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession],
      missingRootProjectIds: [dashboard.id],
      savedViews: { folderViews: { [atlas.id]: { layoutId: "cols:1-1-1", slots: [powershellSession.id] } } },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    fireEvent.click(within(screen.getByLabelText(EMPTY_SLOT_2)).getByRole("button", { name: "새 세션" }));

    const blocked = (await screen.findByRole("menuitem", {
      name: "Dashboard에서 Claude Code 시작",
    })) as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);
    expect(blocked.title).toBe("폴더를 찾을 수 없습니다");
    // Atlas is fine, so its row is still live — the reason is per folder, not per launcher.
    expect((screen.getByRole("menuitem", { name: "Atlas에서 Claude Code 시작" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(harness.api.terminals.create).not.toHaveBeenCalled();
  });
});

describe("작업공간 and 숨김", () => {
  /**
   * The shelves are restored from disk, then reconciled against what the app actually holds. A
   * session the last run never saw a shelf for has to arrive somewhere, and 작업공간 is the only
   * answer that keeps "everything is on one of the two" true — while a pane the user put away stays
   * away, or hiding would be undone by every restart.
   */
  it("collects every restored session into 작업공간, and leaves a hidden one hidden", async () => {
    const harness = createApi({
      sessions: [powershellSession, claudeSession, codexSession],
      savedViews: {
        workspace: { layoutId: "auto", slots: [claudeSession.id] },
        hiddenPanes: { layoutId: "auto", slots: [powershellSession.id] },
      },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    // Codex was on neither shelf when the file was written — nothing was dragged, and it is here.
    expect(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "숨김 열기 (패인 1개)" })).toBeInTheDocument();

    const panes = screen.getByRole("group", { name: "세션 목록" });
    expect(within(panes).getAllByRole("button", { name: /패인 열기$/ }).map((pane) => pane.getAttribute("aria-label"))).toEqual([
      "Claude Code 패인 열기",
      "Codex 패인 열기",
    ]);
  });

  it("hands a pane to 숨김 from the 작업공간 grid, and does not sweep it back up", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" }));

    // Same ✕ as a folder grid's, different promise — the shelf says so on the button itself.
    const pane = await screen.findByRole("region", { name: "PowerShell" });
    fireEvent.click(within(pane).getByRole("button", { name: "작업공간에서 숨기기" }));

    expect(await screen.findByRole("button", { name: "숨김 열기 (패인 1개)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "세션 작업공간 열기 (패인 1개)" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "PowerShell" })).not.toBeInTheDocument();
    // The session is untouched: hiding is an arrangement, not an ending.
    expect(harness.api.terminals.stop).not.toHaveBeenCalled();
    expect(harness.api.terminals.remove).not.toHaveBeenCalled();
  });

  it("draws only the hidden panes on 숨김, and one ✕ returns a pane to 작업공간", async () => {
    const harness = createApi({
      savedViews: {
        workspace: { layoutId: "auto", slots: [claudeSession.id] },
        hiddenPanes: { layoutId: "auto", slots: [powershellSession.id] },
      },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "숨김 열기 (패인 1개)" }));

    // 숨김 is a grid of its own, so a hidden session can be looked at without being brought back.
    const pane = await screen.findByRole("region", { name: "PowerShell" });
    expect(screen.queryByRole("region", { name: "Claude Code" })).not.toBeInTheDocument();

    fireEvent.click(within(pane).getByRole("button", { name: "작업공간에 다시 표시" }));

    expect(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "숨김 열기 (패인 0개)" })).toBeInTheDocument();
  });
});

/**
 * A shelf holds panes from several folders, so it has no folder of its own for the header's launchers
 * to aim at. They follow the focused pane instead — same folder, same worktree — and 새 세션 covers the
 * rest, since 자동 closes every gap and so never shows an empty slot to press.
 */
describe("작업공간 launchers", () => {
  const startedInAtlas: TerminalSessionView = {
    ...powershellSession,
    id: "session-atlas-second",
    status: "starting",
    pid: 4500,
    createdAt: "2026-07-11T07:00:00.000Z",
    updatedAt: "2026-07-11T07:00:00.000Z",
  };

  const startedInDashboard: TerminalSessionView = {
    ...powershellSession,
    id: "session-dashboard-claude",
    projectId: dashboard.id,
    kind: "claude",
    cwd: dashboard.rootPath,
    status: "starting",
    pid: 4600,
    createdAt: "2026-07-11T07:30:00.000Z",
    updatedAt: "2026-07-11T07:30:00.000Z",
  };

  /** The pane attaches the moment it mounts, so attach has to know the session create just returned. */
  function answerCreateWith(harness: ReturnType<typeof createApi>, session: TerminalSessionView) {
    vi.mocked(harness.api.terminals.create).mockResolvedValue(session);
    const attach = vi.mocked(harness.api.terminals.attach);
    const others = attach.getMockImplementation()!;
    attach.mockImplementation(async (...args) =>
      args[0] === session.id ? { session, replay: `${session.id} replay\r\n`, sequence: 0 } : others(...args),
    );
  }

  it("starts at the focused pane's path and joins the shelf, without leaving it", async () => {
    const harness = createApi({ projects: [atlas, dashboard] });
    answerCreateWith(harness, startedInAtlas);
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" }));
    fireEvent.mouseDown(await screen.findByRole("region", { name: "Claude Code" }));

    const launcher = await screen.findByRole("button", { name: "새 PowerShell 세션" });
    expect(launcher).toHaveAttribute("title", "Claude Code와 같은 경로에서 PowerShell 시작");
    fireEvent.click(launcher);

    // Claude Code is Atlas's, so that is where the new session starts — in the background, because
    // the shelf in front of the user is not Atlas's grid and must not be swapped out for it.
    await waitFor(() =>
      expect(harness.api.terminals.create).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: atlas.id, kind: "powershell", background: true }),
      ),
    );
    expect(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 3개)" })).toBeInTheDocument();
    expect(document.querySelector(".workspace-title")).toHaveTextContent("작업공간");
  });

  it("moves its aim with the focus, and says on the button where that is", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" }));
    // The restored selection arrives focused, so the launchers already have somewhere to aim.
    expect(await screen.findByRole("button", { name: "새 PowerShell 세션" })).toHaveAttribute(
      "title",
      "PowerShell와 같은 경로에서 PowerShell 시작",
    );

    fireEvent.mouseDown(screen.getByRole("region", { name: "Claude Code" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "새 PowerShell 세션" })).toHaveAttribute(
        "title",
        "Claude Code와 같은 경로에서 PowerShell 시작",
      ),
    );
    // Codex is not on PATH, which no amount of focus changes.
    expect(screen.getByRole("button", { name: "새 Codex 세션" })).toBeDisabled();
  });

  it("opens the recent-folders list from 새 세션 and appends what it starts", async () => {
    const harness = createApi({ projects: [atlas, dashboard] });
    answerCreateWith(harness, startedInDashboard);
    window.multiCliWork = harness.api;
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" }));
    fireEvent.click(await screen.findByRole("button", { name: "최근 폴더에서 새 세션" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Dashboard에서 Claude Code 시작" }));

    await waitFor(() =>
      expect(harness.api.terminals.create).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: dashboard.id, kind: "claude", background: true }),
      ),
    );
    // The list reaches folders the shelf has no pane from, which is the point of having it here.
    expect(await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 3개)" })).toBeInTheDocument();
    expect(document.querySelector(".workspace-title")).toHaveTextContent("작업공간");
  });
});

describe("diff view", () => {
  it("opens the read-only diff for the selected project", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    vi.mocked(harness.api.projects.gitDiff).mockResolvedValue({
      isRepo: true,
      diff: "diff --git a/app.ts b/app.ts\n+added line",
      untracked: ["notes.md"],
      truncated: false,
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Atlas 폴더 선택" }));
    fireEvent.click(screen.getByRole("button", { name: "폴더 상세" }));
    fireEvent.click(screen.getByRole("button", { name: "변경 보기" }));

    const dialog = await screen.findByRole("dialog", { name: "변경 보기" });
    expect(within(dialog).getByText("app.ts")).toBeInTheDocument();
    expect(within(dialog).getByText("+added line")).toBeInTheDocument();
    expect(within(dialog).getByText("notes.md")).toBeInTheDocument();
  });
});

describe("file drop", () => {
  it("pastes dropped file paths into the terminal as quoted prompt text", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalled());

    // A drop lands in the pane it was aimed at, and the folder's grid holds more than one.
    const host = screen.getByRole("region", { name: "PowerShell" }).querySelector(".terminal-host")!;
    fireEvent.drop(host, {
      dataTransfer: {
        types: ["Files"],
        files: [new File(["x"], "shot.png"), new File(["y"], "notes.md")],
      },
    });

    const terminal = await xtermFor(powershellSession.id);
    expect(terminal.paste).toHaveBeenCalledWith('"C:\\dropped\\shot.png" "C:\\dropped\\notes.md" ');
  });

  it("ignores drops on an exited session", async () => {
    const harness = createApi({
      sessions: [claudeSession],
      selection: { selectedProjectId: atlas.id, selectedSessionId: claudeSession.id },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "claude 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalled());

    const host = document.querySelector(".terminal-host")!;
    fireEvent.drop(host, {
      dataTransfer: { types: ["Files"], files: [new File(["x"], "shot.png")] },
    });

    const terminal = terminalHarness.instances.at(-1)!;
    expect(terminal.paste).not.toHaveBeenCalled();
  });
});

describe("title bar", () => {
  const openMenu = (label: string) => {
    // A real press begins with mousedown, and that is what dismisses a menu left open elsewhere —
    // without it the click below would toggle the already-open menu shut instead.
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole("menuitem", { name: label }));
    return screen.findByRole("menu", { name: label });
  };
  const terminalHost = (name: string) =>
    screen.getByRole("region", { name }).querySelector(".terminal-host")!;

  const openTerminalMenu = (name: string) => {
    fireEvent.mouseDown(document.body);
    fireEvent.contextMenu(terminalHost(name));
    return screen.findByRole("menu", { name: "터미널" });
  };

  it("drives the terminal it was right-clicked on, and makes that pane the focus", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    // Opening the folder puts both of its sessions on screen, side by side.
    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    await screen.findByRole("region", { name: "claude 터미널" });
    const primary = await xtermFor(powershellSession.id);
    const secondary = await xtermFor(claudeSession.id);
    secondary.selection = "claude output";

    fireEvent.click(within(await openTerminalMenu("claude 터미널")).getByRole("menuitem", { name: /복사/ }));
    await waitFor(() => expect(harness.api.clipboard.writeText).toHaveBeenCalledWith("claude output"));
    expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Claude Code");

    fireEvent.click(within(await openTerminalMenu("powershell 터미널")).getByRole("menuitem", { name: /모두 선택/ }));
    expect(primary.selectAll).toHaveBeenCalledOnce();
    expect(secondary.selectAll).not.toHaveBeenCalled();

    fireEvent.click(within(await openTerminalMenu("powershell 터미널")).getByRole("menuitem", { name: /화면 지우기/ }));
    expect(primary.clear).toHaveBeenCalledOnce();
  });

  it("offers 복사 only when the terminal has a selection, and no 편집 menu in the title bar", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    expect(within(await openTerminalMenu("powershell 터미널")).getByRole("menuitem", { name: /복사/ })).toBeDisabled();
    expect(screen.queryByRole("menuitem", { name: "편집" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "도구" })).not.toBeInTheDocument();
  });

  it("aims the 세션 menu at the focused pane, not the folder's remembered session", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "세션 작업공간 열기 (패인 2개)" });
    fireEvent.click(screen.getByRole("button", { name: /Claude Code 세션 열기/ }));
    await waitFor(() =>
      expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "Claude Code"),
    );

    // Entering 작업공간 focuses its first pane without touching the selection, which stays on Claude.
    fireEvent.click(screen.getByRole("button", { name: "세션 작업공간 열기 (패인 2개)" }));
    await waitFor(() =>
      expect(document.querySelector(".grid-pane.pane-focused")).toHaveAttribute("aria-label", "PowerShell"),
    );
    fireEvent.click(within(await openMenu("세션")).getByRole("menuitem", { name: "중지" }));
    await waitFor(() => expect(harness.api.terminals.stop).toHaveBeenCalledWith(powershellSession.id));
    expect(harness.api.terminals.stop).not.toHaveBeenCalledWith(claudeSession.id);
  });

  it("runs a menu command from the command palette, with its key shown beside it", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "powershell 터미널" });

    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    const dialog = await screen.findByRole("dialog", { name: "빠른 열기" });
    const input = within(dialog).getByRole("textbox", { name: "빠른 열기 검색" });
    fireEvent.change(input, { target: { value: "세션 중지" } });
    const row = within(dialog).getByRole("option", { name: /세션: 중지/ });
    expect(row).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(harness.api.terminals.stop).toHaveBeenCalledWith(powershellSession.id));
  });

  it("leaves the commands out of 빠른 열기, which only goes places", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "powershell 터미널" });

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "빠른 열기" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "빠른 열기 검색" }), { target: { value: "설정" } });
    expect(within(dialog).queryByRole("option", { name: /설정 열기/ })).not.toBeInTheDocument();
  });

  it("says so when a manual update check finds nothing new", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    fireEvent.click(within(await openMenu("도움말")).getByRole("menuitem", { name: "업데이트 확인" }));
    await waitFor(() => expect(harness.api.updates.check).toHaveBeenCalledOnce());
    expect(await screen.findByText("최신 버전입니다")).toBeInTheDocument();
  });

  it("snoozes the desktop notifications from the 세션 menu, through the same setting the tray writes", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    fireEvent.click(within(await openMenu("세션")).getByRole("menuitem", { name: "알림 1시간 끄기" }));
    await waitFor(() =>
      expect(harness.api.settings.update).toHaveBeenCalledWith({
        notifications: { snoozedUntil: expect.any(String) },
      }),
    );
  });

  it("quits through the app rather than the tray, and folds the sidebar from 보기", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    fireEvent.click(within(await openMenu("파일")).getByRole("menuitem", { name: "종료" }));
    expect(harness.api.window.quit).toHaveBeenCalledOnce();
    // ✕ hides to the tray; 종료 must not take that path.
    expect(harness.api.window.close).not.toHaveBeenCalled();

    const shell = document.querySelector(".app-shell")!;
    expect(shell).not.toHaveClass("sidebar-collapsed");
    fireEvent.click(within(await openMenu("보기")).getByRole("menuitem", { name: "왼쪽 사이드바 접기" }));
    expect(shell).toHaveClass("sidebar-collapsed");
    fireEvent.click(within(await openMenu("보기")).getByRole("menuitem", { name: "왼쪽 사이드바 펼치기" }));
    expect(shell).not.toHaveClass("sidebar-collapsed");
  });

  it("launches a session from the 세션 submenu and names the running version in 도움말", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "powershell 터미널" });

    fireEvent.click(within(await openMenu("세션")).getByRole("menuitem", { name: /새 세션/ }));
    const submenu = await screen.findByRole("menu", { name: "새 세션" });
    expect(within(submenu).getByRole("menuitem", { name: "Codex" })).toBeDisabled();
    fireEvent.click(within(submenu).getByRole("menuitem", { name: "Claude Code" }));

    await waitFor(() =>
      expect(harness.api.terminals.create).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: atlas.id, kind: "claude" }),
      ),
    );

    expect(within(await openMenu("도움말")).getByRole("menuitem", { name: "버전 v1.0.0" })).toBeDisabled();
  });

  it("names the open folder in the command centre, opens quick open, and marks a waiting session", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("region", { name: "powershell 터미널" });

    const commandCentre = screen.getByRole("button", { name: "빠른 열기" });
    expect(commandCentre).toHaveTextContent("Atlas");
    fireEvent.click(commandCentre);
    expect(await screen.findByRole("dialog", { name: "빠른 열기" })).toBeInTheDocument();

    await act(async () => {
      harness.emitAttention({ [claudeSession.id]: "approval" });
    });
    expect(screen.getByRole("button", { name: "승인을 기다리는 세션이 있습니다" })).toHaveTextContent("!");
  });

  it("keeps the accelerators the native menu used to own", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    fireEvent.keyDown(window, { key: "F11" });
    fireEvent.keyDown(window, { key: "F12" });
    fireEvent.keyDown(window, { key: "+", ctrlKey: true });
    fireEvent.keyDown(window, { key: "-", ctrlKey: true });
    fireEvent.keyDown(window, { key: "0", ctrlKey: true });

    expect(harness.api.window.toggleFullScreen).toHaveBeenCalledOnce();
    expect(harness.api.window.toggleDevTools).toHaveBeenCalledOnce();
    expect(harness.api.window.zoom).toHaveBeenNthCalledWith(1, "in");
    expect(harness.api.window.zoom).toHaveBeenNthCalledWith(2, "out");
    expect(harness.api.window.zoom).toHaveBeenNthCalledWith(3, "reset");
    // Ctrl+R stays off the keyboard: a mistyped reload would drop every attached terminal.
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    expect(harness.api.window.reload).not.toHaveBeenCalled();
  });
});

describe("Shift+Enter", () => {
  const ESC_CR = `${String.fromCharCode(0x1b)}\r`;

  it("sends Alt+Enter to an agent that asks for it, so Codex inserts a newline instead of submitting", async () => {
    const harness = createApi({
      sessions: [codexSession],
      selection: { selectedProjectId: atlas.id, selectedSessionId: codexSession.id },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "codex 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalled());

    const terminal = terminalHarness.instances.at(-1)!;
    // False keeps xterm from also sending its own CR, which would submit the prompt anyway.
    expect(terminal.emitKey({ type: "keydown", key: "Enter", shiftKey: true })).toBe(false);

    await waitFor(() => expect(harness.api.terminals.write).toHaveBeenCalledWith(codexSession.id, ESC_CR));
  });

  it("leaves Shift+Enter alone for an agent with no substitute, so it still submits", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "powershell 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalled());

    const terminal = terminalHarness.instances.at(-1)!;
    expect(terminal.emitKey({ type: "keydown", key: "Enter", shiftKey: true })).toBe(true);
    expect(harness.api.terminals.write).not.toHaveBeenCalledWith(powershellSession.id, ESC_CR);
  });

  it("writes once per press, not again on keyup", async () => {
    const harness = createApi({
      sessions: [codexSession],
      selection: { selectedProjectId: atlas.id, selectedSessionId: codexSession.id },
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("region", { name: "codex 터미널" });
    await waitFor(() => expect(harness.api.terminals.attach).toHaveBeenCalled());

    const terminal = terminalHarness.instances.at(-1)!;
    terminal.emitKey({ type: "keydown", key: "Enter", shiftKey: true });
    expect(terminal.emitKey({ type: "keyup", key: "Enter", shiftKey: true })).toBe(false);

    await waitFor(() =>
      expect(
        (harness.api.terminals.write as ReturnType<typeof vi.fn>).mock.calls.filter(
          ([, data]) => data === ESC_CR,
        ),
      ).toHaveLength(1),
    );
  });
});

describe("folder colour", () => {
  const archive: SharedProject = {
    ...atlas,
    id: "project-archive",
    rootPath: "C:\\work\\archive",
    displayName: "Archive",
    status: "완료",
    order: 2,
  };

  const workProject = (id: string, name: string, memberId: string, order: number): WorkProject => ({
    id,
    name,
    category: "정부지원과제",
    status: "진행중",
    memo: "",
    localFolders: [],
    members: [{ projectId: memberId, role: "repo" }],
    order,
    createdAt: "2026-07-11T00:00:00.000Z",
    updatedAt: "2026-07-11T00:00:00.000Z",
  });

  const folderRow = (name: string) =>
    screen.getByRole("button", { name: `${name} 폴더 선택` }).closest(".project-row") as HTMLElement;
  const folderNode = (name: string) =>
    screen.getByRole("button", { name: `${name} 폴더 선택` }).closest(".project-node") as HTMLElement;
  // Home dashboard cards carry the same aria-label, so group lookups stay scoped to the sidebar.
  const groupNode = (name: string) =>
    within(screen.getByRole("navigation", { name: "프로젝트" }))
      .getByRole("button", { name: `${name} 프로젝트 열기` })
      .closest(".work-project-node")!;
  it("follows the folder's own agents rather than a hand-set flag", async () => {
    const harness = createApi({ projects: [atlas], sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(folderRow("Atlas")).toHaveClass("folder-idle", "selected");
    expect(folderRow("Atlas").querySelector(".folder-status-dot")).not.toBeInTheDocument();

    // Teal is "an agent is doing something right now", and nothing else says so.
    await act(async () => {
      harness.emit({ type: "status", sessionId: powershellSession.id, status: "working" });
    });
    await waitFor(() => expect(folderRow("Atlas")).toHaveClass("folder-active"));

    await act(async () => {
      harness.emit({ type: "status", sessionId: powershellSession.id, status: "idle" });
    });
    await waitFor(() => expect(folderRow("Atlas")).toHaveClass("folder-idle"));
    // The pane keeps its own colour throughout — a pane's dot is the PTY's business alone.
    expect(document.querySelector(".pane-header .status-dot")).toHaveClass("status-idle");
  });

  it("marks a pane that just finished a real turn, and not one that only flickered", async () => {
    const harness = createApi({ projects: [atlas], sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    const now = vi.spyOn(Date, "now");
    try {
      render(<App />);
      await screen.findByRole("button", { name: "Atlas 폴더 선택" });
      const pane = () => document.querySelector(".grid-pane") as HTMLElement;

      now.mockReturnValue(10_000);
      await act(async () => harness.emit({ type: "status", sessionId: powershellSession.id, status: "working" }));
      now.mockReturnValue(10_500);
      await act(async () => harness.emit({ type: "status", sessionId: powershellSession.id, status: "idle" }));
      expect(pane()).not.toHaveClass("just-completed");

      now.mockReturnValue(20_000);
      await act(async () => harness.emit({ type: "status", sessionId: powershellSession.id, status: "working" }));
      now.mockReturnValue(25_000);
      await act(async () => harness.emit({ type: "status", sessionId: powershellSession.id, status: "idle" }));
      expect(pane()).toHaveClass("just-completed", "status-idle");
      // The pane is on screen and glows already, so it does not also get a toast.
      expect(document.querySelector(".toast")).not.toBeInTheDocument();
    } finally {
      now.mockRestore();
    }
  });

  it("toasts a session the user cannot see when it fails, and opens it on click", async () => {
    const beta: SharedProject = { ...atlas, id: "project-beta", rootPath: "C:\\work\\beta", displayName: "Beta", order: 2 };
    const hidden: TerminalSessionView = { ...powershellSession, id: "session-beta", projectId: beta.id, pid: 4301 };
    const harness = createApi({ projects: [atlas, beta], sessions: [powershellSession, hidden] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    await act(async () => harness.emit({ type: "status", sessionId: hidden.id, status: "error" }));
    const toast = await screen.findByRole("button", { name: /오류로 멈췄습니다/ });
    expect(toast.closest(".toast")).toHaveClass("toast-error");

    await act(async () => fireEvent.click(toast));
    await waitFor(() => expect(document.querySelector(".toast")).not.toBeInTheDocument());
    await waitFor(() => expect(folderRow("Beta")).toHaveClass("selected"));
  });

  it("marks the document for reduced motion while the setting is on", async () => {
    const harness = createApi({ projects: [atlas], sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    const { unmount } = render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(document.documentElement).not.toHaveAttribute("data-reduce-motion");

    act(() => harness.emitSettings({ ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, reduceMotion: true } }));
    await waitFor(() => expect(document.documentElement).toHaveAttribute("data-reduce-motion"));

    act(() => harness.emitSettings(DEFAULT_SETTINGS));
    await waitFor(() => expect(document.documentElement).not.toHaveAttribute("data-reduce-motion"));
    unmount();
  });

  it("keeps the working rail and approval alert visible together, expanded and collapsed", async () => {
    const working: TerminalSessionView = { ...powershellSession, status: "working" };
    const approval: TerminalSessionView = {
      ...claudeSession,
      id: "session-approval",
      status: "awaiting-approval",
      pid: 4202,
      exitCode: null,
    };
    const harness = createApi({ projects: [atlas], sessions: [working, approval] });
    window.multiCliWork = harness.api;
    render(<App />);
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });

    act(() => harness.emitAttention({ [approval.id]: "approval" }));

    const expandedRow = folderRow("Atlas");
    expect(expandedRow).toHaveClass("folder-active", "selected");
    expect(expandedRow.querySelector(".folder-status-dot")).not.toBeInTheDocument();
    expect(within(expandedRow).getByRole("status", { name: "승인 대기 세션 있음" })).toHaveClass(
      "unread-approval",
    );

    const sessionButton = screen.getByRole("button", { name: "PowerShell 세션 열기" });
    const sessionRow = sessionButton.closest(".session-row") as HTMLElement;
    expect(sessionRow).toHaveClass("status-working", "current");
    expect(sessionRow.querySelector(".status-dot")).toHaveClass("status-working");
    expect(within(sessionButton).getByText("작업 중")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "사이드바 접기" }));
    const railRow = screen.getByRole("button", {
      name: "Atlas 폴더 선택 (작업 중) (승인 대기 세션 있음)",
    });
    expect(railRow).toHaveClass("folder-active", "selected");
    expect(railRow.querySelector(".folder-activity-dot")).toBeInTheDocument();
    expect(railRow.querySelector(".unread-approval")).toBeInTheDocument();
  });

  it("leaves the registry's 완료 flag out of it, and offers no toggle for it", async () => {
    const done: SharedProject = { ...atlas, status: "완료" };
    const harness = createApi({ projects: [done], sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    // v1.14 dropped the hand-set toggle: a second, manual record of what the sessions already say.
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    expect(folderRow("Atlas")).toHaveClass("folder-idle");
    expect(screen.queryByRole("button", { name: "Atlas 작업 완료로 표시" })).not.toBeInTheDocument();

    fireEvent.contextMenu(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    await screen.findByRole("menu");
    expect(screen.queryByRole("menuitem", { name: "작업 완료로 표시" })).not.toBeInTheDocument();
    expect(harness.api.projects.update).not.toHaveBeenCalled();
  });

  it("keeps folders with a running agent open and closes the rest, across the project and folder layers", async () => {
    const working: TerminalSessionView = { ...powershellSession, status: "working" };
    const harness = createApi({
      projects: [atlas, dashboard, archive],
      // Only Atlas has an agent running, so only its project stays open.
      sessions: [working],
      workProjects: [
        workProject("wp-vsp", "가상수술계획", atlas.id, 0),
        workProject("wp-career", "진로", archive.id, 1),
      ],
      projectTags: { "wp-vsp": ["용역"], "wp-career": ["개인"] },
      workspace: workspaceSnapshot([VSP, CAREER], [
        { workProjectId: "wp-vsp", channel: "O_SMCH", shell: "24_SMCH_VSP-1" },
        { workProjectId: "wp-career", channel: "P_Personal", shell: "26_Personal_Career-1" },
      ]),
    });
    window.multiCliWork = harness.api;
    render(<App />);

    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    fireEvent.click(screen.getByTitle("작업중인 폴더와 해당 프로젝트만 펼치기"));

    // 작업중 폴더가 없는 프로젝트만 접히고, 프로젝트 이름은 계속 보인다.
    await waitFor(() => expect(groupNode("진로")).toHaveAttribute("aria-expanded", "false"));
    expect(screen.queryByRole("button", { name: "Archive 폴더 선택" })).not.toBeInTheDocument();

    expect(groupNode("가상수술계획")).toHaveAttribute("aria-expanded", "true");
    expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "true");
    // Dashboard is 미분류 and idle, so it closes on its own without a group to close it.
    expect(folderNode("Dashboard")).toHaveAttribute("aria-expanded", "false");
  });

  it("collapses and re-expands every layer at once, and remembers it across a restart", async () => {
    // 태그 유무와 관계없이 두 프로젝트의 폴더를 함께 접고 펼친다.
    const harness = () =>
      createApi({
        projects: [atlas, dashboard],
        sessions: [],
        workProjects: [
          workProject("wp-manual", "손으로 만든 묶음", dashboard.id, 0),
          workProject("wp-vsp", "가상수술계획", atlas.id, 1),
        ],
        projectTags: { "wp-vsp": ["용역"] },
        workspace: workspaceSnapshot([VSP], [
          { workProjectId: "wp-vsp", channel: "O_SMCH", shell: "24_SMCH_VSP-1" },
        ]),
      });
    window.multiCliWork = harness().api;
    const view = render(<App />);

    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    await screen.findByRole("button", { name: "Atlas 폴더 선택" });
    fireEvent.click(screen.getByTitle("모든 프로젝트와 폴더 접기"));

    await waitFor(() => expect(groupNode("가상수술계획")).toHaveAttribute("aria-expanded", "false"));
    expect(groupNode("손으로 만든 묶음")).toHaveAttribute("aria-expanded", "false");
    expect(within(nav).queryByRole("button", { name: "Atlas 폴더 선택" })).not.toBeInTheDocument();

    // 프로젝트와 폴더의 접힘 상태는 재시작 뒤에도 유지된다.
    view.unmount();
    window.multiCliWork = harness().api;
    render(<App />);

    await waitFor(() => expect(groupNode("손으로 만든 묶음")).toHaveAttribute("aria-expanded", "false"));
    expect(groupNode("가상수술계획")).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(screen.getByTitle("모든 프로젝트와 폴더 펼치기"));

    await waitFor(() => expect(groupNode("손으로 만든 묶음")).toHaveAttribute("aria-expanded", "true"));
    expect(groupNode("가상수술계획")).toHaveAttribute("aria-expanded", "true");
    expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "true");
    expect(folderNode("Dashboard")).toHaveAttribute("aria-expanded", "true");
  });

  /**
   * Clicking the row of the place already on screen used to re-select what was selected, which
   * showed nothing. It now folds that row away, so the click that cannot open anything closes it.
   */
  it("folds the row already on screen instead of opening it again, on both layers", async () => {
    const harness = createApi({
      projects: [atlas, dashboard],
      sessions: [powershellSession],
      workProjects: [workProject("wp-live", "진행 과제", atlas.id, 0)],
    });
    window.multiCliWork = harness.api;
    render(<App />);

    // Atlas's grid is what the app boots into, so its row is the one with nothing left to open.
    await screen.findByRole("region", { name: "powershell 터미널" });
    expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    await waitFor(() => expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "false"));
    // Folding the tree row does not take the folder's work off the grid.
    expect(screen.getByRole("region", { name: "powershell 터미널" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    await waitFor(() => expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "true"));

    // Another folder is not on screen, so its row still opens — and unfolds — as before.
    fireEvent.click(screen.getByRole("button", { name: "Dashboard 폴더 선택" }));
    await waitFor(() => expect(folderNode("Dashboard")).toHaveAttribute("aria-expanded", "true"));
    expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "true");

    // The group layer answers the same way: its page opens with the group unfolded, and the next
    // click on it folds the group without leaving the page.
    const group = () =>
      within(screen.getByRole("navigation", { name: "프로젝트" })).getByRole("button", {
        name: "진행 과제 프로젝트 열기",
      });
    fireEvent.click(screen.getByTitle("모든 프로젝트와 폴더 접기"));
    await waitFor(() => expect(groupNode("진행 과제")).toHaveAttribute("aria-expanded", "false"));

    fireEvent.click(group());
    await waitFor(() => expect(groupNode("진행 과제")).toHaveAttribute("aria-expanded", "true"));

    fireEvent.click(group());
    await waitFor(() => expect(groupNode("진행 과제")).toHaveAttribute("aria-expanded", "false"));
  });

  /**
   * A fold is remembered across restarts, and so is opening the folder again: a folder the user
   * navigated back into is not folded any more, so the next start must not hide its rows (R13).
   */
  it("opening a folded folder un-folds it for the next start too", async () => {
    const harness = () =>
      createApi({
        projects: [atlas, dashboard],
        sessions: [powershellSession],
        workProjects: [workProject("wp-live", "진행 과제", atlas.id, 0)],
      });
    window.multiCliWork = harness().api;
    const view = render(<App />);
    const stored = () =>
      (JSON.parse(localStorage.getItem("multi-cli-work.projects.v1") ?? "{}") as { collapsed?: string[] }).collapsed;

    // Fold Atlas while its grid is on screen, then leave for Dashboard — Atlas stays folded.
    await screen.findByRole("region", { name: "powershell 터미널" });
    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    await waitFor(() => expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(screen.getByRole("button", { name: "Dashboard 폴더 선택" }));
    await waitFor(() => expect(folderNode("Dashboard")).toHaveAttribute("aria-expanded", "true"));
    expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "false");
    expect(stored()).toEqual([atlas.id]);

    // Coming back opens the folder — and forgets the fold.
    fireEvent.click(screen.getByRole("button", { name: "Atlas 폴더 선택" }));
    await waitFor(() => expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "true"));
    expect(stored()).toEqual([]);

    view.unmount();
    window.multiCliWork = harness().api;
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    await waitFor(() => expect(folderNode("Atlas")).toHaveAttribute("aria-expanded", "true"));
    expect(within(nav).getByRole("button", { name: "PowerShell 세션 열기" })).toBeInTheDocument();
  });

  it("폴더 체버론은 선택과 따로 논다 — 접어도 그리드는 그대로다", async () => {
    const harness = createApi({ projects: [atlas, dashboard], sessions: [powershellSession] });
    window.multiCliWork = harness.api;
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "프로젝트" });
    fireEvent.click(within(nav).getByRole("button", { name: "Dashboard 폴더 선택" }));
    await waitFor(() => expect(document.querySelector(".workspace-title")).toHaveTextContent("Dashboard"));
    expect(folderRow("Dashboard")).toHaveClass("selected");

    // 체버론은 접기만 한다 — 보고 있던 폴더를 접어도 화면은 그 폴더에 그대로 머문다.
    fireEvent.click(within(nav).getByRole("button", { name: "Dashboard 접기" }));
    await waitFor(() => expect(folderNode("Dashboard")).toHaveAttribute("aria-expanded", "false"));
    expect(document.querySelector(".workspace-title")).toHaveTextContent("Dashboard");
    expect(folderRow("Dashboard")).toHaveClass("selected");

    fireEvent.click(within(nav).getByRole("button", { name: "Dashboard 펼치기" }));
    await waitFor(() => expect(folderNode("Dashboard")).toHaveAttribute("aria-expanded", "true"));
  });
});

describe("settings entry points", () => {
  it("타이틀바 설정 버튼이 설정 다이얼로그를 연다", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    fireEvent.click(await screen.findByRole("menuitem", { name: "설정" }));
    expect(await screen.findByRole("dialog", { name: "설정" })).toBeInTheDocument();
  });

  it("명령 팔레트의 설정 열기 명령이 같은 다이얼로그를 연다", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    fireEvent.change(await screen.findByRole("textbox", { name: "빠른 열기 검색" }), { target: { value: "설정 열기" } });
    fireEvent.click(await screen.findByText("파일: 설정 열기"));
    expect(await screen.findByRole("dialog", { name: "설정" })).toBeInTheDocument();
  });
});

describe("keymap dispatcher", () => {
  it("F5 refreshes files without reloading the window or session", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await xtermFor(powershellSession.id);
    await waitFor(() => expect(harness.api.workspaceFiles.listDirectory).toHaveBeenCalled());
    vi.mocked(harness.api.workspaceFiles.listDirectory).mockResolvedValue([
      { name: "f5.md", relativePath: "f5.md", kind: "file", extension: "md", executable: false, mtimeMs: 0 },
    ]);
    const event = new KeyboardEvent("keydown", { key: "F5", bubbles: true, cancelable: true });
    fireEvent(window, event);
    expect(event.defaultPrevented).toBe(true);
    expect(await screen.findByText("f5.md")).toBeInTheDocument();
    expect(harness.api.terminals.refresh).not.toHaveBeenCalled();
    expect(harness.api.window.reload).not.toHaveBeenCalled();
  });

  it("Ctrl+1이 (두 번째가 아니라) 첫 번째 슬롯의 세션을 포커스한다", async () => {
    const harness = createApi({
      sessions: [{ ...powershellSession, updatedAt: "2026-07-11T03:00:00.000Z" }, claudeSession],
      selection: { selectedProjectId: atlas.id, selectedSessionId: claudeSession.id },
    });
    window.multiCliWork = harness.api;
    render(<App />);
    await xtermFor(powershellSession.id);
    const before = vi.mocked(harness.api.terminals.select).mock.calls.length;
    fireEvent.keyDown(window, { key: "1", ctrlKey: true });
    await waitFor(() => {
      const calls = vi.mocked(harness.api.terminals.select).mock.calls.slice(before);
      expect(calls).toContainEqual([atlas.id, powershellSession.id]);
    });
  });

  it("텍스트 입력이 포커스를 쥔 동안 Ctrl+1은 무시된다", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    await xtermFor(powershellSession.id);
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    const before = vi.mocked(harness.api.terminals.select).mock.calls.length;
    fireEvent.keyDown(input, { key: "1", ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(harness.api.terminals.select).mock.calls.length).toBe(before);
    input.remove();
  });

  it("Ctrl+,가 설정을 연다", async () => {
    const harness = createApi();
    window.multiCliWork = harness.api;
    render(<App />);
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: "설정" })).toBeInTheDocument();
  });
});

describe("usage gauge placement", () => {
  it("renders the usage gauge in the title bar, reads on opening, and forces a reading from its button", async () => {
    const harness = createApi();
    const usageSnapshot = {
      claude: null,
      codex: {
        windows: [{ kind: "5h" as const, usedPercent: 42, resetsAt: null }],
        plan: "pro",
        updatedAt: new Date().toISOString(),
      },
      agy: null,
    };
    vi.mocked(harness.api.usage.state).mockResolvedValue(usageSnapshot);
    vi.mocked(harness.api.usage.refresh).mockResolvedValue({ snapshot: usageSnapshot, issues: {} });
    window.multiCliWork = harness.api;

    const { container } = render(<App />);
    const sidebar = container.querySelector(".project-sidebar") as HTMLElement;
    const titleBar = container.querySelector(".title-bar") as HTMLElement;

    const gauge = await within(titleBar).findByRole("button", { name: /구독 사용량/ });
    expect(within(sidebar).queryByRole("button", { name: /구독 사용량/ })).toBeNull();

    fireEvent.click(gauge);
    expect(await screen.findByRole("dialog", { name: "구독 사용량" })).toBeInTheDocument();
    expect(harness.api.usage.refresh).toHaveBeenCalledTimes(1);
    expect(harness.api.usage.refresh).toHaveBeenLastCalledWith();

    vi.mocked(harness.api.usage.refresh).mockRejectedValueOnce(new Error("ipc"));
    fireEvent.click(await screen.findByRole("button", { name: "새로 읽기" }));
    expect(harness.api.usage.refresh).toHaveBeenLastCalledWith({ force: true });
    expect(await screen.findByText("사용량을 읽지 못했습니다.")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "새로 읽기" }));
    await waitFor(() => expect(screen.queryByText("사용량을 읽지 못했습니다.")).toBeNull());
  });
});
