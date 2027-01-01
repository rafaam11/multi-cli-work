import { codexIndicatorUpdate } from "./providers/codex-indicators";
import {
  app,
  globalShortcut,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  shell,
  utilityProcess,
} from "electron";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type AgentDefinition, isCodingAgentId } from "../shared/agent-types";
import { findAgyConversation, readAgyConversationLink, readAgyTranscriptLink } from "./providers/agy-conversation";
import { AGY_JK_MCP_SCRIPT_ENV, AGY_LINK_DIR_ENV, ensureAgyIntegration } from "./providers/agy-integration";
import type { AgentsSnapshot, ProviderAvailability } from "../shared/api-types";
import type { SessionProgress, TerminalEvent } from "../shared/terminal-types";
import { notificationsMuted, type AppSettings, type AppSettingsPatch, type NotifiableStatus } from "../shared/settings-types";
import { agentsById, readAgentRegistry } from "./agents/agent-registry";
import { openAgentRegistryForEditing } from "./agents/agent-registry-file";
import { createRetryableDisposer, createShutdownStage } from "./runtime-disposal";
import { APP_STATE_DIR } from "./harness/config";
import { HarnessService } from "./harness/harness-service";
import { QmdService } from "./harness/services/qmd-service";
import type { HarnessEvent } from "../shared/harness/harness-view-types";
import { installProgress } from "./harness/install/session";
import { harnessResourcesDir } from "./harness/paths";
import { pcInstallContext } from "./harness/pc-context";
import { createSettingsService, type SettingsService } from "./settings/settings-store";
import {
  CONTROL_ENDPOINT_ENV,
  CONTROL_PIPE_ENV,
  resolveControlPipeName,
  CONTROL_TOKEN_ENV,
  ensureControlCli,
  JK_MCP_SCRIPT,
} from "./control/control-cli-installer";
import { jkMcpLaunchArgs, removeJkMcpConfig } from "./control/jk-mcp-launch";
import { handleControlCommand, type ControlCommandContext } from "./control/control-commands";
import { DeliveryQueue, sessionLabel } from "./control/delivery-queue";
import { TopicBus } from "./bus/topic-bus";
import { OVERLAP_CHIP_KEY, PeerDigestService } from "./bus/peer-digest";
import type { PeerScope } from "./bus/peer-directory";
import { TurnPublisher, statusTopic } from "./bus/session-topics";
import { EditOverlapTracker } from "./bus/edit-overlap";
import { buildBusSnapshot } from "./bus/bus-snapshot";
import { TaskWatcher } from "./bus/task-watcher";
import { TopicSubscriptions } from "./bus/topic-subscriptions";
import { createWorkbenchStore } from "./workbench/workbench-store";
import { ActivityJournal } from "./workbench/activity-journal";
import { UsageHistoryStore } from "./usage/usage-history";
import { BoardService } from "./board/board-service";
import { BoardStore } from "./board/board-store";
import { startControlServer } from "./control/control-server";
import { registerMainIpc } from "./ipc";
import { GitHubService } from "./github/github-service";
import { PullRequestReviewService } from "./github/review-service";
import {
  checkoutGitBranch,
  commitGitFiles,
  createGitBranch,
  fetchGitRemote,
  pullGitFastForward,
  pushCurrentBranch,
  readGitFileOriginal,
  readGitPanelData,
} from "./projects/git-commands";
import { pullBaseBranch, readBasePullTarget } from "./projects/base-pull";
import { createProjectActions } from "./projects/project-actions";
import { registerGitGraphIpc } from "./git-graph/git-graph-ipc";
import { GitGraphWindows, hasGitGraph } from "./git-graph/git-graph-windows";
import { resolveRendererTarget } from "./window-security";
import { HtmlPreviewController } from "./providers/html-preview-controller";
import { HtmlPreviewView } from "./providers/html-preview-view";
import { AgentBrowser } from "./browser/agent-browser";
import { ChromeHost } from "./browser/chrome-host";
import { locateBrowser } from "./browser/chrome-locator";
import { SessionDownloads } from "./browser/session-downloads";
import { ProjectService } from "./projects/project-service";
import { PROJECT_REGISTRY_PATH, readProjectRegistry, restoreProjectRegistryFromBackup } from "./projects/project-registry";
import { WorkProjectService } from "./projects/work-project-service";
import { WORK_PROJECT_REGISTRY_PATH, readWorkProjectRegistry } from "./projects/work-project-registry";
import { PROJECT_TAGS_PATH, readProjectTags, setProjectTags } from "./projects/project-tags-registry";
import { tagsOf } from "../shared/project-tags-types";
import {
  renderWorkProjectBrief,
  pruneSessionBriefs,
  writeSessionBrief,
  type WorkProjectBriefMember,
} from "./projects/work-project-brief";
import { createRepoSyncService, harnessManagerRoot } from "./repo-sync/repo-sync-service";
import { repoSyncForSession } from "./repo-sync/repo-sync-brief";
import { createNoticeGate, sessionNotice } from "./repo-sync/repo-sync-notice";
import { resolveWorkProjectRepoPaths } from "./repo-sync/work-project-repos";
import { createRepoLock } from "./repo-sync/repo-lock";
import {
  changedPathsForRoot,
  createWorkspaceEntry,
  duplicateWorkspaceEntry,
  listWorkspaceDirectory,
  normalizeForCompare,
  openWorkspaceEntry,
  readWorkspaceFile,
  renameWorkspaceEntry,
  resolveTerminalPath,
  resolveWorkspaceEntryPath,
  resolveWorkspaceFilePath,
  searchWorkspaceFiles,
  trashWorkspaceEntry,
  withinRoot,
  writeWorkspaceFile,
} from "./projects/workspace-files";
import { WorktreeService } from "./projects/worktree-service";
import { createTerminalPathService } from "./projects/terminal-paths";
import { ensureClaudeIntegration, writeClaudeSettings } from "./providers/claude-integration";
import { createClaudeThemeSync, watchUserClaudeSettings } from "./providers/claude-theme";
import { ensureCodexIntegration } from "./providers/codex-integration";
import { ensurePowerShellIntegration } from "./providers/powershell-integration";
import { SessionWorkspaceReader } from "./providers/session-workspace";
import { detectProviderExecutables, type ProviderExecutables } from "./providers/provider-launch";
import type { FileExplorerTarget } from "../shared/file-explorer-types";
import { startProviderStatusWatcher } from "./providers/provider-status";
import { findClaudeTranscript, SessionTitleReader } from "./providers/session-title";
import { defaultTranscriptIo } from "./providers/transcript-tail";
import { AgentEditReader } from "./providers/agent-edits";
import type { AttentionSnapshot } from "./attention-policy";
import { createSessionAttentionController } from "./session-attention-controller";
import { MobileAttentionStore } from "./remote/mobile-attention-store";
import { isMainWindowSender, mainWindowState, sendToMainWindow } from "./main-window";
import { checkForUpdates, openReleasesPage, openRepositoryPage, updaterStatus } from "./updater";
import { discoverSessionEnvironment, prependPath } from "./platform-env";
import { SessionMarksStore } from "./state/session-marks";
import { TerminalCoordinator } from "./terminal/terminal-coordinator";
import {
  RestartingTerminalWorker,
  type RestartableTerminalWorkerTransport,
} from "./terminal/restarting-terminal-worker";
import { consumeRecoveryMarker, writeRecoveryMarkerSync } from "./state/recovery-marker";
import { createSummonShortcut } from "./summon-shortcut";
import { RemoteAccess } from "./remote/remote-access";
import { RemoteDeviceStore } from "./remote/device-store";
import { PairingCodes } from "./remote/pairing-codes";
import { RemoteSessionHub, toRemoteTurn } from "./remote/remote-session-hub";
import { PendingRequests } from "./remote/pending-requests";
import { RemoteConversationFeed } from "./remote/remote-conversation-feed";
import { ConversationReader } from "./providers/conversation-reader";
import { FLOW_BOARD_LIMIT, RemoteFlowFeed } from "./remote/remote-flow-feed";
import type { RemoteMirror } from "../shared/remote-types";
import { readShellArtifact } from "./remote/shell-artifact";
import { TerminalSizeArbiter } from "./remote/size-arbiter";
import { UNKNOWN_DEVICE_NAME, watchSizeOwners } from "./remote/size-owner-events";
import { tailscaleAddresses } from "./remote/tailscale-address";
import { buildRemoteCatalog } from "./remote/remote-catalog";
import { desktopPresence, PRESENCE_IDLE_THRESHOLD_SECONDS } from "./remote/desktop-presence";
import { assertNotReviewSession } from "./terminal/review-guard";
import { RemoteHostRegistry } from "./remote-client/host-registry";
import { pairWithHost } from "./remote-client/pair-host";
import { createRemoteHostsService } from "./remote-client/remote-hosts-service";
import { RemoteWindows } from "./remote-client/remote-windows";
import { createWindowBoundsStore } from "./remote-client/remote-window-bounds";
import { HostStatusLink } from "./remote-client/host-status-link";
import { HostStatusLinks } from "./remote-client/host-status-links";
import { createStatusSocket } from "./remote-client/status-socket";
import { trayIconDataUrl } from "./tray-icon";
import { SessionIndicatorTracker } from "./terminal/session-indicators";
import { RemoteControlMonitor } from "./remote-control/remote-control-monitor";
import { HumanInputTracker } from "./terminal/human-input-tracker";
import { claudeUsageAllowed, fetchClaudeUsage, parseClaudeUsage, readClaudeCredentials } from "./usage/claude-usage";
import { readCodexUsage } from "./usage/codex-usage";
import { readAgyUsage } from "./usage/agy-usage";
import { USAGE_PROVIDER_NAMES } from "../shared/usage-types";
import { HandoffService } from "./handoff/handoff-service";
import { DriveBase } from "./harness/drive-base";
import { parseUsageSnapshot, UsageService, type ClaudeReading } from "./usage/usage-service";
import { createSystemMonitor } from "./system-monitor/system-monitor";
import { aggregateTaskbarProgress, type TaskbarProgress } from "./window-progress";
import { PcRootsProvider } from "./settings/pc-roots";
import { createProfileGateway } from "./profile/profile-gateway";

function stringEnvironment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function availability(executables: ProviderExecutables): ProviderAvailability {
  return { vscode: executables.vscode !== null };
}

export interface DesktopRuntime {
  coordinator: TerminalCoordinator;
  settings: SettingsService;
  /** Saves a settings patch and tells every window — what the settings dialog does, for the tray. */
  updateSettings(patch: AppSettingsPatch): Promise<AppSettings>;
  markVisibleSessionsSeen(): Promise<void>;
  markMobileVisibleSeen(): Promise<void>;
  /** 호스트 창이 보여 주는 세션 중 기기가 크기를 가진 것을 데스크톱 크기로 되찾는다. */
  reclaimVisibleSizes(): Promise<void>;
  writeRecoveryMarker(): void;
  /** 하네스 설치가 도는 중인지. 종료 확인이 묻는다. */
  harnessInstalling(): boolean;
  dispose(): Promise<void>;
}

/** What the custom title bar needs from the app shell, which only `index.ts` owns. */
export interface DesktopWindowHost {
  /** Lazy, because the runtime is built before the window exists. */
  getMainWindow(): BrowserWindow | null;
  /** 파일▸종료: the confirm-then-tear-down path, not a bare `app.quit()`. */
  requestQuit(): Promise<void>;
}

/** Chrome's own zoom steps, so Ctrl+= feels the way it does in a browser or VS Code. */
const ZOOM_STEP = 0.5;
const ZOOM_LIMIT = 3;

export async function createDesktopRuntime(
  showMainWindow: () => void,
  installUpdate: () => Promise<void>,
  applyAttention: (attention: AttentionSnapshot) => void = () => undefined,
  host: DesktopWindowHost,
): Promise<DesktopRuntime> {
  const userData = app.getPath("userData");
  const statePath = path.join(userData, "state.json");
  const recoveryMarkerPath = path.join(userData, "shutdown-recovery.json");
  await consumeRecoveryMarker(recoveryMarkerPath, statePath);
  const settingsService = await createSettingsService(path.join(userData, "settings.json"));
  // Set once updateSettings exists below: a saved browser site must reach the window like any other change.
  let runtimeUpdateSettings: (patch: AppSettingsPatch) => Promise<AppSettings> = (patch) => settingsService.update(patch);
  const workbench = await createWorkbenchStore(path.join(userData, "workbench-state.json"), settingsService.current().fanOut.templates);
  const usageHistory = new UsageHistoryStore(path.join(userData, "usage-history.json"));
  const pcRoots = new PcRootsProvider(
    () => settingsService.current().pcRoots,
    {},
    () => settingsService.current().driveKind,
  );
  // 노션 연동은 v1.67에서 뺐다. 예전 버전이 남긴 암호화 토큰 파일은 쓸 곳이 없으니 지운다.
  void fs.rm(path.join(userData, "notion-credentials.json"), { force: true }).catch(() => undefined);
  // Duet 커밋 수신도 뺐다(2026-12-30). 이미 알린 커밋을 적어 두던 파일은 쓸 곳이 없다.
  void fs.rm(path.join(userData, "duet-watch.json"), { force: true }).catch(() => undefined);
  // Linear 브리프도 뺐다(2026-12-30). 암호화해 둔 API 키와 세션별 기록 표식은 쓸 곳이 없으니 지운다.
  void fs.rm(path.join(userData, "linear-credentials.json"), { force: true }).catch(() => undefined);
  void fs.rm(path.join(userData, "session-linear"), { recursive: true, force: true }).catch(() => undefined);
  const registryPath = process.env.MULTI_CLI_WORK_REGISTRY_PATH;
  // Both transcript directories are only overridden so tests can point at a fixture.
  const claudeProjectsDirectory = process.env.MULTI_CLI_WORK_CLAUDE_PROJECTS_DIR;
  const codexSessionsDirectory = process.env.MULTI_CLI_WORK_CODEX_SESSIONS_DIR;
  const claudeIntegration = await ensureClaudeIntegration(userData, process.platform);
  // Claude Code paints with its own theme; new sessions take the app's light or dark through the
  // app-owned --settings file. "system" resolves the same way the renderer's prefers-color-scheme does.
  const userClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  const claudeTheme = createClaudeThemeSync({
    enabled: () => settingsService.current().appearance.claudeTheme,
    appTheme: () => {
      const preference = settingsService.current().appearance.theme;
      if (preference !== "system") return preference;
      return nativeTheme.shouldUseDarkColors ? "dark" : "light";
    },
    userConfigDir: userClaudeConfigDir,
    write: (theme) => writeClaudeSettings(claudeIntegration, process.platform, theme),
  });
  await claudeTheme.sync();
  const syncClaudeTheme = () => void claudeTheme.sync();
  nativeTheme.on("updated", syncClaudeTheme);
  // A /theme picked mid-run (a colour-blind preset, a custom theme) reaches the next session too.
  const stopWatchingClaudeSettings = watchUserClaudeSettings(userClaudeConfigDir, syncClaudeTheme);
  const codexIntegration = await ensureCodexIntegration({ userData });
  // The app's agy plugin (`~/.gemini/config/plugins/multi-cli-work`): jk, conversation link, brief, turns.
  await ensureAgyIntegration().catch((error) => console.error("Failed to write the Antigravity plugin", error));
  const shellIntegrationPath = process.platform === "win32" ? await ensurePowerShellIntegration(userData) : undefined;
  const sessionWorkspaceReader = new SessionWorkspaceReader();
  const titleReader = new SessionTitleReader();
  const agentEditReader = new AgentEditReader();
  // "그 외 변경" (non-agent) highlighting compares a file's mtime against this. Defaults to app start
  // and is reset per-root to Date.now() by "변경 표시 지우기" (workspaceFiles.clearChanges below).
  const appStartMs = Date.now();
  const changeBaselines = new Map<string, number>();
  const changeBaselineFor = (rootPath: string): number =>
    changeBaselines.get(normalizeForCompare(path.resolve(rootPath), process.platform)) ?? appStartMs;
  // jk-coding-cli: the client lands in userData/bin (joined to every session's PATH below), the
  // token rotates per app run, and the pipe name can be overridden so a dev build next to an
  // installed one gets its own pipe instead of silently losing the CLI.
  const controlCli = await ensureControlCli(userData, process.platform, path.join(__dirname, JK_MCP_SCRIPT));
  // Per-session MCP configs carry this run's token; last run's are dead weight.
  const jkMcpConfigDir = path.join(userData, "mcp");
  await removeJkMcpConfig(jkMcpConfigDir).catch(() => undefined);
  const controlPipeName = resolveControlPipeName(process.env, userData);
  const controlToken = crypto.randomUUID();
  const providerEnvironment = await discoverSessionEnvironment(stringEnvironment());
  const projectService = new ProjectService({ registryPath });
  // Like MULTI_CLI_WORK_REGISTRY_PATH: only overridden so tests can point at a fixture.
  const workProjectRegistryPath = process.env.MULTI_CLI_WORK_WORK_PROJECTS_PATH;
  // Like MULTI_CLI_WORK_REGISTRY_PATH: only overridden so tests can point at a fixture.
  const projectTagsPath = process.env.MULTI_CLI_WORK_PROJECT_TAGS_PATH;
  const projectTagsOptions = projectTagsPath ? { registryPath: projectTagsPath } : {};
  const workProjectService = new WorkProjectService({
    ...(workProjectRegistryPath ? { registryPath: workProjectRegistryPath } : {}),
    // 동기 캐시라 게터가 매번 최신 설정을 준다 — 설정 창에서 기본 구분을 바꾸면 다음 생성부터 반영된다.
    defaultCategory: () => settingsService.current().projects.defaultCategory,
    platform: process.platform,
  });
  // 업무 프로젝트 레포 일괄 최신화. 엔진·정책은 harness-manager에서 옮겨 온 원본이고(프로세스 안에서 돈다),
  // 업무 프로젝트 → 레포 경로 풀기만 여기서 한다.
  const passRepoSyncNotice = createNoticeGate();
  const repoSync = createRepoSyncService({
    resolve: async (workProjectId) => {
      const workProject = (
        await readWorkProjectRegistry({ ...(workProjectRegistryPath ? { registryPath: workProjectRegistryPath } : {}) })
      ).workProjects[workProjectId];
      if (!workProject) return null;
      const { registry } = await readProjectRegistry({ registryPath });
      return {
        label: workProject.name,
        paths: resolveWorkProjectRepoPaths(workProject, registry, process.platform),
      };
    },
  });
  const agentRegistryPath = process.env.MULTI_CLI_WORK_AGENTS_PATH;
  const agentOptions = { ...(agentRegistryPath ? { registryPath: agentRegistryPath } : {}), platform: process.platform };

  // `agents.json` is the user's to edit while the app runs, so the registry is re-read whenever the
  // renderer asks for the list rather than pinned at startup.
  let agentSnapshot = await readAgentRegistry(agentOptions);
  let agentMap = agentsById(agentSnapshot.agents);
  let executablePromise: Promise<ProviderExecutables> | null = null;
  const getExecutables = () =>
    (executablePromise ??= detectProviderExecutables(agentSnapshot.agents, process.platform, providerEnvironment));

  /** What a PATH lookup depends on. The renderer asks for the list on every window focus, and each
   *  lookup spawns `where.exe` per agent — so only an actual change to the agents is worth a rescan. */
  const executableKey = (agents: readonly AgentDefinition[]): string =>
    agents.map((agent) => `${agent.id}:${agent.commands.join(",")}`).join("|");

  async function listAgents(): Promise<AgentsSnapshot> {
    const previousKey = executableKey(agentSnapshot.agents);
    agentSnapshot = await readAgentRegistry(agentOptions);
    agentMap = agentsById(agentSnapshot.agents);
    if (executableKey(agentSnapshot.agents) !== previousKey) executablePromise = null;
    const executables = await getExecutables();
    return {
      agents: agentSnapshot.agents.map((agent) => ({ ...agent, available: executables.agents[agent.id] !== null })),
      ...(agentSnapshot.warning !== undefined ? { warning: agentSnapshot.warning } : {}),
    };
  }

  const getProject = async (projectId: string) =>
    (await readProjectRegistry({ registryPath })).registry.projects[projectId] ?? null;

  const worktreeRegistryPath = process.env.MULTI_CLI_WORK_WORKTREES_PATH;
  // The service and the coordinator call each other (session teardown ↔ worktree cwd lookup);
  // the explicit annotations break the resulting inference cycle.
  const worktrees: WorktreeService = new WorktreeService({
    ...(worktreeRegistryPath ? { registryPath: worktreeRegistryPath } : {}),
    getProject,
    stopWorktreeSessions: (worktreeId) => coordinator.stopWorktreeSessions(worktreeId),
    removeWorktreeSessions: (worktreeId) => coordinator.removeWorktreeSessions(worktreeId),
    hasWorktreeSessions: (worktreeId) => coordinator.list().some((session) => session.worktreeId === worktreeId),
    idFactory: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
  });

  // Made with the session bus further down; the coordinator's edit reader reports into them.
  let editOverlaps: EditOverlapTracker | null = null;
  let schedulePeerDigests: (() => void) | null = null;
  const worker = new RestartingTerminalWorker(
    () =>
      utilityProcess.fork(path.join(__dirname, "terminal-worker.js"), [], {
        serviceName: "Multi CLI Work PTY",
      }) as RestartableTerminalWorkerTransport,
  );
  const sessionTurnDir = path.join(userData, "session-turns");
  const peerDigestDir = path.join(userData, "peer-digests");
  // Digests describe the sessions of a run that is over: none of them may reach a new session.
  await fs.rm(peerDigestDir, { recursive: true, force: true }).catch(() => undefined);
  const agyLinkDir = path.join(userData, "agy-links");
  const sessionEnvironment = prependPath(
    {
      ...providerEnvironment,
      MULTI_CLI_WORK_STATUS_DIR: claudeIntegration.statusDir,
      MULTI_CLI_WORK_ACTIVITY_DIR: path.join(userData, "activity-events"),
      // The app's agy plugin names each session's conversation here (agy-integration.ts).
      [AGY_LINK_DIR_ENV]: agyLinkDir,
      ...(settingsService.current().handoff.turnRecord ? { MULTI_CLI_WORK_TURN_DIR: sessionTurnDir } : {}),
      [CONTROL_PIPE_ENV]: controlPipeName,
      [CONTROL_TOKEN_ENV]: controlToken,
      // Where each session's hook finds what its peers are doing (bus/peer-digest.ts).
      MULTI_CLI_WORK_PEER_DIGEST_DIR: peerDigestDir,
    },
    controlCli.binDir,
  );
  // An inherited value (app launched inside another instance's terminal) must not survive when recording is off.
  if (!settingsService.current().handoff.turnRecord) delete sessionEnvironment.MULTI_CLI_WORK_TURN_DIR;
  // The same for what is set per launch only when it applies: the brief of a folder in a work
  // project, the jk server of an agy session that is offered it.
  delete sessionEnvironment.MULTI_CLI_WORK_PROJECT_BRIEF;
  delete sessionEnvironment[AGY_JK_MCP_SCRIPT_ENV];
  const indicators = new SessionIndicatorTracker();
  // `claude remote-control` 패인의 출력에서 서버 상태를 읽어 칩과 폴더 머리줄 버튼에 내보낸다.
  const remoteControl = new RemoteControlMonitor({
    sessionKind: (sessionId) => coordinator.list().find((session) => session.id === sessionId)?.kind ?? null,
    setChip: (sessionId, chip) => indicators.setChip(sessionId, chip),
    now: () => new Date().toISOString(),
  });
  const coordinator: TerminalCoordinator = new TerminalCoordinator({
    onCodexStatus: (sessionId, event) => {
      const update = codexIndicatorUpdate(event);
      if (update.clearTool) indicators.clearChips(sessionId, "codex-tool");
      for (const chip of update.chips) indicators.setChip(sessionId, chip);
    },
    worker,
    statePath,
    marks: new SessionMarksStore(path.join(userData, "session-marks.json")),
    logDir: path.join(userData, "session-logs"),
    statusDir: claudeIntegration.statusDir,
    claudeSettingsPath: claudeIntegration.settingsPath,
    getProject,
    getWorktree: (worktreeId) => worktrees.get(worktreeId),
    shellIntegrationPath,
    readWorkspace: (transcriptPath, since) => sessionWorkspaceReader.read(transcriptPath, since),
    resolveWorkspace: async (projectId, cwd) => worktrees.resolveSessionWorkspace(
      projectId, cwd, Object.values((await readProjectRegistry({ registryPath })).registry.projects),
    ),
    getExecutables,
    /**
     * 세션의 폴더가 무엇에 속하는지 두 갈래로 답하고 한 파일로 합친다: 업무 프로젝트(팀즈·노션·
     * 레포)와 ws-root 워크스페이스(프로젝트·형제 레포·데이터셋). 둘 중 하나만 있어도 브리프가
     * 나가고, 둘 다 없으면 null이라 세션은 브리프 없이 평소대로 열린다.
     *
     * 파일 이름은 업무 프로젝트가 아니라 **폴더** 기준이다 — 같은 업무 프로젝트의 두 폴더도
     * 워크스페이스 절(형제 레포·데이터셋)이 다르기 때문.
     */
    getWorkProjectBrief: async (projectId, launch) => {
      const { registry } = await readProjectRegistry({ registryPath });
      const workProjectRegistry = await readWorkProjectRegistry({
        ...(workProjectRegistryPath ? { registryPath: workProjectRegistryPath } : {}),
      });
      const workProject = Object.values(workProjectRegistry.workProjects).find((candidate) =>
        candidate.members.some((member) => member.projectId === projectId),
      );
      // Claude·Codex 세션을 띄우는 김에 그 업무 프로젝트의 레포를 최신화한다. 최대 3초만 기다리고 그때까지의
      // 요약을 브리프에 싣는다 — 남은 레포는 뒤에서 마저 돈다. 실패·지연은 세션 시작을 막지 않는다(계약 §7).
      // 건너뜀·실패는 앱 알림으로도 띄운다. 나머지 절을 만드는 동안 함께 돈다.
      const syncRepos =
        workProject !== undefined &&
        isCodingAgentId(launch.agentId) &&
        settingsService.current().general.repoSyncOnSessionStart;
      const repoSyncSection = syncRepos
        ? repoSyncForSession(repoSync, workProject.id).then(({ section, report }) => {
            const notice = report ? sessionNotice(workProject.id, launch.sessionId, report) : null;
            if (notice && passRepoSyncNotice(notice, Date.now())) {
              sendToMainWindow(host.getMainWindow(), "repo-sync:session-notice", notice);
            }
            return section;
          })
        : Promise.resolve(null);
      const tags = workProject ? tagsOf(await readProjectTags(projectTagsOptions), workProject.id) : [];
      const workProjectSection = workProject
        ? renderWorkProjectBrief(
            workProject,
            workProject.members
              .map((member) => ({ project: registry.projects[member.projectId] ?? null, role: member.role }))
              .filter((member): member is WorkProjectBriefMember => member.project !== null),
            tags,
            // 문서 어휘(드라이브·팀즈)는 문서 폴더가 어느 루트 아래에 있는지로 정해진다.
            {
              teamsSyncRoot: workProjectRegistry.teamsSyncRoot,
              driveRoot: pcRoots.info().effective.drive,
              driveKind: pcRoots.info().driveKind.effective,
            },
          )
        : null;
      return writeSessionBrief(path.join(userData, "project-briefs"), projectId, [
        workProjectSection,
        await repoSyncSection,
      ]);
    },
    getAgent: (agentId) => agentMap.get(agentId) ?? null,
    extraLaunchArgs: async (agent, sessionId) =>
      controlCli.mcpScriptPath && settingsService.current().general.jkMcp
        ? jkMcpLaunchArgs(agent, sessionId, {
            executable: process.execPath,
            scriptPath: controlCli.mcpScriptPath,
            configDir: jkMcpConfigDir,
            environment: () => ({
              [CONTROL_PIPE_ENV]: controlPipeName,
              [CONTROL_TOKEN_ENV]: controlToken,
              ...(settingsService.current().browser.enabled ? {} : { MULTI_CLI_WORK_BROWSER: "0" }),
              ...(sessionEnvironment[CONTROL_ENDPOINT_ENV] ? { [CONTROL_ENDPOINT_ENV]: sessionEnvironment[CONTROL_ENDPOINT_ENV] } : {}),
            }),
            version: app.getVersion(),
          })
        : [],
    // agy takes MCP servers only from plugins; the app's plugin starts jk where this names its script.
    extraLaunchEnv: (agent): Record<string, string> =>
      agent.id === "agy" && controlCli.mcpScriptPath && settingsService.current().general.jkMcp
        ? {
            [AGY_JK_MCP_SCRIPT_ENV]: controlCli.mcpScriptPath,
            MULTI_CLI_WORK_VERSION: app.getVersion(),
            ...(settingsService.current().browser.enabled ? {} : { MULTI_CLI_WORK_BROWSER: "0" }),
          }
        : {},
    toolSessionCwd: () => os.homedir(),
    codexProfileName: codexIntegration.profileName,
    readTitle: (session, agent, transcriptPath) =>
      titleReader.read(
        {
          titleSource: agent.titleSource,
          cwd: session.cwd,
          providerConversationId: session.providerConversationId,
          ...(transcriptPath ? { transcriptPath } : {}),
        },
        {
          ...(claudeProjectsDirectory ? { claudeProjectsDirectory } : {}),
          ...(codexSessionsDirectory ? { codexSessionsDirectory } : {}),
        },
      ),
    readAgentEdits: async (session, agent, transcriptPath) => {
      const resolvedTranscript =
        transcriptPath ?? (agent.id === "agy" ? (await readAgyTranscriptLink(agyLinkDir, session.id)) ?? undefined : undefined);
      const edited = await agentEditReader.refreshPaths(
        {
          agentId: agent.id,
          titleSource: agent.titleSource,
          cwd: session.cwd,
          providerConversationId: session.providerConversationId,
          ...(resolvedTranscript ? { transcriptPath: resolvedTranscript } : {}),
        },
        {
          ...(claudeProjectsDirectory ? { claudeProjectsDirectory } : {}),
          ...(codexSessionsDirectory ? { codexSessionsDirectory } : {}),
        },
      );
      if (edited.length > 0) {
        // Who edited what: two sessions on one file are told about each other (bus/edit-overlap.ts).
        editOverlaps?.note(session.id, edited, session.cwd);
        schedulePeerDigests?.();
      }
      return edited.length > 0;
    },
    env: sessionEnvironment,
    idFactory: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
    autoResumeEnabled: () => settingsService.current().general.autoResumeSessions,
    // The plugin's hooks name the conversation exactly; the folder search covers agy without the plugin.
    findConversation: async (session, _agent, since, claimed) => {
      const linked = await readAgyConversationLink(agyLinkDir, session.id, since);
      if (linked) return linked === session.providerConversationId ? null : linked;
      return session.providerConversationId ? null : findAgyConversation({ cwd: session.cwd, since, claimed });
    },
    hasProviderConversation: async (session, agent, conversationId) =>
      agent.titleSource !== "claude-transcript" ||
      (await findClaudeTranscript(
        defaultTranscriptIo,
        // A wrong "missing" would turn a working resume into a refused `--session-id`, so the check
        // looks wherever this Claude actually keeps its transcripts.
        claudeProjectsDirectory ?? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects"),
        session.cwd,
        conversationId,
      )) !== null,
  });
  // Only the desktop's and the phone's writes are a person typing; the delivery queue keeps out of
  // their way.
  const humanInput = new HumanInputTracker();
  coordinator.onEvent((event) => {
    if (event.type !== "removed") return;
    humanInput.forget(event.sessionId);
    void removeJkMcpConfig(jkMcpConfigDir, event.sessionId).catch(() => undefined);
  });
  const delivery = new DeliveryQueue({
    sessions: () => coordinator.list(),
    write: (sessionId, data) => coordinator.write(sessionId, data),
    onEvent: (listener) => coordinator.onEvent(listener),
    draft: (sessionId) => humanInput.draft(sessionId),
    onDraftChange: (listener) => humanInput.onChange(listener),
    setChip: (sessionId, chip) => indicators.setChip(sessionId, chip),
    clearChips: (sessionId, key) => indicators.clearChips(sessionId, key),
    idFactory: () => crypto.randomUUID(),
  });
  // The session bus: what the app knows about its sessions, as topics. The peer digest tells each
  // agent what the others are doing, the task watcher sends a peer's answer back to whoever handed
  // it the work, and `jk_sub` lets an agent subscribe to a topic itself.
  const peerAwareness = () => settingsService.current().general.peerAwareness;
  // The turn records come from the handoff service, which is made further down; sessions restored
  // before it exists are simply described without their last prompt until its first refresh.
  let handoffRecords: Pick<HandoffService, "record"> | null = null;
  const sessionBus = new TopicBus();
  const turnPublisher = new TurnPublisher(sessionBus);
  const editTracker = new EditOverlapTracker({ bus: sessionBus });
  editOverlaps = editTracker;
  const peerScopes = new Map<string, string>();
  const peerDigests = new PeerDigestService({
    dir: peerDigestDir,
    enabled: peerAwareness,
    sessions: () => coordinator.list(),
    turns: (sessionId) => handoffRecords?.record(sessionId) ?? null,
    workProjectScopes: async () => {
      const { workProjects } = await readWorkProjectRegistry({
        ...(workProjectRegistryPath ? { registryPath: workProjectRegistryPath } : {}),
      });
      const scopes = new Map<string, PeerScope>();
      for (const workProject of Object.values(workProjects)) {
        for (const member of workProject.members) scopes.set(member.projectId, { key: workProject.id, name: workProject.name });
      }
      return scopes;
    },
    folderName: async (projectId) => (await getProject(projectId))?.displayName ?? null,
    isAgent: isCodingAgentId,
    waitingOn: (sessionId) => taskWatcher.waitingOn(sessionId),
    onScopes: (scopes) => {
      peerScopes.clear();
      for (const [sessionId, key] of scopes) peerScopes.set(sessionId, key);
    },
    editOverlaps: (sessionId, peerIds) => editTracker.overlaps(sessionId, peerIds),
    onOverlapCount: (sessionId, count) => {
      if (count > 0) indicators.setChip(sessionId, { key: OVERLAP_CHIP_KEY, text: `겹침 ${count}`, color: "amber" });
      else indicators.clearChips(sessionId, OVERLAP_CHIP_KEY);
    },
  });
  schedulePeerDigests = () => peerDigests.schedule();
  const taskWatcher = new TaskWatcher({
    bus: sessionBus,
    sessions: () => coordinator.list(),
    delivery,
    enabled: peerAwareness,
    isAgent: isCodingAgentId,
    setChip: (sessionId, chip) => indicators.setChip(sessionId, chip),
    clearChips: (sessionId, key) => indicators.clearChips(sessionId, key),
    onChange: () => peerDigests.schedule(),
  });
  const topicSubscriptions = new TopicSubscriptions({
    bus: sessionBus,
    sessions: () => coordinator.list(),
    delivery,
    isAgent: isCodingAgentId,
    sameScope: (subscriber, other) => {
      const scope = peerScopes.get(subscriber);
      return peerAwareness() && scope !== undefined && scope === peerScopes.get(other);
    },
    idFactory: () => crypto.randomUUID(),
  });
  coordinator.onEvent((event) => {
    if (event.type !== "status" && event.type !== "exit" && event.type !== "removed") return;
    try {
      const topic = statusTopic(event.sessionId);
      sessionBus.publish(topic, event.type === "status" ? event.status : event.type === "exit" ? "exited" : "removed");
      if (event.type === "removed") {
        sessionBus.forget(`session/${event.sessionId}/*`);
        turnPublisher.forget(event.sessionId);
        editTracker.forget(event.sessionId);
      }
    } catch (error) {
      console.error("Failed to publish a session status", error);
    }
    if (event.type !== "status") topicSubscriptions.dropSession(event.sessionId);
    peerDigests.schedule();
  });
  // 폰 원격 흐름 보기의 피드. 보드·인계·Drive·다른 PC의 바뀜이 여기로도 온다(아래 remoteHub 옆에서 만든다).
  let remoteFlow: RemoteFlowFeed | null = null;
  const board = new BoardService({
    store: new BoardStore(path.join(userData, "board")),
    delivery,
    sessions: () => coordinator.list(),
    idFactory: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
    publish: (message) => {
      sendToMainWindow(host.getMainWindow(), "board:changed", message);
      remoteFlow?.boardMessage(message);
    },
  });
  // The browser each session drives with its browser_* tools: a window of a real Chrome on a
  // profile of its own, off-screen until the user asks to see it.
  const agentBrowserShots = path.join(userData, "browser-shots");
  await fs.rm(agentBrowserShots, { recursive: true, force: true }).catch(() => undefined);
  // The built-in browser this replaced kept its profile here. Nothing reads it any more.
  void fs.rm(path.join(userData, "Partitions", "agent-browser"), { recursive: true, force: true }).catch(() => undefined);
  const locateAgentBrowser = () =>
    locateBrowser({ override: settingsService.current().browser.executablePath, env: process.env, platform: process.platform, exists: existsSync });
  const agentChrome: ChromeHost = new ChromeHost({
    locate: locateAgentBrowser,
    profileRoot: path.join(userData, "agent-chrome-profile"),
    spawn,
    onModeChanged: () => agentBrowser.modeChanged(),
    onDrivingLost: () => agentBrowser.drivingLost(),
  });
  // What sessions download: a folder per session under the app's data, never a synced drive.
  const agentBrowserDownloads = new SessionDownloads(path.join(userData, "browser-downloads"));
  // A downloads folder that cannot be made must not keep the app from starting.
  await agentBrowserDownloads.prepare().catch(() => undefined);
  const agentSessionReadsNotices = (sessionId: string) => {
    const session = coordinator.list().find((candidate) => candidate.id === sessionId);
    return session !== undefined && isCodingAgentId(session.kind);
  };
  const agentBrowser: AgentBrowser = new AgentBrowser({
    chrome: agentChrome,
    downloads: agentBrowserDownloads,
    browserKind: () => locateAgentBrowser()?.kind ?? null,
    cwdOf: (sessionId) => coordinator.list().find((session) => session.id === sessionId)?.cwd ?? null,
    enabled: () => settingsService.current().browser.enabled,
    allowedSites: () => settingsService.current().browser.allowedSites,
    allowSite: async (site) => {
      const sites = settingsService.current().browser.allowedSites;
      if (!sites.includes(site)) await runtimeUpdateSettings({ browser: { allowedSites: [...sites, site] } });
    },
    screenshotDir: agentBrowserShots,
    setChip: (sessionId, chip) => indicators.setChip(sessionId, chip),
    clearChip: (sessionId, key) => indicators.clearChips(sessionId, key),
    publish: (state) => sendToMainWindow(host.getMainWindow(), "agent-browser:changed", state),
    // Only an agent reads its prompt as words; in a shell the line would run as a command.
    canNotify: agentSessionReadsNotices,
    notify: (sessionId, text) => {
      if (agentSessionReadsNotices(sessionId)) void delivery.enqueue({ to: sessionId, text, raw: true }).catch(() => undefined);
    },
    idFactory: () => crypto.randomUUID(),
  });
  coordinator.onEvent((event) => {
    // An exited session can be resumed, but its page was the old process's: start clean either way.
    if (event.type === "exit") agentBrowser.close(event.sessionId);
    if (event.type === "removed") void agentBrowser.forget(event.sessionId);
  });
  const controlContext: ControlCommandContext = {
    browser: agentBrowser,
    sessions: () => coordinator.list(),
    delivery,
    board,
    readReplay: async (sessionId) => (await coordinator.attach(sessionId)).replay,
    create: (input) => coordinator.create(input, { updateSelection: false }),
    onEvent: (listener) => coordinator.onEvent(listener),
    projectName: async (projectId) => (await getProject(projectId))?.displayName ?? null,
    indicators: (sessionId) => indicators.get(sessionId),
    setChip: (sessionId, chip) => indicators.setChip(sessionId, chip),
    clearChips: (sessionId, key) => indicators.clearChips(sessionId, key),
    setProgress: (sessionId, progress) => indicators.setProgress(sessionId, progress),
    peers: {
      enabled: peerAwareness,
      cards: () => peerDigests.cards(),
      watch: (subscriber, record) => taskWatcher.watch(subscriber, record),
      watchDelivery: (subscriber, deliveryId) => {
        const record = delivery.get(deliveryId);
        if (record) taskWatcher.watch(subscriber, record);
      },
      noteDirectSend: (from, to) => taskWatcher.noteDirectSend(from, to),
      waitingOn: (sessionId) => taskWatcher.targetsOf(sessionId),
      scopeKeyOf: (sessionId) => peerDigests.scopeKeyOf(sessionId),
      overlaps: (sessionId) => peerDigests.overlapsOf(sessionId),
      bus: sessionBus,
      subscriptions: topicSubscriptions,
    },
  };
  const controlServer = await startControlServer({
    pipeName: controlPipeName,
    token: controlToken,
    handle: (request) => handleControlCommand(request, controlContext),
    log: (message, error) => console.error(message, error),
  });
  if (controlServer) sessionEnvironment[CONTROL_ENDPOINT_ENV] = controlServer.endpoint;
  await coordinator.initialize();

  // Set once the remote hub exists: a turn record or a permission request changed, so paired phones get a new list.
  let remoteTurnsChanged: (() => void) | null = null;
  const pendingRequests = new PendingRequests();
  const logHandoff = (message: string, error?: unknown) => console.error(`[handoff] ${message}`, error);
  const handoff = new HandoffService({
    turnDir: sessionTurnDir,
    storePath: path.join(userData, "handoff", "local.json"),
    listSessions: () => coordinator.list(),
    onCoordinatorEvent: (listener) => coordinator.onEvent(listener),
    onChange: (sessionId) => {
      sendToMainWindow(host.getMainWindow(), "handoff:local-changed");
      remoteFlow?.notify();
      remoteTurnsChanged?.();
      // A prompt arrived or a turn ended: onto the bus, and into the peers' digests.
      const record = sessionId === undefined ? null : handoff.record(sessionId);
      if (record && record.closedAt === null) turnPublisher.publish(record);
      peerDigests.schedule();
    },
  });
  handoffRecords = handoff;
  void handoff.start().catch((error) => console.error("[handoff] start failed", error));

  const reviewRegistryPath = process.env.MULTI_CLI_WORK_PR_REVIEWS_PATH;
  const reviewService = new PullRequestReviewService({
    ...(reviewRegistryPath ? { registryPath: reviewRegistryPath } : {}),
    ...(worktreeRegistryPath ? { worktreeRegistryPath } : {}),
    getProject,
    createSession: (input) => coordinator.create(input, { updateSelection: true }),
    attachSession: (sessionId) => coordinator.attachForRenderer(sessionId),
    writeSession: (sessionId, data) => coordinator.write(sessionId, data),
    removeSession: (sessionId) => coordinator.remove(sessionId),
    listSessions: () => coordinator.list(),
    removeWorktree: (worktreeId, force) => worktrees.remove(worktreeId, force),
    idFactory: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
  });
  const github = new GitHubService({
    getProject,
    reviews: reviewService,
    createAuthSession: async (projectId, host) => {
      const kind = process.platform === "win32" ? "powershell" : "bash";
      const session = await coordinator.create({ projectId, kind, cols: 120, rows: 36 });
      await coordinator.attachForRenderer(session.id);
      await coordinator.write(session.id, `gh auth login --hostname ${host}\r`);
      return session;
    },
  });

  const statusWatcher = await startProviderStatusWatcher(claudeIntegration.statusDir, (event) => {
    // Before the status itself, so the remote hub can put the request on the status it forwards.
    if (pendingRequests.note(event)) remoteTurnsChanged?.();
    coordinator.applyProviderStatus(event);
  });
  const activity = new ActivityJournal(path.join(userData, "activity-events"), path.join(userData, "activity"), event => coordinator.ownsActivity(event));
  let activityError: string | null = null;
  await activity.start().catch(error => { activityError = String(error); console.error("Failed to start activity journal", error); });

  const projectActions = createProjectActions({ getExecutables });
  const htmlPreviewController = new HtmlPreviewController({
    view: new HtmlPreviewView(),
    getWindow: () => host.getMainWindow(),
    resolvePath: resolveWorkspaceFilePath,
  });

  // One snapshot feeds every surface: window frame + taskbar (via applyAttention) and the
  // renderer's sidebar badges (via the broadcast).
  const publishAttention = (snapshot: AttentionSnapshot) => {
    applyAttention(snapshot);
    sendToMainWindow(host.getMainWindow(), "attention:event", snapshot.unread);
  };
  const NOTIFICATION_BODY: Record<NotifiableStatus, string> = {
    "awaiting-input": "입력을 기다리는 중입니다",
    "awaiting-approval": "승인이 필요합니다",
    exited: "세션이 종료되었습니다",
    error: "세션이 오류로 중단되었습니다",
  };
  // 이 PC의 세션과, 등록해 둔 다른 PC의 세션이 같은 모양의 알림을 쓴다.
  const showStatusNotification = (title: string, status: NotifiableStatus, onClick: () => void) => {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body: NOTIFICATION_BODY[status], silent: false });
    notification.on("click", onClick);
    notification.show();
  };
  const attention = createSessionAttentionController({
    readSelection: async () => {
      const { state } = await coordinator.state();
      return {
        selectedSessionId: state.selectedSessionId,
        visibleSessionIds: state.visibleSessionIds ?? [],
      };
    },
    windowState: () => mainWindowState(host.getMainWindow()),
    publish: publishAttention,
    notify(sessionId, status, onClick) {
      const session = coordinator.list().find((candidate) => candidate.id === sessionId);
      const title = session
        ? `${agentMap.get(session.kind)?.label ?? session.kind} · ${path.basename(session.cwd)}`
        : "멀티 터미널 작업기";
      showStatusNotification(title, status, onClick);
    },
    navigate(sessionId) {
      showMainWindow();
      sendToMainWindow(host.getMainWindow(), "navigation:session-requested", { sessionId });
    },
    logError: (message, error) => console.error(message, error),
    notificationSettings: () => settingsService.current().notifications,
    isSessionMuted: (sessionId) => {
      const projectId = coordinator.list().find((candidate) => candidate.id === sessionId)?.projectId;
      return projectId ? settingsService.current().notifications.mutedProjectIds.includes(projectId) : false;
    },
  });

  // 모바일 컴패니언: 폰은 데스크톱 렌더러와 같은 코디네이터를 쓰는 두 번째 클라이언트다.
  // 설치본에 동봉된 셸 APK(resources/mobile). dev에서는 `npm run mobile:prepare`가 채우는 build/mobile.
  const shellDir =
    process.env.MULTI_CLI_WORK_SHELL_DIR ??
    (app.isPackaged ? path.join(process.resourcesPath, "mobile") : path.join(app.getAppPath(), "build", "mobile"));
  const shellArtifact = await readShellArtifact(shellDir);
  const sizes = new TerminalSizeArbiter((sessionId, cols, rows) => coordinator.resize(sessionId, cols, rows));
  // 패인 머리줄의 진행률·상태 칩. 터미널 출력(OSC 9;4)과 jk에서 오고, 세션과 함께 사라진다.

  let harnessProgress: SessionProgress | null = null;
  let appliedTaskbarProgress = "";
  const applyTaskbarProgress = () => {
    const window = host.getMainWindow();
    if (!window || window.isDestroyed()) return;
    const progress: TaskbarProgress = settingsService.current().general.taskbarProgress
      ? aggregateTaskbarProgress([
          ...indicators.snapshot().flatMap(({ indicators: shown }) => (shown.progress ? [shown.progress] : [])),
          ...(harnessProgress ? [harnessProgress] : []),
        ])
      : { value: -1, mode: "none" };
    const key = `${progress.mode}:${progress.value}`;
    if (key === appliedTaskbarProgress) return;
    appliedTaskbarProgress = key;
    window.setProgressBar(progress.value, { mode: progress.mode });
  };
  indicators.onChange((update) => {
    sendToMainWindow(host.getMainWindow(), "terminals:indicators", update);
    applyTaskbarProgress();
  });
  remoteControl.onChange((snapshot) => sendToMainWindow(host.getMainWindow(), "remote-control:changed", snapshot));
  const remoteDevices = new RemoteDeviceStore(path.join(userData, "remote-devices.json"));
  // 하네스가 PC 사이에 나누는 파일이 사는 Drive 폴더. PC 간 인계는 뺐고(2026-12-30), 그 기능이 발행해 둔
  // 해시 캐시는 쓸 곳이 없으니 지운다. Drive에 올라간 `pcs\` 폴더는 사용자의 것이라 건드리지 않는다.
  void fs.rm(path.join(userData, "handoff", "published.json"), { force: true }).catch(() => undefined);
  const driveBase = new DriveBase({
    env: process.env,
    isPackaged: app.isPackaged,
    driveRoot: () => pcRoots.info().effective.drive,
    redetect: () => void pcRoots.redetect(),
    log: (message, error) => console.error(`[drive-base] ${message}`, error),
  });
  void driveBase.refresh();
  const trackInstall = installProgress();
  const harnessResources = app.isPackaged ? path.join(process.resourcesPath, "harness") : harnessResourcesDir();
  const emitHarness = (event: HarnessEvent) => {
    sendToMainWindow(host.getMainWindow(), "harness:event", event);
    const next = event.type === "state" ? undefined : trackInstall(event);
    if (next === undefined) return;
    harnessProgress = next === "clear" ? null : next;
    applyTaskbarProgress();
  };
  const harness = new HarnessService({
    resourcesDir: harnessResources,
    stateFile: path.join(userData, "harness.json"),
    cacheDir: path.join(APP_STATE_DIR, "pc-cache"),
    base: () => driveBase.current(),
    hostId: () => remoteDevices.hostId(),
    pcName: () => settingsService.current().handoff.pcName ?? os.hostname(),
    appVersion: app.getVersion(),
    context: pcInstallContext,
    emit: emitHarness,
    log: (message, error) => console.error(`harness: ${message}`, error),
  });
  harness.start();
  const qmd = new QmdService({
    resourcesDir: path.join(harnessResources, "services", "qmd"),
    // 재정의는 시험이 이 PC의 실제 설치를 건드리지 않게 하려는 것이다.
    dir: process.env.MULTI_CLI_WORK_QMD_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "qmd-kb"),
    pcClass: () => settingsService.current().pcClass,
    base: () => driveBase.current(),
    roots: () => pcRoots.logicalRoots(),
    context: () => pcInstallContext(harnessResources),
    session: harness.session,
    emit: emitHarness,
  });
  const chooseDirectoryDialog = async (defaultPath?: string) => {
    const window = host.getMainWindow();
    const options: Electron.OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"],
      ...(defaultPath ? { defaultPath } : {}),
    };
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  };
  const remoteDeviceName = async (deviceId: string) =>
    (await remoteDevices.list()).find((device) => device.deviceId === deviceId)?.name ?? null;
  // 호스트 PC의 패인 머리줄이 "원격에서 크기 사용 중"을 보이게 한다.
  watchSizeOwners({
    sizes,
    deviceName: remoteDeviceName,
    send: (owner) => sendToMainWindow(host.getMainWindow(), "terminals:size-owner", owner),
  });
  // 원격 화면이 메인 창과 맞추는 테마·세션 이름. 메인 창 렌더러가 바뀔 때마다 보낸다.
  let remoteMirror: RemoteMirror | null = null;
  const remoteMirrorListeners = new Set<() => void>();
  const notifyMirror = () => {
    for (const listener of remoteMirrorListeners) listener();
  };
  // 창이 닫히면 원격도 곧바로 알아야 한다 — 다음 publish가 오지 않으니 오래된 값이 남는다.
  let mirrorWindow: BrowserWindow | null = null;
  const liveMainWindow = () => {
    const window = host.getMainWindow();
    return window && !window.isDestroyed() ? window : null;
  };
  let mobileExposedSessions = new Set<string>();
  const repoSyncStateDir = path.join(harnessManagerRoot(), "repo-sync");
  // 사용자가 누르고 기다리는 Git 그래프·pull 버튼용. 세션 시작 최신화가 끝날 때까지 기다린다.
  const withRepoLock = createRepoLock(repoSyncStateDir, process.platform, 30_000);
  remoteFlow = new RemoteFlowFeed({
    source: {
      sessions: () => coordinator.list(),
      projects: async () => Object.values((await readProjectRegistry({ registryPath })).registry.projects),
      workProjects: async () =>
        Object.values(
          (
            await readWorkProjectRegistry({
              ...(workProjectRegistryPath ? { registryPath: workProjectRegistryPath } : {}),
            })
          ).workProjects,
        ),
      agents: async () => (await listAgents()).agents,
      records: () => handoff.local().sessions,
      board: (projectId) => board.list(projectId, { limit: FLOW_BOARD_LIMIT }),
      appVersion: app.getVersion(),
    },
    log: (message, error) => console.error(`[remote-flow] ${message}`, error),
  });
  coordinator.onEvent((event) => {
    if (event.type !== "data") remoteFlow?.notify();
    if (event.type === "removed") pendingRequests.forget(event.sessionId);
  });
  const conversations = new RemoteConversationFeed(
    (sessionId) => {
      const readers = { claude: new ConversationReader("claude"), codex: new ConversationReader("codex") };
      return async () => {
        const session = coordinator.list().find((candidate) => candidate.id === sessionId);
        const titleSource = session && agentMap.get(session.kind)?.titleSource;
        if (!session || (titleSource !== "claude-transcript" && titleSource !== "codex-transcript")) return null;
        const reported = coordinator.transcriptPath(sessionId);
        if (titleSource === "codex-transcript") return reported ? readers.codex.read(reported) : null;
        // 앱을 다시 켠 뒤에는 훅이 아직 경로를 알리지 않았을 수 있다. Claude는 대화 id로 찾을 수 있다.
        const transcript =
          reported ??
          (session.providerConversationId
            ? await findClaudeTranscript(
                defaultTranscriptIo,
                claudeProjectsDirectory ?? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects"),
                session.cwd,
                session.providerConversationId,
              )
            : null);
        return transcript ? readers.claude.read(transcript) : null;
      };
    },
    (message, error) => console.error(`[remote] ${message}`, error),
  );
  const remoteHub = new RemoteSessionHub({
    flow: remoteFlow,
    conversations,
    answers: {},
    attention: new MobileAttentionStore(path.join(userData, "mobile-attention.json")),
    gateway: {
      list: () => coordinator.list(),
      attach: (sessionId) => coordinator.attachForRenderer(sessionId),
      write: (sessionId, data) => {
        humanInput.note(sessionId, data);
        // 터미널에서 누른 1·Esc는 훅 없이 승인 창에 답한다. 사람이 입력하면 카드가 본 요청은 더 맞지 않는다.
        if (pendingRequests.inputSent(sessionId, data)) remoteTurnsChanged?.();
        return coordinator.write(sessionId, data);
      },
      onEvent: (listener) => coordinator.onEvent(listener),
      projectName: async (projectId) => (await getProject(projectId))?.displayName ?? null,
      worktreeBranch: async (worktreeId) => (await worktrees.get(worktreeId))?.branch ?? null,
      projectRootPath: async (projectId) => (await getProject(projectId))?.rootPath ?? null,
      scrollback: () => settingsService.current().terminal.scrollback,
      turn: (sessionId) => toRemoteTurn(handoff.record(sessionId)),
      pending: (sessionId, kind) => pendingRequests.get(sessionId, kind),
      settle: (sessionId, status) => {
        pendingRequests.settled(sessionId, status);
        coordinator.applyProviderStatus(sessionId, status);
      },
      promptOpen: (sessionId) => pendingRequests.promptOpen(sessionId),
      inputCount: (sessionId) => pendingRequests.inputCount(sessionId),
      markSeen: (sessionId) => attention.markSeen(sessionId),
      isSessionViewed: async (sessionId) => {
        const window = mainWindowState(host.getMainWindow());
        return window.visible && window.focused &&
          desktopPresence(window, powerMonitor.getSystemIdleState(PRESENCE_IDLE_THRESHOLD_SECONDS)) === "focused" &&
          mobileExposedSessions.has(sessionId);
      },
      catalog: async () =>
        buildRemoteCatalog(
          Object.values((await readProjectRegistry({ registryPath })).registry.projects),
          (await listAgents()).agents,
        ),
      // 원격에서 띄우거나 되살린 세션은 이 PC 화면의 선택을 가져가지 않는다 — 제어 CLI의 spawn과 같다.
      create: (input) => coordinator.create(input, { updateSelection: false }),
      resume: (input) => coordinator.resume(input, { updateSelection: false }),
      stop: (sessionId) => coordinator.stop(sessionId),
      remove: async (sessionId) => {
        assertNotReviewSession(await github.activeReviews(), sessionId);
        await coordinator.remove(sessionId);
      },
      presence: () =>
        desktopPresence(
          mainWindowState(host.getMainWindow()),
          powerMonitor.getSystemIdleState(PRESENCE_IDLE_THRESHOLD_SECONDS),
        ),
      hiddenSessionIds: () => coordinator.hiddenSessionIds(),
      onShelvesChanged: (listener) => coordinator.onShelvesChanged(listener),
      // 선반은 메인 창 렌더러가 갖는다. 옮긴 결과는 setSlotViews를 거쳐 onShelvesChanged로 돌아온다.
      moveToShelf: async (sessionId, shelf) => {
        const window = host.getMainWindow();
        if (!window || window.isDestroyed()) throw new Error("호스트 창이 열려 있지 않습니다");
        sendToMainWindow(window, "shelves:move-requested", { sessionId, shelf });
      },
      // 창이 사라졌으면 들고 있던 스냅숏은 아무것도 비추지 않는다 — 원격은 자기 테마·기본 이름으로 돌아간다.
      mirror: () => (liveMainWindow() ? remoteMirror : null),
      onMirrorChanged: (listener) => {
        remoteMirrorListeners.add(listener);
        return () => remoteMirrorListeners.delete(listener);
      },
      rename: async (sessionId, name) => {
        await coordinator.rename(sessionId, name);
      },
    },
    devices: remoteDevices,
    sizes,
    hostId: () => remoteDevices.hostId(),
    hostName: os.hostname(),
    shellLatest: () => shellArtifact?.release ?? null,
  });
  remoteTurnsChanged = () => remoteHub.turnsChanged();
  const remoteAccess = new RemoteAccess({
    hub: remoteHub,
    devices: remoteDevices,
    pairing: new PairingCodes(),
    rendererDir: path.join(__dirname, "../renderer"),
    hostName: os.hostname(),
    bindOverride: process.env.MULTI_CLI_WORK_REMOTE_BIND ?? null,
    addresses: () => tailscaleAddresses(os.networkInterfaces()),
    shell: shellArtifact,
  });
  void remoteAccess.apply(settingsService.current().remote);

  // 이 PC가 클라이언트로서 다른 PC에 붙는 쪽. 위의 호스트 역할(remoteAccess)과는 독립이다.
  const remoteHostRegistry = new RemoteHostRegistry(path.join(userData, "remote-hosts.json"), safeStorage);
  const remoteWindows = new RemoteWindows({
    createWindow: (options) =>
      new BrowserWindow({ ...options, icon: nativeImage.createFromDataURL(trayIconDataUrl(32)) }),
    ipc: { on: (channel, listener) => ipcMain.on(channel, (event, ...args) => listener(event, ...args)) },
    preloadPath: path.join(__dirname, "../preload/remote-shell.js"),
    pairing: (hostId) => remoteHostRegistry.pairing(hostId),
    onUnpaired: (hostId) => remoteHosts.unpaired(hostId),
    showMainWindow,
    writeClipboard: (text) => clipboard.writeText(text),
    bounds: createWindowBoundsStore(path.join(userData, "remote-windows.json")),
    workAreas: () => screen.getAllDisplays().map((display) => display.workArea),
  });
  const gitGraphWindows = new GitGraphWindows({
    createWindow: (options) =>
      new BrowserWindow({ ...options, icon: nativeImage.createFromDataURL(trayIconDataUrl(32)) }),
    preloadPath: path.join(__dirname, "../preload/git-graph.js"),
    page: resolveRendererTarget({
      isPackaged: app.isPackaged,
      rendererUrl: process.env.ELECTRON_RENDERER_URL && new URL("git-graph.html", process.env.ELECTRON_RENDERER_URL).href,
      rendererFilePath: path.join(__dirname, "../renderer/git-graph.html"),
    }),
    appearance: () => {
      const { appearance, general } = settingsService.current();
      return { theme: appearance.theme, effects: appearance.effects, reduceMotion: general.reduceMotion };
    },
    bounds: createWindowBoundsStore(path.join(userData, "git-graph-windows.json")),
    workAreas: () => screen.getAllDisplays().map((display) => display.workArea),
  });
  registerGitGraphIpc(ipcMain, {
    windows: gitGraphWindows,
    withLock: withRepoLock,
    workingSessions: (rootPath) => {
      const root = normalizeForCompare(rootPath, process.platform);
      return coordinator
        .list()
        .filter((session) => session.status === "working")
        .filter((session) => withinRoot(root, normalizeForCompare(session.cwd, process.platform), process.platform))
        .map(sessionLabel);
    },
    copyText: (text) => clipboard.writeText(text),
    openExternal: (url) => shell.openExternal(url),
  });
  // 원격 창을 닫아 둔 동안에도 그 PC의 세션이 사람을 기다리면 알 수 있게, 페어링된 호스트마다
  // 출력 없이 상태만 받는 연결을 하나씩 유지한다.
  const hostStatusLinks = new HostStatusLinks({
    createLink: (pairing, hooks) =>
      new HostStatusLink({
        host: pairing,
        createSocket: createStatusSocket,
        shouldNotify: (status) => {
          const notifications = settingsService.current().notifications;
          return (
            remoteHosts.notifyEnabled(pairing.hostId) &&
            notifications.desktop &&
            notifications.statuses[status] &&
            !notificationsMuted(notifications, new Date()) &&
            // 그 PC의 창을 보고 있는 중이면 눈앞의 화면이다.
            !remoteWindows.isFocused(pairing.hostId)
          );
        },
        notify: (notice) =>
          showStatusNotification(`${notice.hostName} · ${notice.label}`, notice.status, () => {
            void remoteWindows
              .open(notice.hostId, notice.sessionId)
              .catch((error) => console.error("Failed to open the remote window from a notification", error));
          }),
        ...hooks,
      }),
    onChange: () => {
      void remoteHosts.linkChanged().catch((error) => console.error("Failed to announce remote hosts", error));
    },
    onRejected: (hostId) => {
      void remoteHosts.unpaired(hostId).catch((error) => console.error("Failed to unpair a remote host", error));
    },
  });
  const remoteHosts = createRemoteHostsService({
    registry: remoteHostRegistry,
    windows: remoteWindows,
    links: hostStatusLinks,
    pair: (target, deviceName) => pairWithHost(target, deviceName),
    deviceName: os.hostname(),
    // 서버를 loopback에 띄우는 e2e·개발 실행에서만 loopback 호스트를 받는다.
    allowLoopback: Boolean(process.env.MULTI_CLI_WORK_REMOTE_BIND),
    announce: (hosts) => {
      sendToMainWindow(host.getMainWindow(), "remote-hosts:changed", hosts);
      remoteFlow?.notify();
    },
  });
  void remoteHosts.start().catch((error) => console.error("Failed to link the paired remote hosts", error));

  // 트레이에 숨어 있어도 창을 불러오는 전역 단축키. 저장 전에 먼저 잡아 본다 — 다른 프로그램이 쥔
  // 키를 저장해 두면 눌러도 아무 일이 없는 설정이 남는다.
  const summonShortcut = createSummonShortcut(globalShortcut, showMainWindow);
  const savedSummon = settingsService.current().general.summonShortcut;
  if (savedSummon && !summonShortcut.apply(savedSummon)) {
    console.error(`Summon shortcut ${savedSummon} could not be registered; another program may hold it.`);
  }

  runtimeUpdateSettings = (patch) => updateSettings(patch);
  const updateSettings = async (patch: AppSettingsPatch): Promise<AppSettings> => {
    const wanted = patch.general?.summonShortcut;
    const previous = summonShortcut.current();
    if (wanted !== undefined && !summonShortcut.apply(wanted)) {
      throw new Error(`${wanted}는 다른 프로그램이 이미 쓰고 있어 등록할 수 없습니다`);
    }
    let next: AppSettings;
    try {
      next = await settingsService.update(patch);
    } catch (error) {
      if (wanted !== undefined) summonShortcut.apply(previous);
      throw error;
    }
    if (patch.remote) await remoteAccess.apply(next.remote);
    if (patch.general?.taskbarProgress !== undefined) applyTaskbarProgress();
    if (patch.usage?.enabled === true) void usageService.refresh("scheduled");
    if (patch.appearance) void claudeTheme.sync();
    if (patch.appearance || patch.general?.reduceMotion !== undefined) gitGraphWindows.appearanceChanged();
    if (patch.handoff?.turnRecord !== undefined) {
      // Only sessions opened from now on see the change; open sessions keep their environment.
      if (next.handoff.turnRecord) sessionEnvironment.MULTI_CLI_WORK_TURN_DIR = sessionTurnDir;
      else delete sessionEnvironment.MULTI_CLI_WORK_TURN_DIR;
    }
    if (patch.general?.peerAwareness !== undefined) void peerDigests.refresh();
    if (patch.pcRoots) void driveBase.refresh();
    // Which browser sessions get depends on the path in settings; the settings page shows it.
    if (patch.browser) agentBrowser.modeChanged();
    sendToMainWindow(host.getMainWindow(), "settings:changed", next);
    return next;
  };

  // 프로필 불러오기는 업무 프로젝트·폴더·태그 파일을 렌더러 모르게 바꾼다 — 바꾼 뒤엔 반드시 알린다.
  const announceProfileImport = () => {
    sendToMainWindow(host.getMainWindow(), "profile:imported");
  };

  const terminalPaths = createTerminalPathService({
    context: async (sessionId) => {
      const view = coordinator.list().find((session) => session.id === sessionId);
      if (!view) return null;
      if (!view.projectId) return { cwd: view.cwd };
      const target: FileExplorerTarget = view.worktreeId
        ? { kind: "worktree", id: view.worktreeId }
        : { kind: "project", id: view.projectId };
      const rootPath = view.worktreeId
        ? (await worktrees.get(view.worktreeId))?.path
        : (await getProject(view.projectId))?.rootPath;
      return { cwd: view.cwd, ...(rootPath ? { workspace: { rootPath, target } } : {}) };
    },
    openPath: (target) => shell.openPath(target),
    reveal: (target) => shell.showItemInFolder(target),
  });
  registerMainIpc(ipcMain, {
    usageHistory,
    activity: { list: sessionId => { if (activityError) throw new Error(activityError); return activity.list(sessionId); } },
    workbench,
    deliveries: delivery,
    bus: {
      snapshot: () =>
        buildBusSnapshot({
          enabled: peerAwareness,
          cards: () => peerDigests.cards(),
          waitingOn: (sessionId) => taskWatcher.targetsOf(sessionId),
          subscriptions: (sessionId) => topicSubscriptions.list(sessionId),
          overlaps: (sessionId) => peerDigests.overlapsOf(sessionId),
          notes: () => [...sessionBus.last("note/*"), ...sessionBus.last("note/*/*")],
        }),
      cancelWait: (subscriber, target) => taskWatcher.cancel(subscriber, target),
      unsubscribe: (sessionId, id) => topicSubscriptions.unsubscribe(sessionId, id),
    },
    projectService,
    workProjectService,
    readWorkProjectRegistry: () =>
      readWorkProjectRegistry({
        ...(workProjectRegistryPath ? { registryPath: workProjectRegistryPath } : {}),
      }),
    repoSync,
    projectTags: {
      list: () => readProjectTags(projectTagsOptions),
      set: (workProjectId, tags) => setProjectTags(workProjectId, tags, projectTagsOptions),
    },
    coordinator,
    remote: {
      status: () => remoteAccess.status(),
      issuePairingCode: () => remoteAccess.issuePairingCode(),
      listDevices: () => remoteAccess.listDevices(),
      revokeDevice: (deviceId) => remoteAccess.revokeDevice(deviceId),
      publishMirror: (mirror) => {
        remoteMirror = mirror;
        const window = liveMainWindow();
        if (window && window !== mirrorWindow) {
          mirrorWindow = window;
          window.once("closed", () => {
            if (mirrorWindow !== window) return;
            mirrorWindow = null;
            remoteMirror = null;
            notifyMirror();
          });
        }
        notifyMirror();
      },
    },
    remoteHosts: {
      list: () => remoteHosts.list(),
      add: (input) => remoteHosts.add(input),
      remove: (hostId) => remoteHosts.remove(hostId),
      open: (hostId) => remoteHosts.open(hostId),
      setNotify: (hostId, notify) => remoteHosts.setNotify(hostId, notify),
    },
    indicators: { snapshot: () => indicators.snapshot() },
    humanInput: {
      note: (sessionId, data) => {
        humanInput.note(sessionId, data);
        if (pendingRequests.inputSent(sessionId, data)) remoteTurnsChanged?.();
      },
    },
    board: {
      list: (projectId) => board.list(projectId),
      post: (input) => board.post({ ...input, from: null }),
      recordDirect: (record) => board.recordDirect(record, undefined, { kind: "user" }),
    },
    usage: { state: () => usageService.snapshot(), refresh: (force) => usageService.refresh(force ? "forced" : "opened") },
    systemMonitor: {
      state: () => systemMonitor.gateway.state(),
      openProcesses: () => systemMonitor.gateway.openProcesses(),
      closeProcesses: () => systemMonitor.gateway.closeProcesses(),
      kill: (request) => systemMonitor.gateway.kill(request),
    },
    remoteControl: { snapshot: () => remoteControl.snapshot() },
    harness,
    qmd,
    handoff: {
      local: () => handoff.local(),
    },
    sizes: {
      desktopResize: (sessionId, cols, rows) => sizes.desktopResize(sessionId, cols, rows),
      desktopRepaint: (sessionId) => sizes.desktopRepaint(sessionId),
      desktopInput: (sessionId) => sizes.desktopInput(sessionId),
      deviceOwners: () =>
        Promise.all(
          sizes.deviceOwned().map(async ({ sessionId, deviceId }) => ({
            sessionId,
            deviceName: (await remoteDeviceName(deviceId)) ?? UNKNOWN_DEVICE_NAME,
          })),
        ),
    },
    settings: {
      get: () => settingsService.current(),
      update: (patch) => updateSettings(patch),
    },
    pcRoots: {
      info: () => pcRoots.info(),
      redetect: () => {
        const info = pcRoots.redetect();
        void driveBase.refresh();
        return info;
      },
    },
    profile: createProfileGateway({
      deps: {
        roots: () => pcRoots.logicalRoots(),
        machineName: () => os.hostname(),
        now: () => new Date(),
        platform: process.platform,
        settings: { get: () => settingsService.current(), update: (patch) => updateSettings(patch) },
        readProjects: async () => (await readProjectRegistry({ registryPath })).registry,
        projects: projectService,
        readWorkProjects: () =>
          readWorkProjectRegistry({ ...(workProjectRegistryPath ? { registryPath: workProjectRegistryPath } : {}) }),
        workProjects: workProjectService,
        readTags: () => readProjectTags(projectTagsOptions),
        setTags: (workProjectId, tags) => setProjectTags(workProjectId, tags, projectTagsOptions),
        backup: {
          files: [
            path.join(userData, "settings.json"),
            registryPath ?? PROJECT_REGISTRY_PATH,
            workProjectRegistryPath ?? WORK_PROJECT_REGISTRY_PATH,
            projectTagsPath ?? PROJECT_TAGS_PATH,
          ],
          dir: path.join(userData, "profile-backups"),
        },
      },
      driveRoot: () => pcRoots.info().effective.drive,
      fallbackDir: () => app.getPath("documents"),
      async chooseSavePath(defaultPath) {
        const window = host.getMainWindow();
        const options: Electron.SaveDialogOptions = { defaultPath, filters: [{ name: "JSON", extensions: ["json"] }] };
        const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
        return result.canceled || !result.filePath ? null : result.filePath;
      },
      async chooseOpenPath(defaultPath) {
        const window = host.getMainWindow();
        const options: Electron.OpenDialogOptions = {
          defaultPath,
          properties: ["openFile"],
          filters: [{ name: "JSON", extensions: ["json"] }],
        };
        const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
        return result.canceled ? null : result.filePaths[0] ?? null;
      },
      onImported: announceProfileImport,
    }),
    worktrees: {
      list: () => worktrees.list(),
      sync: (projects) => worktrees.sync(projects),
      get: (worktreeId) => worktrees.get(worktreeId),
      ownerForPath: (rootPath, projects) => worktrees.ownerForPath(rootPath, projects),
    },
    updater: {
      status: updaterStatus,
      check: checkForUpdates,
      install: installUpdate,
      openReleases: openReleasesPage,
      openRepository: openRepositoryPage,
    },
    projectActions,
    workspaceFiles: {
      listDirectory: listWorkspaceDirectory,
      searchFiles: searchWorkspaceFiles,
      readFile: readWorkspaceFile,
      writeFile: writeWorkspaceFile,
      openEntry: (rootPath, relativePath, options) =>
        openWorkspaceEntry(rootPath, relativePath, options, async (target) => {
          if (process.platform === "win32") return shell.openPath(target);
          await new Promise<void>((resolve, reject) => {
            const child = spawn(target, [], {
              cwd: path.dirname(target),
              detached: true,
              stdio: "ignore",
              shell: false,
            });
            child.once("error", reject);
            child.once("spawn", () => {
              child.unref();
              resolve();
            });
          });
        }),
      absolutePath: resolveWorkspaceEntryPath,
      reveal: async (rootPath, relativePath) => {
        // showItemInFolder selects the entry rather than opening it, which is what the menu says.
        shell.showItemInFolder(await resolveWorkspaceEntryPath(rootPath, relativePath));
      },
      openInEditor: async (rootPath, relativePath, position) =>
        projectActions.openInEditor(await resolveWorkspaceEntryPath(rootPath, relativePath), position),
      resolveTerminalPath: async (sessionId, raw) => {
        const view = coordinator.list().find((session) => session.id === sessionId);
        if (!view?.projectId) return null;
        const target: FileExplorerTarget = view.worktreeId
          ? { kind: "worktree", id: view.worktreeId }
          : { kind: "project", id: view.projectId };
        const rootPath = view.worktreeId
          ? (await worktrees.get(view.worktreeId))?.path
          : (await getProject(view.projectId))?.rootPath;
        if (!rootPath) return null;
        const relativePath = await resolveTerminalPath(rootPath, view.cwd, raw);
        return relativePath ? { target, relativePath } : null;
      },
      resolvePrintedPath: (sessionId, raw) => terminalPaths.resolve(sessionId, raw),
      openPrintedPath: (sessionId, raw) => terminalPaths.open(sessionId, raw),
      create: createWorkspaceEntry,
      rename: (rootPath, relativePath, name) => renameWorkspaceEntry(rootPath, relativePath, name),
      duplicate: duplicateWorkspaceEntry,
      trash: (rootPath, relativePath) =>
        trashWorkspaceEntry(rootPath, relativePath, (target) => shell.trashItem(target)),
      changedPaths: async (rootPath) =>
        changedPathsForRoot(rootPath, agentEditReader.entries(), changeBaselineFor(rootPath)),
      clearChanges: async (rootPath) => {
        const normalizedRoot = normalizeForCompare(path.resolve(rootPath), process.platform);
        agentEditReader.clear((absolutePath) =>
          withinRoot(normalizedRoot, normalizeForCompare(absolutePath, process.platform), process.platform),
        );
        changeBaselines.set(normalizedRoot, Date.now());
      },
    },
    git: {
      panelData: readGitPanelData,
      checkout: checkoutGitBranch,
      createBranch: createGitBranch,
      commit: commitGitFiles,
      push: pushCurrentBranch,
      fetch: fetchGitRemote,
      pull: pullGitFastForward,
      basePullTarget: readBasePullTarget,
      pullBase: (rootPath) => pullBaseBranch(rootPath, { withLock: withRepoLock }),
      fileOriginal: readGitFileOriginal,
    },
    github,
    gitGraph: {
      available: hasGitGraph,
      open: (rootPath) => gitGraphWindows.open(rootPath),
    },
    htmlPreview: {
      open: (viewId, rootPath, relativePath, bounds) => htmlPreviewController.open(viewId, rootPath, relativePath, bounds),
      setBounds: (viewId, bounds) => htmlPreviewController.setBounds(viewId, bounds),
      reload: (viewId) => htmlPreviewController.reload(viewId),
      close: (viewId) => htmlPreviewController.close(viewId),
    },
    agentBrowser: {
      state: () => agentBrowser.state(),
      toggleWindow: (sessionId) => agentBrowser.toggleWindow(sessionId),
      openLogin: () => agentBrowser.openLogin(),
      close: (sessionId) => void agentBrowser.close(sessionId),
      answerApproval: (id, answer) => agentBrowser.answerApproval(id, answer),
      clearData: () => agentBrowser.clearData(),
    },
    shell: {
      openExternal: (url) => shell.openExternal(url),
    },
    clipboard,
    windowControls: {
      minimize: () => host.getMainWindow()?.minimize(),
      toggleMaximize: () => {
        const window = host.getMainWindow();
        if (!window) return;
        if (window.isMaximized()) window.unmaximize();
        else window.maximize();
      },
      // ✕ keeps the app's existing meaning: the window's own close handler hides it to the tray.
      close: () => host.getMainWindow()?.close(),
      state: () => {
        const window = host.getMainWindow();
        return {
          maximized: window?.isMaximized() ?? false,
          fullScreen: window?.isFullScreen() ?? false,
          hidden: window ? !window.isVisible() || window.isMinimized() : false,
        };
      },
      toggleFullScreen: () => {
        const window = host.getMainWindow();
        if (!window) return;
        window.setFullScreen(!window.isFullScreen());
      },
      toggleDevTools: () => host.getMainWindow()?.webContents.toggleDevTools(),
      reload: () => host.getMainWindow()?.webContents.reload(),
      // The renderer is sandboxed and cannot set its own zoom, so the menu routes it here.
      zoom: (action) => {
        const contents = host.getMainWindow()?.webContents;
        if (!contents) return;
        const next = action === "reset" ? 0 : contents.getZoomLevel() + (action === "in" ? ZOOM_STEP : -ZOOM_STEP);
        contents.setZoomLevel(Math.min(ZOOM_LIMIT, Math.max(-ZOOM_LIMIT, next)));
      },
      quit: () => host.requestQuit(),
    },
    appVersion: () => app.getVersion(),
    readRegistry: () => readProjectRegistry({ registryPath }),
    async restoreRegistryBackup() {
      await restoreProjectRegistryFromBackup({ registryPath });
    },
    chooseDirectory: chooseDirectoryDialog,
    async saveTextFile(defaultName: string, text: string) {
      const window = host.getMainWindow();
      const options: Electron.SaveDialogOptions = {
        defaultPath: path.join(app.getPath("downloads"), defaultName),
        filters: [{ name: "텍스트", extensions: ["txt"] }],
      };
      const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return null;
      await fs.writeFile(result.filePath, text, "utf8");
      return result.filePath;
    },
    async getAvailability() {
      return availability(await getExecutables());
    },
    listAgents,
    editAgents: () => openAgentRegistryForEditing(agentRegistryPath),
    attentionState: () => attention.snapshot().unread,
    onSessionSelected(sessionId) {
      attention.markSeen(sessionId);
      void remoteHub.desktopViewed(sessionId).catch(error => console.error("Mobile seen update failed", error));
    },
    onSessionOpened(sessionId) {
      // 세션을 여는 것도 손대는 것이다 — 포커스된 메인 창에서 고르면 원격이 쥔 크기를 되찾는다.
      const focused = mainWindowState(host.getMainWindow()).focused;
      void sizes.desktopOpened(sessionId, focused).catch(error => console.error("Failed to reclaim terminal size", error));
    },
    onExposedSessions(sessionIds) {
      mobileExposedSessions = new Set(sessionIds);
      void remoteHub.desktopViewed().catch(error => console.error("Mobile seen update failed", error));
    },
    isTrustedSender: (event) => isMainWindowSender(host.getMainWindow(), event),
  });

  // 등록에서 빠진 폴더의 세션 브리프는 다시 쓰일 일이 없다 — 시작할 때 한 번 치운다.
  void readProjectRegistry({ registryPath })
    .then(({ registry }) =>
      pruneSessionBriefs(path.join(userData, "project-briefs"), new Set(Object.keys(registry.projects))),
    )
    .catch((error) => console.error("Failed to prune session briefs", error));

  // 타이틀바의 구독 사용량. Claude는 로그인 토큰으로 사용량 API를, Codex는 자기 세션 기록을,
  // Antigravity는 `agy usage --json`을 읽는다.
  const usageSnapshotPath = path.join(userData, "usage-snapshot.json");
  const usageService = new UsageService({
    claude: async (): Promise<ClaudeReading> => {
      if (!claudeUsageAllowed(process.env)) return { kind: "unavailable" };
      const configDir = process.env.MULTI_CLI_WORK_CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR;
      const credentials = await readClaudeCredentials(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}, os.homedir());
      if (!credentials) return { kind: "unavailable" };
      // An expired token is Claude Code's to refresh; asking with it would only earn a 401.
      if (credentials.expiresAt !== null && credentials.expiresAt <= Date.now()) return { kind: "retry", reason: "expired", afterMs: 5 * 60_000 };
      const response = await fetchClaudeUsage((url, init) => net.fetch(url, init), credentials.accessToken);
      if (response.status === 429) return { kind: "retry", reason: "limited", afterMs: (response.retryAfterSec ?? 60) * 1_000 };
      if (response.status === 401 || response.status === 403) return { kind: "retry", afterMs: 5 * 60_000 };
      if (response.status !== 200) return { kind: "retry" };
      const usage = parseClaudeUsage(response.json, credentials.subscriptionType, new Date());
      return usage ? { kind: "ok", usage } : { kind: "unavailable" };
    },
    codex: () =>
      readCodexUsage(
        codexSessionsDirectory ?? path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sessions"),
        new Date(),
      ),
    agy: async () => readAgyUsage((await getExecutables()).agents.agy ?? null, new Date()),
    hasLiveClaudeSession: () =>
      coordinator.list().some((session) => session.kind === "claude" && session.pid !== null && session.status !== "exited"),
    hasLiveAgySession: () =>
      coordinator.list().some((session) => session.kind === "agy" && session.pid !== null && session.status !== "exited"),
    enabled: () => settingsService.current().usage.enabled,
    notifyEnabled: () => settingsService.current().usage.notifyAt90,
    notify: (provider, window) => {
      if (!Notification.isSupported()) return;
      const name = USAGE_PROVIDER_NAMES[provider] + (window.group ? ` ${window.group}` : "");
      const span = window.kind === "5h" ? "5시간" : window.kind === "weekly" ? "주간" : "사용량";
      const reset = window.resetsAt ? ` · ${new Date(window.resetsAt).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })} 초기화` : "";
      new Notification({ title: `${name} ${span} 한도 ${Math.round(window.usedPercent)}%`, body: `한도에 가까워졌습니다${reset}` }).show();
    },
    notifyReset: (provider, window) => {
      if (!Notification.isSupported() || notificationsMuted(settingsService.current().notifications, new Date())) return;
      const name = USAGE_PROVIDER_NAMES[provider] + (window.group ? ` ${window.group}` : "");
      const span = window.kind === "5h" ? "5시간" : window.kind === "weekly" ? "주간" : "사용량";
      new Notification({ title: `${name} ${span} 한도가 초기화되었습니다`, body: "다시 작업을 이어갈 수 있습니다." }).show();
    },
    store: {
      read: async () => parseUsageSnapshot(await fs.readFile(usageSnapshotPath, "utf8")),
      write: (snapshot) => fs.writeFile(usageSnapshotPath, JSON.stringify(snapshot), "utf8"),
    },
  });
  usageService.onChange((snapshot) => {
    sendToMainWindow(host.getMainWindow(), "usage:changed", snapshot);
    if (settingsService.current().usage.enabled) void usageHistory.record(snapshot).catch(error => console.error("Failed to save usage history", error));
  });
  void usageService.start().catch((error) => console.error("Failed to start usage tracking", error));

  const systemMonitor = createSystemMonitor({
    platform: process.platform,
    enabled: () => settingsService.current().systemMonitor.enabled,
    visible: () => {
      const window = host.getMainWindow();
      return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized());
    },
    sessions: () => coordinator.list(),
    stopSession: (sessionId) => coordinator.stop(sessionId),
    publishState: (state) => sendToMainWindow(host.getMainWindow(), "system:changed", state),
    publishProcesses: (snapshot) => sendToMainWindow(host.getMainWindow(), "system:processes-changed", snapshot),
  });
  systemMonitor.start();

  coordinator.onEvent((event: TerminalEvent) => {
    sendToMainWindow(host.getMainWindow(), "terminal:event", event);
    indicators.handle(event);
    // 표시 추적기가 끝난 세션의 칩을 지운 뒤에 읽어야 재개된 서버의 칩이 다시 붙는다.
    remoteControl.handle(event);
    if (event.type === "exit" || event.type === "removed") attention.clear(event.sessionId);
    if (event.type !== "status") return;
    void attention.handleStatus(event.sessionId, event.status).catch((error) =>
      console.error("Failed to update terminal attention", error),
    );
  });

  const dispose = createRetryableDisposer([
    () => void summonShortcut.apply(null),
    () => harness.stop(),
    () => htmlPreviewController.dispose(),
    () => agentBrowser.dispose(),
    () => controlServer?.close(),
    () => hostStatusLinks.closeAll(),
    () => remoteWindows.closeAll(),
    () => gitGraphWindows.closeAll(),
    () => remoteAccess.dispose(),
    () => remoteFlow?.dispose(),
    () => statusWatcher.close(),
    () => stopWatchingClaudeSettings(),
    () => void nativeTheme.off("updated", syncClaudeTheme),
    () => activity.stop(),
    () => usageService.stop(),
    () => systemMonitor.stop(),
    createShutdownStage({
      beginShutdown: () => handoff.beginShutdown(),
      shutdownCoordinator: () => coordinator.shutdown(),
      stopHandoff: () => handoff.stop(),
      log: logHandoff,
    }),
    () => worker.dispose(),
  ]);

  return {
    coordinator,
    settings: settingsService,
    updateSettings,
    markVisibleSessionsSeen: async () => {
      await Promise.all([attention.markVisibleSessionsSeen(), remoteHub.desktopViewed()]);
    },
    markMobileVisibleSeen: () => remoteHub.desktopViewed(),
    reclaimVisibleSizes: () => sizes.reclaimDevices(mobileExposedSessions),
    writeRecoveryMarker() {
      const activeIds = coordinator.list()
        .filter((session) => session.pid !== null && session.status !== "exited" && session.status !== "error")
        .map((session) => session.id);
      writeRecoveryMarkerSync(recoveryMarkerPath, activeIds);
    },
    harnessInstalling: () => harness.session.running,
    dispose,
  };
}
