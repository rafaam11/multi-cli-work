// @vitest-environment node

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SlotViewsInput } from "../shared/api-types";
import { DEFAULT_SETTINGS, type AppSettingsPatch } from "../shared/settings-types";
import type { PcRootsInfo } from "../shared/pc-roots-types";
import { registerMainIpc, type IpcRegistrar } from "./ipc";
import { SessionControl } from "./session-control/session-control";
import { viewOfControl } from "./session-control/control-events";
import { CONTROL_REFUSED } from "../shared/session-control";
import type { DeliveryRecord } from "../shared/delivery-types";
import { emptyLocalHandoffSnapshot } from "../shared/handoff-types";
import { EMPTY_ASSISTANT_SNAPSHOT } from "../shared/assistant-types";
import { EMPTY_DUET_SNAPSHOT, type DuetSnapshot } from "../shared/duet-types";
import {
  emptyDriveStatus,
  type CrossPcClaim,
  type CrossPcEntry,
  type CrossPcReadResult,
  type ResumePlan,
  type ResumeResult,
} from "../shared/cross-pc-types";

function setup(
  options: {
    onSessionSelected?: (sessionId: string | null) => void;
    onSessionOpened?: (sessionId: string) => void;
    isTrustedSender?: (event: unknown) => boolean;
    noHandoff?: boolean;
    duet?: { snapshot(): DuetSnapshot; refresh(): Promise<DuetSnapshot> };
    assistants?: import("./ipc-gateways").AssistantsGateway;
    systemMap?: import("./ipc-gateways").SystemMapGateway;
    remoteControl?: { snapshot(): import("../shared/remote-control-types").RemoteControlSnapshot };
  } = {},
) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipc: IpcRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
  };
  const project = {
    id: "project-1",
    rootPath: "C:\\Work",
    displayName: "Work",
    sources: ["manual" as const],
    providerRefs: { claude: [], codex: [] },
    status: null,
    memo: "",
    tracks: [],
    hidden: false,
    order: null,
    createdAt: "2026-07-11T00:00:00.000Z",
    updatedAt: "2026-07-11T00:00:00.000Z",
  };
  const registry = { schemaVersion: 1 as const, updatedAt: project.updatedAt, projects: { [project.id]: project } };
  const calls: string[] = [];
  const projectService = {
    findMissingProjectRoots: vi.fn(async () => [project.id]),
    registerManualFolder: vi.fn(async () => registry),
    updateProjectMetadata: vi.fn(async () => registry),
    reorderProjects: vi.fn(async () => registry),
    removeProject: vi.fn(async () => {
      calls.push("removeProject");
      return registry;
    }),
    relinkProject: vi.fn(async () => registry),
  };
  const coordinator = {
    list: vi.fn(() => []),
    create: vi.fn(async (input) => input),
    createTool: vi.fn(async (input) => input),
    attach: vi.fn(),
    attachForRenderer: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    stop: vi.fn(),
    resume: vi.fn(),
    remove: vi.fn(),
    removeProjectSessions: vi.fn(async () => {
      calls.push("removeProjectSessions");
    }),
    rename: vi.fn(async (sessionId: string, name: string | null) => ({ id: sessionId, name })),
    setFollowUp: vi.fn(async (sessionId: string, followUp: string | null) => ({ id: sessionId, followUp })),
    logText: vi.fn(async (sessionId: string) => `log of ${sessionId}`),
    select: vi.fn(),
    setVisibleSessions: vi.fn(async (sessionIds: readonly string[]) => ({ visibleSessionIds: sessionIds })),
    setSlotViews: vi.fn(async (input: SlotViewsInput) => input),
    state: vi.fn(async () => ({
      source: "primary" as const,
      writable: true,
      state: {
        schemaVersion: 1 as const,
        updatedAt: project.updatedAt,
        selectedProjectId: project.id,
        selectedSessionId: null,
        sessions: {},
      },
    })),
  };
  const workProjectRegistry = {
    schemaVersion: 1 as const,
    updatedAt: project.updatedAt,
    teamsSyncRoot: "C:\\Users\\PC\\Teams",
    workProjects: {},
  };
  const workProjectService = {
    createWorkProject: vi.fn(async () => workProjectRegistry),
    updateWorkProjectMetadata: vi.fn(async () => workProjectRegistry),
    removeWorkProject: vi.fn(async () => workProjectRegistry),
    addMember: vi.fn(async () => workProjectRegistry),
    removeMember: vi.fn(async () => workProjectRegistry),
    removeProjectReferences: vi.fn(async () => {
      calls.push("removeProjectReferences");
      return workProjectRegistry;
    }),
    reorderWorkProjects: vi.fn(async () => workProjectRegistry),
    setTeamsSyncRoot: vi.fn(async () => workProjectRegistry),
  };
  const restoreRegistryBackup = vi.fn(async () => undefined);
  const updater = {
    status: vi.fn(() => ({ state: "downloaded" as const, version: "1.1.0" })),
    check: vi.fn(async () => undefined),
    install: vi.fn(async () => undefined),
    openReleases: vi.fn(() => undefined),
    openRepository: vi.fn(() => undefined),
  };
  const projectActions = {
    reveal: vi.fn(async () => undefined),
    openInEditor: vi.fn(async () => undefined),
    openOnGitHub: vi.fn(async () => undefined),
    gitStatus: vi.fn(async () => ({ isRepo: true, branch: "main", changedFileCount: 0 })),
    gitDiff: vi.fn(async () => ({ isRepo: true, diff: "", untracked: [], truncated: false })),
  };
  const worktree = {
    id: "worktree-1",
    projectId: project.id,
    path: "C:\\Work-wt\\feature",
    branch: "feature",
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
  const worktrees = {
    list: vi.fn(async () => [worktree]),
    sync: vi.fn(async () => ({ workspaces: [], warnings: {} })),
    get: vi.fn(async (id: string) => (id === worktree.id ? worktree : null)),
    ownerForPath: vi.fn(async () => null),
  };
  const workspaceFiles = {
    listDirectory: vi.fn(async () => []),
    readFile: vi.fn(async () => ({ relativePath: "readme.md", encoding: "utf8" as const, content: "", truncated: false, sizeBytes: 0 })),
    writeFile: vi.fn(async () => undefined),
    openEntry: vi.fn(async () => undefined),
    absolutePath: vi.fn(async () => "C:/project/readme.md"),
    reveal: vi.fn(async () => undefined),
    openInEditor: vi.fn(async () => undefined),
    create: vi.fn(async () => "src/new.ts"),
    rename: vi.fn(async () => "src/renamed.ts"),
    duplicate: vi.fn(async () => "src/index copy.ts"),
    trash: vi.fn(async () => undefined),
    changedPaths: vi.fn(async () => ({ agentPaths: [], baselineMs: 0 })),
    clearChanges: vi.fn(async () => undefined),
    resolveTerminalPath: vi.fn(async () => null),
    resolvePrintedPath: vi.fn(async () => null),
    openPrintedPath: vi.fn(async () => undefined),
  };
  const shellGateway = {
    openExternal: vi.fn(async () => undefined),
  };
  const clipboard = {
    readText: vi.fn(() => "clipboard text"),
    writeText: vi.fn(),
  };
  const gitGateway = {
    panelData: vi.fn(async () => ({
      isRepo: true,
      currentBranch: "main",
      upstream: null,
      ahead: null,
      behind: null,
      branches: ["main"],
      changes: [],
      ignored: [],
    })),
    checkout: vi.fn(async () => undefined),
    createBranch: vi.fn(async () => undefined),
    commit: vi.fn(async () => undefined),
    push: vi.fn(async () => undefined),
    fetch: vi.fn(async () => undefined),
    pull: vi.fn(async () => undefined),
    basePullTarget: vi.fn(async () => ({ branch: "feature/x", base: "dev", remote: "origin" })),
    pullBase: vi.fn(async () => ({ status: "up-to-date" as const, target: null })),
    fileOriginal: vi.fn(async () => ({ content: "", truncated: false })),
  };
  const gitGraphGateway = {
    available: vi.fn(async () => true),
    open: vi.fn(async () => undefined),
  };
  const githubGateway = {
    remotes: vi.fn(async () => []), status: vi.fn(), authenticate: vi.fn(), list: vi.fn(), detail: vi.fn(),
    diff: vi.fn(), comment: vi.fn(), reply: vi.fn(), activeReviews: vi.fn(async () => []),
    startReview: vi.fn(), refillReview: vi.fn(), finishReview: vi.fn(), annotations: vi.fn(),
    upsertAnnotation: vi.fn(), deleteAnnotation: vi.fn(), sendDraftAnnotations: vi.fn(),
  };
  const htmlPreviewGateway = {
    open: vi.fn(async () => undefined),
    setBounds: vi.fn(() => undefined),
    reload: vi.fn(() => undefined),
    close: vi.fn(() => undefined),
  };
  const windowControls = {
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    state: vi.fn(() => ({ maximized: true, fullScreen: false })),
    toggleFullScreen: vi.fn(),
    toggleDevTools: vi.fn(),
    reload: vi.fn(),
    zoom: vi.fn(),
    quit: vi.fn(async () => undefined),
  };
  const chooseDirectory = vi.fn(async (_defaultPath?: string): Promise<string | null> => "C:\\Work");
  const saveTextFile = vi.fn(async (_defaultName: string, _text: string): Promise<string | null> => "C:\\Downloads\\out.txt");
  const workspaceSnapshot = {
    registry: {
      schemaVersion: 1 as const,
      updatedAt: "2026-08-30T00:00:00.000Z",
      roots: [{ work: "C:\\work", dev: "C:\\dev", data: "C:\\data", label: "work-root" }],
      shellLinks: [],
    },
    shells: [],
    repoOwners: {},
    warnings: [],
  };
  const workspaceGateway = {
    snapshot: vi.fn(async () => workspaceSnapshot),
    addRoot: vi.fn(async (_rootPath: string) => workspaceSnapshot),
    removeRoot: vi.fn(async (_rootPath: string) => workspaceSnapshot),
    sync: vi.fn(async () => workspaceSnapshot),
  };
  const projectTagsRegistry = { schemaVersion: 1 as const, updatedAt: project.updatedAt, tags: {} as Record<string, string[]> };
  const projectTagsGateway = {
    list: vi.fn(async () => projectTagsRegistry),
    set: vi.fn(async (_workProjectId: string, _tags: readonly string[]) => projectTagsRegistry),
  };
  const settingsGateway = {
    get: vi.fn(() => DEFAULT_SETTINGS),
    update: vi.fn(async (patch: unknown) => ({ ...DEFAULT_SETTINGS, patched: patch })),
  };
  const linearStatus = { configured: true, encryptionAvailable: true, lastError: null };
  const linearGateway = {
    status: vi.fn(async () => linearStatus),
    setKey: vi.fn(async (_key: string) => linearStatus),
    clearKey: vi.fn(async () => ({ configured: false, encryptionAvailable: true, lastError: null })),
    flowSummary: vi.fn(async (_projectIds: string[]) => ({ configured: true, lastError: null, prjKeyByProject: {}, projects: [] })),
  };
  const remoteGateway = {
    status: vi.fn(() => ({ state: "off" as const, url: null, port: 47821, message: null })),
    issuePairingCode: vi.fn(async () => ({ code: "ABCD-EFGH", expiresAt: "x", url: "u", pairUri: "p", installUrl: "i" })),
    listDevices: vi.fn(async () => []),
    revokeDevice: vi.fn(async (_deviceId: string) => undefined),
    setDeviceRole: vi.fn(async (_deviceId: string, _role: "control" | "view") => undefined),
    publishMirror: vi.fn(),
  };
  const remoteHostsGateway = {
    list: vi.fn(async () => []),
    add: vi.fn(async (_input: unknown) => ({ hostId: "h1" })),
    remove: vi.fn(async (_hostId: string) => undefined),
    open: vi.fn(async (_hostId: string) => undefined),
    setNotify: vi.fn(async (_hostId: string, _notify: boolean) => undefined),
  };
  const humanInput = { note: vi.fn() };
  const control = new SessionControl();
  const controlGateway = {
    input: vi.fn(control.input.bind(control)),
    allows: vi.fn(control.allows.bind(control)),
    claim: vi.fn(control.claim.bind(control)),
    views: () => Promise.all(control.entries().map(([id, holder]) => viewOfControl(id, holder, async () => "내 폰"))),
  };
  const sizesGateway = {
    desktopResize: vi.fn(async (_id: string, _cols: number, _rows: number) => undefined),
    desktopRepaint: vi.fn(async (_id: string) => undefined),
    desktopInput: vi.fn(async (_id: string) => undefined),
    deviceOwners: vi.fn(async () => [{ sessionId: "s2", deviceName: "내 폰" }]),
  };
  const readRegistry = vi.fn(async () => ({ registry, source: "primary" as const, writable: true }));
  const noRoots = { dev: null, data: null, work: null, drive: null } as Record<"dev" | "data" | "work" | "drive", string | null>;
  const pcRootsInfo: PcRootsInfo = {
    configured: { ...noRoots },
    detected: { ...noRoots },
    effective: { ...noRoots },
    driveKind: { configured: null, effective: "gdrive" },
    home: "C:\\Users\\PC",
  };
  const pcRootsGateway = { info: vi.fn(() => pcRootsInfo), redetect: vi.fn(() => pcRootsInfo) };
  const profileGateway = {
    defaultPath: vi.fn(() => "G:\내 드라이브\_config\multi-cli-work\profile.json"),
    exportProfile: vi.fn(async () => null),
    previewImport: vi.fn(async () => null),
    applyImport: vi.fn(async () => ({ addedWorkProjects: 0, updatedWorkProjects: 0, addedFolders: 0, missingFolders: [], backupDir: "x" })),
  };
  const repoSync = { sync: vi.fn(async () => null), syncPaths: vi.fn(async () => null), last: vi.fn(async () => null) };
  const handoffSnapshot = { ...emptyLocalHandoffSnapshot(), writtenAt: "2026-12-01T00:00:00.000Z" };
  const driveStatusValue = { ...emptyDriveStatus(), state: "ok" as const };
  const crossPcEntries: CrossPcEntry[] = [];
  const crossPcRead = { sessionId: "s-1" } as unknown as CrossPcReadResult;
  const crossPcClaims: CrossPcClaim[] = [];
  const resumePlanValue: ResumePlan = { state: "missing", cloneCommand: null, claims: [] };
  const resumeResultValue: ResumeResult = { sessionId: "session-new", sync: { state: "up-to-date" } };
  const handoffGateway = {
    local: vi.fn(() => handoffSnapshot),
    driveStatus: vi.fn(() => driveStatusValue),
    listPcs: vi.fn(() => crossPcEntries),
    read: vi.fn(async (_hostId: string, _sessionId: string) => crossPcRead as CrossPcReadResult | null),
    clearOwn: vi.fn(async () => driveStatusValue),
    claims: vi.fn(() => crossPcClaims),
    resumePlan: vi.fn(async (_hostId: string, _sessionId: string) => resumePlanValue),
    chooseFolder: vi.fn(async (_hostId: string, _sessionId: string) => resumePlanValue as ResumePlan | null),
    resume: vi.fn(async (_token: string, _agentKind: string) => resumeResultValue),
  };
  const sentRecord: DeliveryRecord = { id: "d1", projectId: "project-1", from: null, to: "session-1", text: "request", state: "held", reason: "working", createdAt: 1, settledAt: null };
  const deliveries = { enqueue: vi.fn(async () => sentRecord), list: vi.fn(() => [sentRecord]), edit: vi.fn(), drop: vi.fn(), sendNow: vi.fn(), sendAllNow: vi.fn(async () => [sentRecord]), move: vi.fn() };
  const board = { list: vi.fn(async () => []), post: vi.fn(async () => { throw new Error("unused"); }), recordDirect: vi.fn(async (_record: DeliveryRecord) => undefined) };
  registerMainIpc(ipc, {
    projectService,
    workProjectService,
    readWorkProjectRegistry: vi.fn(async () => workProjectRegistry),
    repoSync,
    workspace: workspaceGateway,
    projectTags: projectTagsGateway,
    coordinator,
    updater,
    projectActions,
    worktrees,
    workspaceFiles,
    git: gitGateway,
    github: githubGateway,
    gitGraph: gitGraphGateway,
    htmlPreview: htmlPreviewGateway,
    shell: shellGateway,
    clipboard,
    windowControls,
    appVersion: vi.fn(() => "1.0.0"),
    readRegistry,
    restoreRegistryBackup,
    chooseDirectory,
    saveTextFile,
    getAvailability: vi.fn(async () => ({ vscode: true })),
    listAgents: vi.fn(async () => ({ agents: [] })),
    editAgents: vi.fn(async () => undefined),
    attentionState: vi.fn(() => ({ "session-1": "input" as const })),
    onSessionSelected: options.onSessionSelected,
    onSessionOpened: options.onSessionOpened,
    isTrustedSender: options.isTrustedSender,
    settings: settingsGateway,
    pcRoots: pcRootsGateway,
    profile: profileGateway,
    linear: linearGateway,
    remote: remoteGateway,
    remoteHosts: remoteHostsGateway as never,
    sizes: sizesGateway,
    humanInput,
    control: controlGateway,
    board,
    deliveries,
    indicators: { snapshot: () => [] },
    usage: { state: () => ({ claude: null, codex: null, agy: null }), refresh: async () => ({ snapshot: { claude: null, codex: null, agy: null }, issues: {} }) },
    handoff: options.noHandoff ? undefined : handoffGateway,
    duet: options.duet,
    assistants: options.assistants,
    systemMap: options.systemMap,
    remoteControl: options.remoteControl,
  });
  return {
    handlers,
    deliveries,
    board,
    repoSync,
    remoteGateway,
    remoteHostsGateway,
    sizesGateway,
    humanInput,
    control,
    controlGateway,
    projectService,
    settingsGateway,
    pcRootsInfo,
    pcRootsGateway,
    profileGateway,
    linearGateway,
    workProjectService,
    workProjectRegistry,
    workspaceGateway,
    workspaceSnapshot,
    projectTagsGateway,
    projectTagsRegistry,
    coordinator,
    project,
    worktree,
    worktrees,
    restoreRegistryBackup,
    updater,
    projectActions,
    workspaceFiles,
    gitGateway,
    gitGraphGateway,
    githubGateway,
    htmlPreviewGateway,
    readRegistry,
    shellGateway,
    clipboard,
    windowControls,
    chooseDirectory,
    saveTextFile,
    calls,
    handoffSnapshot,
    handoffGateway,
    driveStatusValue,
    crossPcEntries,
    crossPcRead,
    crossPcClaims,
    resumePlanValue,
    resumeResultValue,
    onSessionSelected: options.onSessionSelected,
  };
}

describe("main IPC boundary", () => {
  it("answers the local handoff snapshot read-only", async () => {
    const { handlers, handoffSnapshot } = setup();

    await expect(Promise.resolve(handlers.get("handoff:local")!({}))).resolves.toEqual(handoffSnapshot);
  });

  it("serves drive status, PC list and handoff reads", async () => {
    const { handlers, handoffGateway, driveStatusValue, crossPcEntries, crossPcRead } = setup();

    await expect(Promise.resolve(handlers.get("handoff:drive-status")!({}))).resolves.toBe(driveStatusValue);
    await expect(Promise.resolve(handlers.get("handoff:list-pcs")!({}))).resolves.toBe(crossPcEntries);
    await expect(handlers.get("handoff:read")!({}, "pc-1", "sess-9")).resolves.toBe(crossPcRead);
    expect(handoffGateway.read).toHaveBeenCalledWith("pc-1", "sess-9");
    await expect(handlers.get("handoff:clear-own")!({})).resolves.toBe(driveStatusValue);
    expect(handoffGateway.clearOwn).toHaveBeenCalledTimes(1);

    handoffGateway.clearOwn.mockRejectedValueOnce(new Error("publishing is on"));
    await expect(handlers.get("handoff:clear-own")!({})).rejects.toThrow("publishing is on");
  });

  it("serves the Duet snapshot and refresh, and an empty one without a watcher", async () => {
    const live = { ...EMPTY_DUET_SNAPSHOT, enabled: true, lastRunAt: "2026-12-12T00:00:00.000Z" };
    const refresh = vi.fn(async () => live);
    const { handlers } = setup({ duet: { snapshot: () => live, refresh } });
    await expect(Promise.resolve(handlers.get("duet:snapshot")!({}))).resolves.toBe(live);
    await expect(Promise.resolve(handlers.get("duet:refresh")!({}))).resolves.toBe(live);
    expect(refresh).toHaveBeenCalledTimes(1);

    const bare = setup();
    await expect(Promise.resolve(bare.handlers.get("duet:snapshot")!({}))).resolves.toEqual(EMPTY_DUET_SNAPSHOT);
    await expect(Promise.resolve(bare.handlers.get("duet:refresh")!({}))).resolves.toEqual(EMPTY_DUET_SNAPSHOT);
  });

  it("serves the assistant mailbox, and an empty one without a reader", async () => {
    const live = { ...EMPTY_ASSISTANT_SNAPSHOT, state: "ready" as const, folder: "D:\\mail" };
    const assistants = { snapshot: () => live, refresh: vi.fn(async () => live), open: vi.fn(async () => undefined), send: vi.fn() };
    const { handlers } = setup({ assistants });
    await expect(Promise.resolve(handlers.get("assistants:snapshot")!({}))).resolves.toBe(live);
    await expect(Promise.resolve(handlers.get("assistants:refresh")!({}))).resolves.toBe(live);
    await handlers.get("assistants:open")!({}, "2026-12-14-muse-to-duet-x.md");
    expect(assistants.open).toHaveBeenCalledWith("2026-12-14-muse-to-duet-x.md");
    expect(() => handlers.get("assistants:open")!({}, 3)).toThrow(/Mail file/);

    const bare = setup();
    await expect(Promise.resolve(bare.handlers.get("assistants:snapshot")!({}))).resolves.toEqual(EMPTY_ASSISTANT_SNAPSHOT);
    await expect(Promise.resolve(bare.handlers.get("assistants:refresh")!({}))).resolves.toEqual(EMPTY_ASSISTANT_SNAPSHOT);
  });

  describe("assistants:send", () => {
    const valid = { to: ["duet"], title: "초안 검토", message: "읽어 주세요", urgent: false };
    const withMailbox = () => {
      const outcome = { group: "20261216-153012", results: [] };
      const assistants = {
        snapshot: () => EMPTY_ASSISTANT_SNAPSHOT,
        refresh: vi.fn(async () => EMPTY_ASSISTANT_SNAPSHOT),
        open: vi.fn(async () => undefined),
        send: vi.fn(async () => outcome),
      };
      return { assistants, outcome, handlers: setup({ assistants }).handlers };
    };

    it("hands the gateway only what I wrote, cleaned", async () => {
      const { assistants, outcome, handlers } = withMailbox();
      const sent = handlers.get("assistants:send")!({}, { to: ["duet"], title: " 초안\n검토 ", message: "하나\r\n둘 ", urgent: true });
      await expect(Promise.resolve(sent)).resolves.toBe(outcome);
      expect(assistants.send).toHaveBeenCalledWith({ to: ["duet"], title: "초안 검토", message: "하나\n둘", urgent: true });

      await handlers.get("assistants:send")!({}, { ...valid, group: "20261216-153012" });
      expect(assistants.send).toHaveBeenLastCalledWith({ ...valid, group: "20261216-153012" });

      await handlers.get("assistants:send")!({}, { ...valid, room: "20261216-153012", group: "20261217-090000" });
      expect(assistants.send).toHaveBeenLastCalledWith({ ...valid, room: "20261216-153012", group: "20261217-090000" });

      await handlers.get("assistants:send")!({}, { ...valid, room: "20261216-153012", shared: true });
      expect(assistants.send).toHaveBeenLastCalledWith({ ...valid, room: "20261216-153012", shared: true });

      await handlers.get("assistants:send")!({}, { ...valid, room: "20261216-153012", shared: false });
      expect(assistants.send).toHaveBeenLastCalledWith({ ...valid, room: "20261216-153012" });
    });

    it.each([
      [{ from: "pickle" }], [{ folder: "C:\\x" }], [{ to: [] }], [{ to: ["duet", "duet"] }], [{ to: ["jinmin"] }], [{ to: "duet" }],
      [{ title: " " }], [{ title: "가".repeat(81) }], [{ message: "" }], [{ message: "가".repeat(8001) }],
      [{ urgent: "yes" }], [{ group: "20261216" }],
      [{ room: "20261217-1204" }], [{ room: "../x" }], [{ room: 20261217 }],
      [{ shared: true }], [{ room: "20261216-153012", shared: "yes" }],
    ])("refuses %j", (patch) => {
      const { assistants, handlers } = withMailbox();
      expect(() => handlers.get("assistants:send")!({}, { ...valid, ...patch })).toThrow(/^Mail /);
      expect(assistants.send).not.toHaveBeenCalled();
    });

    it("says so when there is no mailbox to write to", () => {
      const bare = setup();
      expect(() => bare.handlers.get("assistants:send")!({}, valid)).toThrow(/우편함이 연결되지 않았습니다/);
    });
  });

  it("stores the mailbox folder only from the folder dialog", async () => {
    const { handlers, settingsGateway, chooseDirectory } = setup();
    chooseDirectory.mockResolvedValueOnce("D:\\mail");
    await handlers.get("assistants:choose-folder")!({});
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { assistantMailboxDir: "D:\\mail" } });

    settingsGateway.update.mockClear();
    chooseDirectory.mockResolvedValueOnce(null);
    await handlers.get("assistants:choose-folder")!({});
    expect(settingsGateway.update).not.toHaveBeenCalled();

    await handlers.get("assistants:clear-folder")!({});
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { assistantMailboxDir: null } });

    await handlers.get("settings:update")!({}, { general: { assistantMailbox: false } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { assistantMailbox: false } });
    expect(() => handlers.get("settings:update")!({}, { general: { assistantMailbox: "no" } })).toThrow(/assistantMailbox/);

    const links = { pickle: null, muse: null, duet: "https://claude.ai/duet", dots: null };
    await handlers.get("settings:update")!({}, { general: { assistantReplyLinks: links }, notifications: { assistantMail: false } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { assistantReplyLinks: links }, notifications: { assistantMail: false } });
    for (const unsafe of [{ ...links, duet: "file:///C:/Windows" }, { duet: null }, "https://claude.ai"]) {
      expect(() => handlers.get("settings:update")!({}, { general: { assistantReplyLinks: unsafe } })).toThrow(/assistantReplyLinks/);
    }
    expect(() => handlers.get("settings:update")!({}, { general: { assistantMailboxDir: "D:\\else" } })).toThrow();
  });

  it("reads the system map and opens a note by its name only", async () => {
    const map = { state: "ready" as const, nodes: [] };
    const open = vi.fn(async () => undefined);
    const { handlers } = setup({ systemMap: { read: async () => map, open } });
    await expect(Promise.resolve(handlers.get("system-map:read")!({}))).resolves.toBe(map);
    await handlers.get("system-map:open")!({}, "desk");
    expect(open).toHaveBeenCalledWith("desk");
    expect(() => handlers.get("system-map:open")!({}, 3)).toThrow();
    await expect(Promise.resolve(setup().handlers.get("system-map:read")!({}))).resolves.toEqual({ state: "missing", nodes: [] });
  });

  it("serves the remote-control snapshot, and an empty one without a monitor", async () => {
    const live = { servers: [{ sessionId: "rc", state: "on" as const, url: null, message: null, updatedAt: "" }] };
    const { handlers } = setup({ remoteControl: { snapshot: () => live } });
    await expect(Promise.resolve(handlers.get("remote-control:snapshot")!({}))).resolves.toBe(live);
    await expect(Promise.resolve(setup().handlers.get("remote-control:snapshot")!({}))).resolves.toEqual({ servers: [] });
  });

  it("pulls the base branch in the folder or worktree the pane names, never in a free path", async () => {
    const { handlers, gitGateway, project, worktree } = setup();

    await expect(handlers.get("git:base-pull-target")!({}, { kind: "project", id: project.id })).resolves.toEqual({
      branch: "feature/x",
      base: "dev",
      remote: "origin",
    });
    expect(gitGateway.basePullTarget).toHaveBeenCalledWith(project.rootPath);
    await expect(handlers.get("git:pull-base")!({}, { kind: "worktree", id: worktree.id })).resolves.toEqual({
      status: "up-to-date",
      target: null,
    });
    expect(gitGateway.pullBase).toHaveBeenCalledWith(worktree.path);
    await expect(handlers.get("git:pull-base")!({}, "C:\\Windows")).rejects.toThrow();
    expect(gitGateway.pullBase).toHaveBeenCalledTimes(1);
  });

  it("falls back when the handoff gateway is missing", async () => {
    const { handlers, handoffGateway } = setup({ noHandoff: true });

    await expect(Promise.resolve(handlers.get("handoff:drive-status")!({}))).resolves.toEqual(emptyDriveStatus());
    await expect(Promise.resolve(handlers.get("handoff:list-pcs")!({}))).resolves.toEqual([]);
    await expect(handlers.get("handoff:read")!({}, "pc-1", "sess-9")).resolves.toBeNull();
    await expect(handlers.get("handoff:clear-own")!({})).rejects.toThrow();
    expect(handoffGateway.read).not.toHaveBeenCalled();
  });

  it("rejects bad cross-PC ids", async () => {
    const { handlers, handoffGateway } = setup();
    const read = (hostId: unknown, sessionId: unknown) => () => handlers.get("handoff:read")!({}, hostId, sessionId);

    for (const bad of ["a b", "../x", "a".repeat(65), 42, ""]) {
      expect(read(bad, "ok-1")).toThrow(/id/i);
      expect(read("ok-1", bad)).toThrow(/id/i);
    }
    expect(handoffGateway.read).not.toHaveBeenCalled();
  });

  it("serves claims, resume plans, folder choices and resumes", async () => {
    const { handlers, handoffGateway, crossPcClaims, resumePlanValue, resumeResultValue } = setup();
    const token = "0f8fad5b-d9cb-469f-a165-70867728950e";

    await expect(Promise.resolve(handlers.get("handoff:claims")!({}))).resolves.toBe(crossPcClaims);
    await expect(handlers.get("handoff:resume-plan")!({}, "pc-1", "sess-9")).resolves.toBe(resumePlanValue);
    expect(handoffGateway.resumePlan).toHaveBeenCalledWith("pc-1", "sess-9");
    await expect(handlers.get("handoff:choose-folder")!({}, "pc-1", "sess-9")).resolves.toBe(resumePlanValue);
    expect(handoffGateway.chooseFolder).toHaveBeenCalledWith("pc-1", "sess-9");
    await expect(handlers.get("handoff:resume")!({}, token, "codex")).resolves.toBe(resumeResultValue);
    expect(handoffGateway.resume).toHaveBeenCalledWith(token, "codex");

    handoffGateway.resume.mockRejectedValueOnce(new Error("PTY를 열지 못했습니다"));
    await expect(handlers.get("handoff:resume")!({}, token, "codex")).rejects.toThrow("PTY를 열지 못했습니다");
  });

  it("falls back for resume when the handoff gateway is missing", async () => {
    const { handlers, handoffGateway } = setup({ noHandoff: true });
    const token = "0f8fad5b-d9cb-469f-a165-70867728950e";

    await expect(Promise.resolve(handlers.get("handoff:claims")!({}))).resolves.toEqual([]);
    await expect(handlers.get("handoff:resume-plan")!({}, "pc-1", "sess-9")).resolves.toEqual({ state: "not-arrived" });
    await expect(handlers.get("handoff:choose-folder")!({}, "pc-1", "sess-9")).rejects.toThrow();
    await expect(handlers.get("handoff:resume")!({}, token, "claude")).rejects.toThrow();
    expect(handoffGateway.resume).not.toHaveBeenCalled();
  });

  it("rejects bad resume input before it reaches the service", async () => {
    const { handlers, handoffGateway } = setup();
    const token = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const plan = (hostId: unknown, sessionId: unknown) => () => handlers.get("handoff:resume-plan")!({}, hostId, sessionId);
    const choose = (hostId: unknown, sessionId: unknown) => () =>
      handlers.get("handoff:choose-folder")!({}, hostId, sessionId);
    const resume = (value: unknown, agentKind: unknown) => () => handlers.get("handoff:resume")!({}, value, agentKind);

    for (const bad of ["a b", "../x", "a".repeat(65), 42, ""]) {
      expect(plan(bad, "ok-1")).toThrow(/id/i);
      expect(plan("ok-1", bad)).toThrow(/id/i);
      expect(choose(bad, "ok-1")).toThrow(/id/i);
      expect(choose("ok-1", bad)).toThrow(/id/i);
    }
    for (const bad of ["", "not-a-token", `${token}x`, ` ${token}`, "C:\\work\\app", 42, null]) {
      expect(resume(bad, "claude")).toThrow(/token/i);
    }
    for (const bad of ["", "Claude", "../claude", "a b", 42, null, "x".repeat(33)]) {
      expect(resume(token, bad)).toThrow(/agent/i);
    }
    expect(handoffGateway.resumePlan).not.toHaveBeenCalled();
    expect(handoffGateway.chooseFolder).not.toHaveBeenCalled();
    expect(handoffGateway.resume).not.toHaveBeenCalled();
  });

  it("reads and writes the native clipboard, rejecting non-string writes", async () => {
    const { handlers, clipboard } = setup();

    await expect(handlers.get("clipboard:read-text")!({})).resolves.toBe("clipboard text");
    await handlers.get("clipboard:write-text")!({}, "selected output");
    await expect(handlers.get("clipboard:write-text")!({}, { text: "injected" })).rejects.toThrow(/clipboard text/i);

    expect(clipboard.readText).toHaveBeenCalledOnce();
    expect(clipboard.writeText).toHaveBeenCalledWith("selected output");
  });

  it("delegates the custom title bar's window actions, rejecting an unknown zoom action", async () => {
    const { handlers, windowControls } = setup();

    await handlers.get("window:minimize")!({});
    await handlers.get("window:toggle-maximize")!({});
    await handlers.get("window:close")!({});
    await handlers.get("window:toggle-full-screen")!({});
    await handlers.get("window:toggle-dev-tools")!({});
    await handlers.get("window:reload")!({});
    await handlers.get("window:zoom")!({}, "in");
    await handlers.get("app:quit")!({});

    expect(handlers.get("window:state")!({})).toEqual({ maximized: true, fullScreen: false });
    expect(() => handlers.get("window:zoom")!({}, "fit")).toThrow(/zoom action/i);

    expect(windowControls.minimize).toHaveBeenCalledOnce();
    expect(windowControls.toggleMaximize).toHaveBeenCalledOnce();
    expect(windowControls.close).toHaveBeenCalledOnce();
    expect(windowControls.toggleFullScreen).toHaveBeenCalledOnce();
    expect(windowControls.toggleDevTools).toHaveBeenCalledOnce();
    expect(windowControls.reload).toHaveBeenCalledOnce();
    expect(windowControls.zoom).toHaveBeenCalledExactlyOnceWith("in");
    expect(windowControls.quit).toHaveBeenCalledOnce();
  });

  it("marks a selected terminal seen after persisting selection", async () => {
    const onSessionSelected = vi.fn();
    const { handlers } = setup({ onSessionSelected });

    await handlers.get("terminals:select")!({}, "project-1", "session-1");

    expect(onSessionSelected).toHaveBeenCalledWith("session-1");
  });

  it("tells main that the host user opened a session only on a selection, not on pane exposure", async () => {
    const onSessionOpened = vi.fn();
    const { handlers } = setup({ onSessionOpened });

    await handlers.get("terminals:set-visible-sessions")!({}, ["session-1", "session-2"]);
    expect(onSessionOpened).not.toHaveBeenCalled();

    await handlers.get("terminals:select")!({}, "project-1", null);
    expect(onSessionOpened).not.toHaveBeenCalled();

    await handlers.get("terminals:select")!({}, "project-1", "session-1");
    expect(onSessionOpened).toHaveBeenCalledExactlyOnceWith("session-1");
  });

  it("answers the renderer's unread state request from the attention tracker", async () => {
    const { handlers } = setup();

    expect(await handlers.get("attention:state")!({})).toEqual({ "session-1": "input" });
  });

  it("persists the grid panes and marks every pane session seen", async () => {
    const onSessionSelected = vi.fn();
    const { handlers, coordinator } = setup({ onSessionSelected });

    await handlers.get("terminals:set-visible-sessions")!({}, ["session-1", "session-2"]);

    expect(coordinator.setVisibleSessions).toHaveBeenCalledWith(["session-1", "session-2"]);
    expect(onSessionSelected).toHaveBeenCalledWith("session-1");
    expect(onSessionSelected).toHaveBeenCalledWith("session-2");

    await handlers.get("terminals:set-visible-sessions")!({}, []);
    expect(coordinator.setVisibleSessions).toHaveBeenCalledWith([]);

    await expect(handlers.get("terminals:set-visible-sessions")!({}, ["ok", 42])).rejects.toThrow(/invalid/i);
    await expect(handlers.get("terminals:set-visible-sessions")!({}, "session-1")).rejects.toThrow(/invalid/i);
  });

  it("validates PR annotation shape before forwarding it to main services", async () => {
    const { handlers, githubGateway } = setup();
    const input = {
      headSha: "a".repeat(40), path: "src/a.ts", side: "RIGHT", line: 12,
      lineText: "const value = 1;", body: "이 부분을 고쳐 주세요",
    };

    await handlers.get("github:upsert-annotation")!({}, "project-1", "origin", 7, input);
    expect(githubGateway.upsertAnnotation).toHaveBeenCalledWith("project-1", "origin", 7, input);
    expect(() => handlers.get("github:upsert-annotation")!({}, "project-1", "origin", 7, { ...input, side: "MIDDLE" }))
      .toThrow(/side/i);
    expect(() => handlers.get("github:upsert-annotation")!({}, "project-1", "origin", 7, { ...input, line: 0 }))
      .toThrow(/line/i);
    expect(() => handlers.get("github:upsert-annotation")!({}, "project-1", "origin", 7, { ...input, executable: "pwsh" }))
      .toThrow(/unknown fields/i);
  });

  it("uses the main-process folder chooser for manual project registration", async () => {
    const { handlers, projectService, project } = setup();

    const result = await handlers.get("projects:add-folder")!({});

    expect(projectService.registerManualFolder).toHaveBeenCalledWith("C:\\Work", path.basename("C:\\Work"));
    expect(result).toEqual({ project, worktreeId: null });
  });

  it("relinks a folder through the dialog, starting beside its old root", async () => {
    const { handlers, projectService, project, chooseDirectory } = setup();

    const result = await handlers.get("projects:relink")!({}, project.id);

    // A moved folder is usually a sibling of where it was — start the picker there, not at the
    // OS default, so relinking reads like GitHub Desktop's "Locate".
    expect(chooseDirectory).toHaveBeenCalledWith(path.dirname(project.rootPath));
    expect(projectService.relinkProject).toHaveBeenCalledWith(project.id, "C:\\Work");
    expect(result).toEqual(project);

    chooseDirectory.mockResolvedValueOnce(null);
    await expect(handlers.get("projects:relink")!({}, project.id)).resolves.toBeNull();
    expect(projectService.relinkProject).toHaveBeenCalledTimes(1);
  });

  it("rejects renderer attempts to inject a terminal executable or cwd", async () => {
    const { handlers, coordinator } = setup();

    await expect(
      handlers.get("terminals:create")!({}, {
        projectId: "project-1",
        kind: "codex",
        cols: 80,
        rows: 24,
        executable: "cmd.exe",
      }),
    ).rejects.toThrow(/unknown fields/i);
    expect(coordinator.create).not.toHaveBeenCalled();
  });

  it("keeps the restored selection when the sidebar starts a session in the background", async () => {
    const { handlers, coordinator } = setup();
    const input = { projectId: "project-1", kind: "codex", cols: 80, rows: 24 };

    await handlers.get("terminals:create")!({}, { ...input, background: true });
    expect(coordinator.create).toHaveBeenLastCalledWith(
      { ...input, background: true },
      { updateSelection: false },
    );

    // Every other launcher still takes the user to the session, so it stays the one that reopens.
    await handlers.get("terminals:create")!({}, input);
    expect(coordinator.create).toHaveBeenLastCalledWith(input, { updateSelection: true });

    await expect(handlers.get("terminals:create")!({}, { ...input, background: "yes" }))
      .rejects.toThrow(/background/i);
  });

  it("rejects unknown project metadata fields", async () => {
    const { handlers, projectService } = setup();

    await expect(
      handlers.get("projects:update")!({}, "project-1", { displayName: "Work", rootPath: "D:\\Injected" }),
    ).rejects.toThrow(/unknown fields/i);
    expect(projectService.updateProjectMetadata).not.toHaveBeenCalled();
  });

  it("accepts a tracks patch alongside the existing metadata fields", async () => {
    const { handlers, projectService } = setup();
    const tracks = [{ id: "track-1", title: "Launch", items: [{ id: "item-1", text: "Write tests", done: false }] }];

    await handlers.get("projects:update")!({}, "project-1", { memo: "notes", tracks });

    expect(projectService.updateProjectMetadata).toHaveBeenCalledWith("project-1", { memo: "notes", tracks });
  });

  it("annotates project snapshots with missing root ids without changing registry projects", async () => {
    const { handlers, projectService, project } = setup();

    const listed = await handlers.get("projects:list")!({});

    expect(listed).toMatchObject({ missingRootProjectIds: [project.id] });
    expect(projectService.findMissingProjectRoots).toHaveBeenCalledOnce();
    expect((listed as { registry: { projects: Record<string, unknown> } }).registry.projects[project.id]).not.toHaveProperty(
      "rootMissing",
    );
  });

  it("tears a folder's sessions down before unregistering the folder itself", async () => {
    const { handlers, coordinator, projectService, calls, project } = setup();

    const snapshot = await handlers.get("projects:remove")!({}, project.id);

    expect(coordinator.removeProjectSessions).toHaveBeenCalledWith(project.id);
    expect(projectService.removeProject).toHaveBeenCalledWith(project.id);
    expect(calls).toEqual(["removeProjectSessions", "removeProject", "removeProjectReferences"]);
    expect(snapshot).toMatchObject({ missingRootProjectIds: [project.id] });
  });

  it("delegates work project operations to the work project service", async () => {
    const { handlers, workProjectService, workProjectRegistry } = setup();

    await expect(handlers.get("work-projects:list")!({})).resolves.toEqual(workProjectRegistry);
    await handlers.get("work-projects:create")!({}, { name: "과제", category: "정부지원과제" });
    expect(workProjectService.createWorkProject).toHaveBeenCalledWith({ name: "과제", category: "정부지원과제" });
    await handlers.get("work-projects:update")!({}, "wp-1", { memo: "메모" });
    expect(workProjectService.updateWorkProjectMetadata).toHaveBeenCalledWith("wp-1", { memo: "메모" });
    await handlers.get("work-projects:remove")!({}, "wp-1");
    expect(workProjectService.removeWorkProject).toHaveBeenCalledWith("wp-1");
    await handlers.get("work-projects:add-member")!({}, "wp-1", "project-1", "repo");
    expect(workProjectService.addMember).toHaveBeenCalledWith("wp-1", "project-1", "repo");
    await handlers.get("work-projects:remove-member")!({}, "wp-1", "project-1");
    expect(workProjectService.removeMember).toHaveBeenCalledWith("wp-1", "project-1");
    await handlers.get("work-projects:reorder")!({}, ["wp-1"]);
    expect(workProjectService.reorderWorkProjects).toHaveBeenCalledWith(["wp-1"]);

    await expect(handlers.get("work-projects:create")!({}, { name: "" })).rejects.toThrow(/name/i);
    await expect(handlers.get("work-projects:update")!({}, "wp-1", { teamsPath: "C:\\x" })).rejects.toThrow(/unknown fields/);
    // The Notion links were removed in v1.67; neither their shape nor the older single url passes through.
    await expect(handlers.get("work-projects:update")!({}, "wp-1", { notionLinks: [] })).rejects.toThrow(/unknown fields/);
    await expect(handlers.get("work-projects:update")!({}, "wp-1", { notionUrl: "https://x" })).rejects.toThrow(/unknown fields/);
    await expect(handlers.get("work-projects:add-member")!({}, "wp-1", "project-1", "teams")).rejects.toThrow(/role/i);
  });

  it("registers a member folder through the dialog, docs picker starting at the teams root", async () => {
    const { handlers, workProjectService, projectService, project, chooseDirectory } = setup();

    const result = await handlers.get("work-projects:add-member-folder")!({}, "wp-1", "docs");

    expect(chooseDirectory).toHaveBeenCalledWith("C:\\Users\\PC\\Teams");
    expect(projectService.registerManualFolder).toHaveBeenCalledWith("C:\\Work", path.basename("C:\\Work"));
    expect(workProjectService.addMember).toHaveBeenCalledWith("wp-1", project.id, "docs");
    expect(result).toMatchObject({ project });

    chooseDirectory.mockResolvedValueOnce(null);
    await expect(handlers.get("work-projects:add-member-folder")!({}, "wp-1", "repo")).resolves.toBeNull();
  });

  it("registers a workspace root through the dialog and syncs the work projects in the same round trip", async () => {
    const { handlers, workspaceGateway, workspaceSnapshot, workProjectRegistry, chooseDirectory } = setup();

    const result = await handlers.get("workspace:add")!({});
    expect(chooseDirectory).toHaveBeenCalledWith();
    expect(workspaceGateway.addRoot).toHaveBeenCalledWith("C:\\Work");
    // 등록 직후 곧바로 맞춘다 — 사이드바가 한 번의 왕복으로 제 모습을 갖춘다.
    expect(workspaceGateway.sync).toHaveBeenCalled();
    expect(result).toEqual({ workspace: workspaceSnapshot, workProjects: workProjectRegistry });

    chooseDirectory.mockResolvedValueOnce(null);
    await expect(handlers.get("workspace:add")!({})).resolves.toBeNull();
  });

  it("lists, removes and re-syncs workspace roots", async () => {
    const { handlers, workspaceGateway, workspaceSnapshot, workProjectRegistry } = setup();

    await expect(handlers.get("workspace:list")!({})).resolves.toBe(workspaceSnapshot);

    await expect(handlers.get("workspace:remove")!({}, "C:\\ws")).resolves.toEqual({
      workspace: workspaceSnapshot,
      workProjects: workProjectRegistry,
    });
    expect(workspaceGateway.removeRoot).toHaveBeenCalledWith("C:\\ws");
    // 자유 경로가 아니라 문자열이라는 것만 확인한다 — 등록 여부는 레지스트리가 답할 일이다.
    await expect(handlers.get("workspace:remove")!({}, "")).rejects.toThrow(/non-empty string/);

    await expect(handlers.get("workspace:sync")!({})).resolves.toEqual({
      workspace: workspaceSnapshot,
      workProjects: workProjectRegistry,
    });
  });

  it("stores and clears the teams sync root through the main-process dialog", async () => {
    const { handlers, workProjectService, chooseDirectory } = setup();

    await handlers.get("work-projects:choose-teams-root")!({});
    expect(chooseDirectory).toHaveBeenCalledWith();
    expect(workProjectService.setTeamsSyncRoot).toHaveBeenCalledWith("C:\\Work");

    await handlers.get("work-projects:clear-teams-root")!({});
    expect(workProjectService.setTeamsSyncRoot).toHaveBeenCalledWith(null);

    chooseDirectory.mockResolvedValueOnce(null);
    await expect(handlers.get("work-projects:choose-teams-root")!({})).resolves.toBeNull();
  });

  it("syncs a work project's repos with force from the button and reads the last record without network", async () => {
    const { handlers, repoSync } = setup();

    await handlers.get("work-projects:sync-repos")!({}, "wp-1");
    expect(repoSync.sync).toHaveBeenCalledWith("wp-1", { force: true });
    await handlers.get("work-projects:last-repo-sync")!({}, "wp-1");
    expect(repoSync.last).toHaveBeenCalledWith("wp-1");

    await expect(handlers.get("work-projects:sync-repos")!({}, "")).rejects.toThrow(/Work project id/);
    await expect(handlers.get("work-projects:last-repo-sync")!({}, 3)).rejects.toThrow(/Work project id/);
  });

  it("reads project tags from the gateway and forwards a validated set, rejecting bad input", async () => {
    const { handlers, projectTagsGateway, projectTagsRegistry } = setup();

    await expect(handlers.get("project-tags:list")!({})).resolves.toBe(projectTagsRegistry);
    expect(projectTagsGateway.list).toHaveBeenCalledOnce();

    await expect(handlers.get("project-tags:set")!({}, "wp", ["a"])).resolves.toBe(projectTagsRegistry);
    expect(projectTagsGateway.set).toHaveBeenCalledWith("wp", ["a"]);

    // 빈 문자열은 여기서 거부하지 않는다 — normalizeTags가 지운다.
    await handlers.get("project-tags:set")!({}, "wp", [""]);
    expect(projectTagsGateway.set).toHaveBeenCalledWith("wp", [""]);

    await expect(handlers.get("project-tags:set")!({}, "wp", "not-an-array")).rejects.toThrow(/array/i);
    await expect(handlers.get("project-tags:set")!({}, "wp", [1])).rejects.toThrow(/string/i);
  });

  it("picks a reference folder without storing it and reveals only registered ones", async () => {
    const { handlers, workProjectService, workProjectRegistry, projectActions, chooseDirectory } = setup();
    const localFolders = [{ label: "자료", path: "D:\\Work\\자료" }];

    // The dialog handler stores nothing: the row rides in on the ordinary metadata patch.
    await handlers.get("work-projects:update")!({}, "wp-1", { localFolders });
    expect(workProjectService.updateWorkProjectMetadata).toHaveBeenCalledWith("wp-1", { localFolders });
    await expect(handlers.get("work-projects:choose-local-folder")!({})).resolves.toBe("C:\\Work");
    chooseDirectory.mockResolvedValueOnce(null);
    await expect(handlers.get("work-projects:choose-local-folder")!({})).resolves.toBeNull();

    Object.assign(workProjectRegistry.workProjects, { "wp-1": { localFolders } });
    await handlers.get("work-projects:reveal-local-folder")!({}, "wp-1", "D:\\Work\\자료");
    expect(projectActions.reveal).toHaveBeenCalledWith("D:\\Work\\자료");

    // A path the renderer made up never reaches the shell, and neither does an unknown work project.
    await expect(
      handlers.get("work-projects:reveal-local-folder")!({}, "wp-1", "C:\\Windows\\System32"),
    ).rejects.toThrow(/not registered/);
    await expect(
      handlers.get("work-projects:reveal-local-folder")!({}, "wp-2", "D:\\Work\\자료"),
    ).rejects.toThrow(/not found/);
    expect(projectActions.reveal).toHaveBeenCalledTimes(1);
  });

  it("leaves the folder registered when its sessions cannot be torn down", async () => {
    const { handlers, coordinator, projectService, project } = setup();
    coordinator.removeProjectSessions.mockRejectedValueOnce(new Error("pty is stuck"));

    await expect(handlers.get("projects:remove")!({}, project.id)).rejects.toThrow(/pty is stuck/);
    expect(projectService.removeProject).not.toHaveBeenCalled();
  });

  it("resolves folder actions from the registry so the renderer never supplies a path", async () => {
    const { handlers, projectActions, project } = setup();

    await handlers.get("projects:reveal")!({}, project.id);
    await handlers.get("projects:open-editor")!({}, project.id);
    await handlers.get("projects:open-github")!({}, project.id);
    const gitStatus = await handlers.get("projects:git-status")!({}, project.id);

    expect(projectActions.reveal).toHaveBeenCalledWith(project.rootPath);
    expect(projectActions.openInEditor).toHaveBeenCalledWith(project.rootPath);
    expect(projectActions.openOnGitHub).toHaveBeenCalledWith(project.rootPath);
    expect(projectActions.gitStatus).toHaveBeenCalledWith(project.rootPath);
    expect(gitStatus).toEqual({ isRepo: true, branch: "main", changedFileCount: 0 });
    await expect(handlers.get("projects:reveal")!({}, "unknown-project")).rejects.toThrow(/not found/i);
  });

  it("accepts a session name or a null that clears it, and rejects anything else", async () => {
    const { handlers, coordinator } = setup();

    await expect(handlers.get("terminals:rename")!({}, "session-1", { evil: true })).rejects.toThrow(/string or null/i);
    await expect(handlers.get("terminals:rename")!({}, "session-1", "x".repeat(121))).rejects.toThrow(/too long/i);
    expect(coordinator.rename).not.toHaveBeenCalled();

    await handlers.get("terminals:rename")!({}, "session-1", "레지스트리 분리");
    await handlers.get("terminals:rename")!({}, "session-1", null);

    expect(coordinator.rename).toHaveBeenNthCalledWith(1, "session-1", "레지스트리 분리");
    expect(coordinator.rename).toHaveBeenNthCalledWith(2, "session-1", null);
  });

  it("passes a follow-up mark through and rejects any other shape", async () => {
    const { handlers, coordinator } = setup();
    const call = handlers.get("terminals:set-follow-up")!;

    await call({}, { sessionId: "session-1", followUp: "continue" });
    await call({}, { sessionId: "session-1", followUp: null });
    expect(coordinator.setFollowUp).toHaveBeenNthCalledWith(1, "session-1", "continue");
    expect(coordinator.setFollowUp).toHaveBeenNthCalledWith(2, "session-1", null);

    await expect(call({}, { sessionId: "session-1", followUp: "later" })).rejects.toThrow(/continue, done or null/);
    await expect(call({}, { sessionId: "", followUp: null })).rejects.toThrow(/non-empty/);
    await expect(call({}, { sessionId: "s", followUp: null, extra: 1 })).rejects.toThrow(/unknown fields/);
    await expect(call({}, "session-1")).rejects.toThrow(/must be an object/);
    expect(coordinator.setFollowUp).toHaveBeenCalledTimes(2);
  });

  it("synchronizes worktrees against the current project registry", async () => {
    const { handlers, worktrees, project } = setup();
    await handlers.get("worktrees:sync")!({});
    expect(worktrees.sync).toHaveBeenCalledWith([project]);
  });

  /** 워크트리는 에이전트나 git이 만든 것을 보여 줄 뿐이라, 렌더러에는 만들거나 지우는 길이 없다. */
  it("exposes worktrees to the renderer for viewing only", () => {
    const { handlers } = setup();
    expect([...handlers.keys()].filter((channel) => channel.startsWith("worktree")).sort()).toEqual([
      "worktrees:git-diff", "worktrees:git-status", "worktrees:list", "worktrees:open-editor", "worktrees:reveal", "worktrees:sync",
    ]);
  });

  it("validates refresh session ids and uses the side-effect-free coordinator attach", async () => {
    const { handlers, coordinator } = setup();
    coordinator.attach.mockResolvedValueOnce({ replay: "latest", sequence: 4 });

    expect(() => handlers.get("terminals:refresh")!({}, "")).toThrow(/session id/i);
    await expect(handlers.get("terminals:refresh")!({}, "session-1")).resolves.toEqual({
      replay: "latest",
      sequence: 4,
    });

    expect(coordinator.attach).toHaveBeenCalledWith("session-1");
    expect(coordinator.attachForRenderer).not.toHaveBeenCalled();
  });

  /**
   * The size is what a lazily resumed session's process is spawned at, so it has to survive the trip
   * across the boundary as numbers — and a renderer with nothing to measure yet must still be able to
   * attach, leaving the coordinator to pick the fallback.
   */
  it("carries the attaching pane's size, and attaches without one when the renderer omits it", async () => {
    const { handlers, coordinator } = setup();
    const attach = handlers.get("terminals:attach")!;

    await attach({}, "session-1", 214, 51);
    expect(coordinator.attachForRenderer).toHaveBeenCalledWith("session-1", { cols: 214, rows: 51 });

    await attach({}, "session-1");
    expect(coordinator.attachForRenderer).toHaveBeenLastCalledWith("session-1", undefined);

    expect(() => attach({}, "")).toThrow(/session id/i);
    expect(() => attach({}, "session-1", "214", 51)).toThrow(/columns/i);
  });

  it("only accepts the maintenance commands the main process knows about", async () => {
    const { handlers, coordinator } = setup();

    await expect(
      handlers.get("terminals:create-tool")!({}, { tool: "rm -rf /", cols: 80, rows: 24 }),
    ).rejects.toThrow(/tool command is invalid/i);
    await expect(
      handlers.get("terminals:create-tool")!({}, { tool: "claude-update", cols: 80, rows: 24, command: "evil" }),
    ).rejects.toThrow(/unknown fields/i);
    expect(coordinator.createTool).not.toHaveBeenCalled();

    await handlers.get("terminals:create-tool")!({}, { tool: "codex-update", cols: 80, rows: 24 });
    expect(coordinator.createTool).toHaveBeenCalledWith({ tool: "codex-update", cols: 80, rows: 24 });
  });

  it("restores the registry backup and returns a fresh annotated snapshot", async () => {
    const { handlers, restoreRegistryBackup, project } = setup();

    const result = await handlers.get("projects:restore-backup")!({});

    expect(restoreRegistryBackup).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ missingRootProjectIds: [project.id], writable: true });
  });

  it("exposes the persisted selection through a read-only terminal state channel", async () => {
    const { handlers, coordinator, project } = setup();

    await expect(handlers.get("terminals:state")!({})).resolves.toMatchObject({
      state: { selectedProjectId: project.id, selectedSessionId: null },
    });
    expect(coordinator.state).toHaveBeenCalledOnce();
  });

  it("reads and writes settings, validating patches before delegating", async () => {
    const { handlers, settingsGateway } = setup();

    expect(handlers.get("settings:get")!({})).toEqual(DEFAULT_SETTINGS);

    await handlers.get("settings:update")!({}, {
      terminal: { fontSize: 16 },
      keybindings: { "view.quick-open": null },
    });
    expect(settingsGateway.update).toHaveBeenCalledWith({
      terminal: { fontSize: 16 },
      keybindings: { "view.quick-open": null },
    });
  });

  it("passes a projects patch through unchanged", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("settings:update")!({}, {
      projects: { categories: [{ name: "업무", color: 1 }], defaultCategory: "업무" },
    });
    expect(settingsGateway.update).toHaveBeenCalledWith({
      projects: { categories: [{ name: "업무", color: 1 }], defaultCategory: "업무" },
    });
  });

  it("구분 코드와 PC 루트 패치는 모양이 맞을 때만 통과한다", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("settings:update")!({}, {
      projects: { categories: [{ name: "연구개발", color: 3, code: "R" }, { name: "기타", color: 5 }] },
      pcRoots: { drive: " G:\\내 드라이브 ", dev: null },
    });
    expect(settingsGateway.update).toHaveBeenCalledWith({
      projects: { categories: [{ name: "연구개발", color: 3, code: "R" }, { name: "기타", color: 5 }] },
      pcRoots: { drive: "G:\\내 드라이브", dev: null },
    });
    expect(() =>
      handlers.get("settings:update")!({}, { projects: { categories: [{ name: "x", color: 1, code: "r" }] } }),
    ).toThrow(/uppercase/);
    expect(() => handlers.get("settings:update")!({}, { pcRoots: { onedrive: "C:\\x" } })).toThrow(/unknown fields/);
    expect(() => handlers.get("settings:update")!({}, { pcRoots: { dev: "  " } })).toThrow(/pcRoots.dev/);
  });

  it("rejects a bad handoff patch over IPC", async () => {
    const { handlers, settingsGateway } = setup();
    const send = (handoff: unknown) => () => handlers.get("settings:update")!({}, { handoff });

    expect(send({ pcName: "a".repeat(41) })).toThrow(/handoff.pcName/);
    expect(send({ pcName: "a\u0007b" })).toThrow(/handoff.pcName/);
    expect(send({ pcName: 3 })).toThrow(/handoff.pcName/);
    expect(send({ turnRecord: "yes" })).toThrow(/handoff.turnRecord/);
    expect(send({ publish: 1 })).toThrow(/handoff.publish/);
    expect(send({ extra: true })).toThrow(/unknown/);
    expect(send("x")).toThrow(/Settings handoff/);

    await handlers.get("settings:update")!({}, { handoff: { pcName: null } });
    await handlers.get("settings:update")!({}, { handoff: { pcName: "집", turnRecord: false, publish: true } });
    await handlers.get("settings:update")!({}, { handoff: { pcName: "  " } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ handoff: { pcName: null } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ handoff: { pcName: "집", turnRecord: false, publish: true } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ handoff: { pcName: "  " } });

    expect(send({ excludedWorkProjects: "w1" })).toThrow(/handoff.excludedWorkProjects/);
    expect(send({ excludedWorkProjects: [3] })).toThrow(/handoff.excludedWorkProjects/);
    expect(send({ excludedWorkProjects: [""] })).toThrow(/handoff.excludedWorkProjects/);
    expect(send({ excludedWorkProjects: ["x".repeat(65)] })).toThrow(/handoff.excludedWorkProjects/);
    expect(send({ excludedWorkProjects: Array.from({ length: 501 }, (_, i) => `w${i}`) })).toThrow(
      /handoff.excludedWorkProjects/,
    );
    await handlers.get("settings:update")!({}, { handoff: { excludedWorkProjects: ["w1", "w2"] } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ handoff: { excludedWorkProjects: ["w1", "w2"] } });
  });

  it("폴더 템플릿 패치는 id·이름·경로가 맞을 때만 통과한다", async () => {
    const { handlers, settingsGateway } = setup();
    const templates = [{ id: "minimal", name: "최소", folders: ["01_문서", "02_발표자료/회의록"] }];

    await handlers.get("settings:update")!({}, {
      projects: { categories: [{ name: "연구개발", color: 3, code: "R", templateId: "minimal" }], folderTemplates: templates },
    });
    expect(settingsGateway.update).toHaveBeenCalledWith({
      projects: { categories: [{ name: "연구개발", color: 3, code: "R", templateId: "minimal" }], folderTemplates: templates },
    });
    const patch = (folderTemplates: unknown) => () =>
      handlers.get("settings:update")!({}, { projects: { folderTemplates } });
    expect(patch([{ id: "a b", name: "x", folders: [] }])).toThrow();
    expect(patch([{ id: "a", name: "", folders: [] }])).toThrow();
    expect(patch([{ id: "a", name: "x", folders: ["../밖"] }])).toThrow();
    expect(patch([{ id: "a", name: "x", folders: [], extra: 1 }])).toThrow(/unknown/);
  });

  it("rejects unknown fields, out-of-range values, and mistyped settings patches", () => {
    const { handlers, settingsGateway } = setup();

    expect(() => handlers.get("settings:update")!({}, { theme: "dark" })).toThrow(/Settings patch/);
    expect(() => handlers.get("settings:update")!({}, { terminal: { fontSize: 4 } })).toThrow(/fontSize/);
    expect(() => handlers.get("settings:update")!({}, { terminal: { fontSize: 40 } })).toThrow(/fontSize/);
    expect(() => handlers.get("settings:update")!({}, { terminal: { scrollback: 100 } })).toThrow(/scrollback/);
    expect(() => handlers.get("settings:update")!({}, { language: "jp" })).toThrow(/language/);
    expect(() => handlers.get("settings:update")!({}, { keybindings: { "view.quick-open": 5 } })).toThrow(/keybinding/i);
    expect(() => handlers.get("settings:update")!({}, { notifications: { statuses: { finished: true } } })).toThrow(
      /notification statuses/i,
    );
    expect(settingsGateway.update).not.toHaveBeenCalled();
  });

  it("routes desktop resize and input through the size arbiter", async () => {
    const { handlers, sizesGateway, humanInput } = setup();
    await handlers.get("terminals:resize")!({}, "s1", 120, 40);
    expect(sizesGateway.desktopResize).toHaveBeenCalledWith("s1", 120, 40);
    await handlers.get("terminals:repaint")!({}, "s1");
    expect(sizesGateway.desktopRepaint).toHaveBeenCalledWith("s1");
    expect(() => handlers.get("terminals:repaint")!({}, "")).toThrow("Session id");
    await handlers.get("terminals:write")!({}, "s1", "x");
    expect(sizesGateway.desktopInput).toHaveBeenCalledWith("s1");
    expect(humanInput.note).toHaveBeenCalledWith("s1", "x");
  });

  it.each(["\x1b[I", "\x1b[O", "\x1b[O\x1b[I", ""])("forwards %j without counting focus as human input", async (data) => {
    const { handlers, sizesGateway, humanInput, coordinator } = setup();
    await handlers.get("terminals:write")!({}, "s1", data);
    expect(coordinator.write).toHaveBeenCalledWith("s1", data);
    expect(sizesGateway.desktopInput).not.toHaveBeenCalled();
    expect(humanInput.note).not.toHaveBeenCalled();
  });

  it("does not reclaim a device's size for the desktop terminal's automatic replies", async () => {
    const { handlers, sizesGateway, humanInput, coordinator } = setup();
    await handlers.get("terminals:write")!({}, "s1", "\x1b[?1;2c");
    expect(coordinator.write).toHaveBeenCalledWith("s1", "\x1b[?1;2c");
    expect(sizesGateway.desktopInput).not.toHaveBeenCalled();
    expect(humanInput.note).not.toHaveBeenCalled();
  });

  it("counts input mixed with a focus report as human input", async () => {
    const { handlers, sizesGateway, humanInput } = setup();
    await handlers.get("terminals:write")!({}, "s1", "\x1b[Ihello");
    expect(sizesGateway.desktopInput).toHaveBeenCalledWith("s1");
    expect(humanInput.note).toHaveBeenCalled();
  });

  it("tells the desktop which sessions a device sizes and takes one back on request", async () => {
    const { handlers, sizesGateway } = setup();
    expect(await handlers.get("terminals:size-owners")!({})).toEqual([{ sessionId: "s2", deviceName: "내 폰" }]);
    await handlers.get("terminals:reclaim-size")!({}, "s2");
    expect(sizesGateway.desktopInput).toHaveBeenCalledWith("s2");
    expect(() => handlers.get("terminals:reclaim-size")!({}, "")).toThrow();
  });

  it("exposes remote access status, pairing, and device revocation", async () => {
    const { handlers, remoteGateway } = setup();
    expect(await handlers.get("remote:status")!({})).toMatchObject({ state: "off" });
    expect(await handlers.get("remote:issue-pairing-code")!({})).toMatchObject({ code: "ABCD-EFGH" });
    await handlers.get("remote:revoke-device")!({}, "d1");
    expect(remoteGateway.revokeDevice).toHaveBeenCalledWith("d1");
    expect(() => handlers.get("remote:revoke-device")!({}, "")).toThrow(/Device id/);
    await handlers.get("remote:set-device-role")!({}, "d1", "view");
    expect(remoteGateway.setDeviceRole).toHaveBeenCalledWith("d1", "view");
    for (const role of ["admin", "", undefined]) {
      expect(() => handlers.get("remote:set-device-role")!({}, "d1", role)).toThrow(/Device role/);
    }
  });

  it("publishes the host mirror and rejects malformed snapshots", async () => {
    const { handlers, remoteGateway } = setup();
    const mirror = { theme: "light", labels: { s1: "claude-2" } };
    await handlers.get("remote:publish-mirror")!({}, mirror);
    expect(remoteGateway.publishMirror).toHaveBeenCalledWith(mirror);
    await handlers.get("remote:publish-mirror")!({}, {});
    expect(remoteGateway.publishMirror).toHaveBeenLastCalledWith({});
    for (const malformed of [null, [], "x", { theme: "blue" }, { labels: [] }, { labels: { s1: 1 } }, { tree: [] }]) {
      expect(() => handlers.get("remote:publish-mirror")!({}, malformed)).toThrow();
    }
  });

  it("validates remote host requests", async () => {
    const { handlers, remoteHostsGateway } = setup();
    expect(await handlers.get("remote-hosts:list")!({})).toEqual([]);
    await handlers.get("remote-hosts:add")!({}, { address: "100.64.0.9:47821", code: "ABCD-EFGH", extra: 1 });
    expect(remoteHostsGateway.add).toHaveBeenLastCalledWith({ address: "100.64.0.9:47821", code: "ABCD-EFGH" });
    await handlers.get("remote-hosts:add")!({}, { uri: "mcw://pair?host=h&code=c&fp=f" });
    expect(remoteHostsGateway.add).toHaveBeenLastCalledWith({ uri: "mcw://pair?host=h&code=c&fp=f" });
    await expect(handlers.get("remote-hosts:add")!({}, { address: "100.64.0.9:47821" })).rejects.toThrow(/Pairing code/);
    await expect(handlers.get("remote-hosts:add")!({}, "nope")).rejects.toThrow(/Remote host/);
    await handlers.get("remote-hosts:open")!({}, "h1");
    expect(remoteHostsGateway.open).toHaveBeenCalledWith("h1");
    await handlers.get("remote-hosts:remove")!({}, "h1");
    expect(remoteHostsGateway.remove).toHaveBeenCalledWith("h1");
    expect(() => handlers.get("remote-hosts:remove")!({}, "")).toThrow(/Host id/);
  });

  it("validates a host's notification switch", async () => {
    const { handlers, remoteHostsGateway } = setup();
    await handlers.get("remote-hosts:set-notify")!({}, "h1", false);
    expect(remoteHostsGateway.setNotify).toHaveBeenCalledWith("h1", false);
    expect(() => handlers.get("remote-hosts:set-notify")!({}, "h1", "no")).toThrow(/Host notify/);
    expect(() => handlers.get("remote-hosts:set-notify")!({}, "", true)).toThrow(/Host id/);
  });

  it("rejects requests that do not come from the main window", async () => {
    const { handlers } = setup({ isTrustedSender: (event) => (event as { trusted?: boolean }).trusted === true });
    expect(await handlers.get("remote:status")!({ trusted: true })).toMatchObject({ state: "off" });
    expect(() => handlers.get("remote:status")!({})).toThrow(/Untrusted sender/);
  });

  it("validates the remote settings patch", async () => {
    const { handlers, settingsGateway } = setup();
    await handlers.get("settings:update")!({}, { remote: { enabled: true, port: 50000 } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ remote: { enabled: true, port: 50000 } });
    expect(() => handlers.get("settings:update")!({}, { remote: { port: 80 } })).toThrow(/port/);
    expect(() => handlers.get("settings:update")!({}, { remote: { host: "0.0.0.0" } })).toThrow(/Settings remote/);
  });

  it("accepts a theme and rejects an unknown one", async () => {
    const { handlers, settingsGateway } = setup();
    await handlers.get("settings:update")!({}, { appearance: { theme: "light" } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ appearance: { theme: "light" } });
    expect(() => handlers.get("settings:update")!({}, { appearance: { theme: "sepia" } })).toThrow(/theme/);
  });

  it("accepts turning the Claude Code theme sync off and rejects a non-boolean", async () => {
    const { handlers, settingsGateway } = setup();
    await handlers.get("settings:update")!({}, { appearance: { claudeTheme: false } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ appearance: { claudeTheme: false } });
    expect(() => handlers.get("settings:update")!({}, { appearance: { claudeTheme: "off" } })).toThrow(/claudeTheme/);
  });

  it("accepts a summon shortcut with a modifier and rejects a bare key", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("settings:update")!({}, { general: { summonShortcut: "Ctrl+Alt+M" } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { summonShortcut: "Ctrl+Alt+M" } });
    await handlers.get("settings:update")!({}, { general: { summonShortcut: null } });
    expect(() => handlers.get("settings:update")!({}, { general: { summonShortcut: "M" } })).toThrow(/summonShortcut/);
    expect(() => handlers.get("settings:update")!({}, { general: { summonShortcut: "Shift+M" } })).toThrow(/summonShortcut/);
    await handlers.get("settings:update")!({}, { general: { taskbarProgress: false } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { taskbarProgress: false } });
    expect(() => handlers.get("settings:update")!({}, { general: { taskbarProgress: "off" } })).toThrow(/taskbarProgress/);
    await handlers.get("settings:update")!({}, { general: { repoSyncOnSessionStart: false } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { repoSyncOnSessionStart: false } });
    expect(() => handlers.get("settings:update")!({}, { general: { repoSyncOnSessionStart: "off" } })).toThrow(
      /repoSyncOnSessionStart/,
    );
  });

  it("accepts the Linear toggles and rejects non-booleans", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("settings:update")!({}, { general: { linearBrief: false, linearRecordReminder: true } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { linearBrief: false, linearRecordReminder: true } });

    expect(() => handlers.get("settings:update")!({}, { general: { linearBrief: "no" } })).toThrow(/linearBrief/);
    expect(() => handlers.get("settings:update")!({}, { general: { linearRecordReminder: 1 } })).toThrow(/linearRecordReminder/);
  });

  it("accepts the Duet watch toggle and interval, and rejects bad values", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("settings:update")!({}, { general: { duetWatch: false, duetWatchMinutes: 15 } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ general: { duetWatch: false, duetWatchMinutes: 15 } });

    expect(() => handlers.get("settings:update")!({}, { general: { duetWatch: "on" } })).toThrow(/duetWatch/);
    expect(() => handlers.get("settings:update")!({}, { general: { duetWatchMinutes: 0 } })).toThrow(/duetWatchMinutes/);
    expect(() => handlers.get("settings:update")!({}, { general: { duetWatchMinutes: 61 } })).toThrow(/duetWatchMinutes/);
    expect(() => handlers.get("settings:update")!({}, { general: { duetWatchMinutes: 2.5 } })).toThrow(/duetWatchMinutes/);
  });

  it("accepts quiet hours and a snooze, and rejects malformed ones", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("settings:update")!({}, {
      notifications: { quietHours: { enabled: true, start: "22:30", end: "07:00" }, snoozedUntil: null },
    });
    expect(settingsGateway.update).toHaveBeenCalledWith({
      notifications: { quietHours: { enabled: true, start: "22:30", end: "07:00" }, snoozedUntil: null },
    });

    expect(() =>
      handlers.get("settings:update")!({}, { notifications: { quietHours: { start: "7:00" } } }),
    ).toThrow(/quietHours/);
    expect(() => handlers.get("settings:update")!({}, { notifications: { snoozedUntil: "soon" } })).toThrow(
      /snoozedUntil/,
    );
  });

  it("exports a session's scrollback through a save dialog under a file-safe name", async () => {
    const { handlers, coordinator, saveTextFile } = setup();

    await expect(handlers.get("terminals:export-log")!({}, "session-1", "Claude: 리뷰/수정?")).resolves.toBe(
      "C:\\Downloads\\out.txt",
    );
    expect(coordinator.logText).toHaveBeenCalledWith("session-1");
    expect(saveTextFile).toHaveBeenCalledWith(expect.stringMatching(/^Claude- 리뷰-수정-\d{8}-\d{4}\.txt$/), "log of session-1");
  });

  it("opens a session's own working folder, resolved from its id", async () => {
    const { handlers, coordinator, projectActions } = setup();
    coordinator.list.mockReturnValue([{ id: "session-1", cwd: "C:\\Work\\packages\\api" }] as never);

    await handlers.get("terminals:reveal")!({}, "session-1");
    expect(projectActions.reveal).toHaveBeenCalledWith("C:\\Work\\packages\\api");

    await expect(handlers.get("terminals:reveal")!({}, "session-missing")).rejects.toThrow(/Unknown terminal session/);
    expect(projectActions.reveal).toHaveBeenCalledTimes(1);
  });

  it("saves the 파일 tab's settings instead of rejecting them as unknown fields", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("settings:update")!({}, { files: { defaultOpenWith: "in-app", openWith: { pdf: "os", ts: "vscode" }, unsupportedOpensWithOs: false } });
    expect(settingsGateway.update).toHaveBeenCalledWith({
      files: { defaultOpenWith: "in-app", openWith: { pdf: "os", ts: "vscode" }, unsupportedOpensWithOs: false },
    });
    expect(() => handlers.get("settings:update")!({}, { files: { defaultOpenWith: "browser" } })).toThrow(/defaultOpenWith/);
    expect(() => handlers.get("settings:update")!({}, { files: { openWith: { ".pdf": "os" } } })).toThrow(/openWith/);
    expect(() => handlers.get("settings:update")!({}, { files: { openWith: { pdf: "browser" } } })).toThrow(/openWith/);
  });

  it("saves fan-out templates and rejects malformed ones", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("settings:update")!({}, { fanOut: { templates: [{ name: "테스트", text: "npm test" }] } });
    expect(settingsGateway.update).toHaveBeenCalledWith({ fanOut: { templates: [{ name: "테스트", text: "npm test" }] } });
    expect(() => handlers.get("settings:update")!({}, { fanOut: { templates: [{ name: "", text: "x" }] } })).toThrow(
      /templates\[0\]\.name/,
    );
  });

  it("rejects invalid projects patches", () => {
    const { handlers, settingsGateway } = setup();

    expect(() =>
      handlers.get("settings:update")!({}, { projects: { categories: [{ name: "업무", color: 9 }] } }),
    ).toThrow(/color/i);
    expect(() =>
      handlers.get("settings:update")!({}, { projects: { categories: [{ name: "", color: 1 }] } }),
    ).toThrow(/name/i);
    expect(() =>
      handlers.get("settings:update")!(
        {},
        { projects: { categories: [{ name: "업무", color: 1, icon: "star" }] } },
      ),
    ).toThrow(/unknown fields/i);
    expect(() => handlers.get("settings:update")!({}, { projects: { theme: 1 } })).toThrow(/unknown fields/i);
    expect(() => handlers.get("settings:update")!({}, { projects: { categories: "업무" } })).toThrow(
      /categories.*array/i,
    );
    expect(settingsGateway.update).not.toHaveBeenCalled();
  });

  it("has no notion channels any more", () => {
    const { handlers } = setup();
    expect([...handlers.keys()].filter((channel) => channel.startsWith("notion:"))).toEqual([]);
  });

  it("delegates linear key channels, trims the key and never echoes it back", async () => {
    const { handlers, linearGateway } = setup();

    await expect(handlers.get("linear:status")!({})).resolves.toEqual({ configured: true, encryptionAvailable: true, lastError: null });

    const saved = await handlers.get("linear:set-key")!({}, "  lin_api_supersecret  ");
    expect(linearGateway.setKey).toHaveBeenCalledWith("lin_api_supersecret");
    expect(JSON.stringify(saved)).not.toContain("lin_api_supersecret");

    await expect(handlers.get("linear:clear-key")!({})).resolves.toMatchObject({ configured: false });
    await expect(handlers.get("linear:set-key")!({}, "  ")).rejects.toThrow(/Linear key/);
  });

  it("validates the folder ids the flow view asks Linear about", async () => {
    const { handlers, linearGateway } = setup();

    await expect(handlers.get("linear:flow-summary")!({}, ["a", "b"])).resolves.toMatchObject({ configured: true });
    expect(linearGateway.flowSummary).toHaveBeenCalledWith(["a", "b"]);

    expect(() => handlers.get("linear:flow-summary")!({}, "a")).toThrow(/Project ids must be an array/);
    expect(() => handlers.get("linear:flow-summary")!({}, ["a", ""])).toThrow(/Project ids\[1\]/);
    expect(() => handlers.get("linear:flow-summary")!({}, Array.from({ length: 65 }, (_, index) => `p${index}`))).toThrow(/at most 64/);
  });

  it("serves the current updater state so a late renderer does not miss the first check", async () => {
    const { handlers, updater } = setup();

    expect(handlers.get("app:version")!({})).toBe("1.0.0");
    expect(handlers.get("updater:status")!({})).toEqual({ state: "downloaded", version: "1.1.0" });
    expect(updater.status).toHaveBeenCalledOnce();
  });

  it("routes update checks, installs, and the manual releases fallback to the updater", async () => {
    const { handlers, updater } = setup();

    await handlers.get("updater:check")!({});
    await handlers.get("updater:install")!({});
    await handlers.get("app:open-releases")!({});
    await handlers.get("app:open-repository")!({});

    expect(updater.check).toHaveBeenCalledOnce();
    expect(updater.install).toHaveBeenCalledOnce();
    expect(updater.openReleases).toHaveBeenCalledOnce();
    expect(updater.openRepository).toHaveBeenCalledOnce();
  });

  it("resolves a project file explorer target to its rootPath, never trusting a renderer-supplied path", async () => {
    const { handlers, workspaceFiles, project } = setup();

    await handlers.get("workspace-files:list-directory")!({}, { kind: "project", id: project.id }, "src");
    await handlers.get("workspace-files:read-file")!({}, { kind: "project", id: project.id }, "readme.md");
    await handlers.get("workspace-files:write-file")!({}, { kind: "project", id: project.id }, "readme.md", "hi");
    await handlers.get("workspace-files:open-entry")!({}, { kind: "project", id: project.id }, "tool.exe", { confirmedRun: true });
    await handlers.get("workspace-files:changed-paths")!({}, { kind: "project", id: project.id });
    await handlers.get("workspace-files:clear-changes")!({}, { kind: "project", id: project.id });

    expect(workspaceFiles.listDirectory).toHaveBeenCalledWith(project.rootPath, "src");
    expect(workspaceFiles.readFile).toHaveBeenCalledWith(project.rootPath, "readme.md");
    expect(workspaceFiles.writeFile).toHaveBeenCalledWith(project.rootPath, "readme.md", "hi");
    expect(workspaceFiles.openEntry).toHaveBeenCalledWith(project.rootPath, "tool.exe", { confirmedRun: true });
    expect(workspaceFiles.changedPaths).toHaveBeenCalledWith(project.rootPath);
    expect(workspaceFiles.clearChanges).toHaveBeenCalledWith(project.rootPath);
  });

  it("opens a file in the editor at a validated position, and resolves terminal paths by session", async () => {
    const { handlers, workspaceFiles, project } = setup();
    const target = { kind: "project", id: project.id };

    await handlers.get("workspace-files:open-in-editor")!({}, target, "src/a.ts", { line: 4, column: 2 });
    await handlers.get("workspace-files:open-in-editor")!({}, target, "src/a.ts");
    expect(workspaceFiles.openInEditor).toHaveBeenCalledWith(project.rootPath, "src/a.ts", { line: 4, column: 2 });
    expect(workspaceFiles.openInEditor).toHaveBeenLastCalledWith(project.rootPath, "src/a.ts", undefined);
    await expect(handlers.get("workspace-files:open-in-editor")!({}, target, "a.ts", { line: 0, column: 1 })).rejects.toThrow(
      /1-based/,
    );

    await handlers.get("workspace-files:resolve-terminal-path")!({}, "session-1", "src/a.ts:12");
    expect(workspaceFiles.resolveTerminalPath).toHaveBeenCalledWith("session-1", "src/a.ts:12");
    await expect(handlers.get("workspace-files:resolve-terminal-path")!({}, "session-1", "")).rejects.toThrow(/non-empty/);
  });

  it("resolves a worktree file explorer target to its path", async () => {
    const { handlers, workspaceFiles, worktree } = setup();

    await handlers.get("workspace-files:list-directory")!({}, { kind: "worktree", id: worktree.id }, "");

    expect(workspaceFiles.listDirectory).toHaveBeenCalledWith(worktree.path, "");
  });

  it("rejects a file explorer target with an unknown kind or an injected field", async () => {
    const { handlers, workspaceFiles } = setup();

    await expect(
      handlers.get("workspace-files:list-directory")!({}, { kind: "project", id: "project-1", extra: true }, ""),
    ).rejects.toThrow(/unknown fields/i);
    await expect(
      handlers.get("workspace-files:list-directory")!({}, { kind: "session", id: "project-1" }, ""),
    ).rejects.toThrow(/'project' or 'worktree'/);
    expect(workspaceFiles.listDirectory).not.toHaveBeenCalled();
  });

  it("rejects file content that is not a string", async () => {
    const { handlers, workspaceFiles, project } = setup();

    await expect(
      handlers.get("workspace-files:write-file")!({}, { kind: "project", id: project.id }, "readme.md", { evil: true }),
    ).rejects.toThrow(/must be a string/i);
    expect(workspaceFiles.writeFile).not.toHaveBeenCalled();
  });

  it("routes html preview open through the target's rootPath with validated bounds", async () => {
    const { handlers, htmlPreviewGateway, project } = setup();
    const bounds = { x: 1, y: 2, width: 300, height: 400 };

    await handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "site/index.html", bounds);
    await handlers.get("html-preview:set-bounds")!({}, "panel-1", bounds);
    await handlers.get("html-preview:reload")!({}, "panel-1");
    await handlers.get("html-preview:close")!({}, "panel-1");

    expect(htmlPreviewGateway.open).toHaveBeenCalledWith("panel-1", project.rootPath, "site/index.html", bounds);
    expect(htmlPreviewGateway.setBounds).toHaveBeenCalledWith("panel-1", bounds);
    expect(htmlPreviewGateway.reload).toHaveBeenCalledWith("panel-1");
    expect(htmlPreviewGateway.close).toHaveBeenCalledWith("panel-1");
  });

  it("rejects html preview bounds that are not finite numbers", async () => {
    const { handlers, htmlPreviewGateway, project } = setup();

    await expect(
      handlers.get("html-preview:open")!(
        {},
        "panel-1",
        { kind: "project", id: project.id },
        "index.html",
        { x: 0, y: 0, width: Number.NaN, height: 10 },
      ),
    ).rejects.toThrow(/finite number/);
    expect(htmlPreviewGateway.open).not.toHaveBeenCalled();
  });

  it("invalidates an open closed while target resolution is pending", async () => {
    const { handlers, htmlPreviewGateway, readRegistry, project } = setup();
    let release!: () => void;
    readRegistry.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ registry: { schemaVersion: 1, updatedAt: project.updatedAt, projects: { [project.id]: project } }, source: "primary", writable: true });
    }));
    const bounds = { x: 1, y: 2, width: 300, height: 400 };

    const opening = handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "index.html", bounds);
    await handlers.get("html-preview:close")!({}, "panel-1");
    release();
    await opening;

    expect(htmlPreviewGateway.open).not.toHaveBeenCalled();
    expect(htmlPreviewGateway.close).toHaveBeenCalledWith("panel-1");
  });

  it("uses the latest bounds when target resolution finishes", async () => {
    const { handlers, htmlPreviewGateway, readRegistry, project } = setup();
    let release!: () => void;
    readRegistry.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ registry: { schemaVersion: 1, updatedAt: project.updatedAt, projects: { [project.id]: project } }, source: "primary", writable: true });
    }));
    const first = { x: 1, y: 2, width: 300, height: 400 };
    const latest = { x: 5, y: 6, width: 700, height: 800 };

    const opening = handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "index.html", first);
    await handlers.get("html-preview:set-bounds")!({}, "panel-1", latest);
    release();
    await opening;

    expect(htmlPreviewGateway.open).toHaveBeenCalledWith("panel-1", project.rootPath, "index.html", latest);
  });

  it("invalidates the controller open before a superseding target finishes resolving", async () => {
    const { handlers, htmlPreviewGateway, readRegistry, project } = setup();
    const bounds = { x: 1, y: 2, width: 300, height: 400 };
    await handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "old.html", bounds);
    let release!: () => void;
    readRegistry.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ registry: { schemaVersion: 1, updatedAt: project.updatedAt, projects: { [project.id]: project } }, source: "primary", writable: true });
    }));

    const superseding = handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "new.html", bounds);

    expect(htmlPreviewGateway.close).toHaveBeenCalledTimes(2);
    expect(htmlPreviewGateway.open).toHaveBeenCalledTimes(1);
    release();
    await superseding;
    expect(htmlPreviewGateway.open).toHaveBeenLastCalledWith("panel-1", project.rootPath, "new.html", bounds);
  });

  it("ignores bounds sent after a view id is closed", async () => {
    const { handlers, htmlPreviewGateway, project } = setup();
    const bounds = { x: 1, y: 2, width: 300, height: 400 };
    await handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "index.html", bounds);
    await handlers.get("html-preview:close")!({}, "panel-1");
    htmlPreviewGateway.setBounds.mockClear();

    await handlers.get("html-preview:set-bounds")!({}, "panel-1", { ...bounds, x: 99 });

    expect(htmlPreviewGateway.setBounds).not.toHaveBeenCalled();
  });

  it("cleans request state when the controller open rejects", async () => {
    const { handlers, htmlPreviewGateway, project } = setup();
    const bounds = { x: 1, y: 2, width: 300, height: 400 };
    htmlPreviewGateway.open.mockRejectedValueOnce(new Error("path failed"));

    await expect(
      handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "index.html", bounds),
    ).rejects.toThrow("path failed");
    htmlPreviewGateway.setBounds.mockClear();
    await handlers.get("html-preview:set-bounds")!({}, "panel-1", { ...bounds, x: 99 });

    expect(htmlPreviewGateway.setBounds).not.toHaveBeenCalled();
  });

  it("does not let a stale controller rejection clear a newer open", async () => {
    const { handlers, htmlPreviewGateway, project } = setup();
    const bounds = { x: 1, y: 2, width: 300, height: 400 };
    let rejectOld!: (error: Error) => void;
    htmlPreviewGateway.open
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }))
      .mockResolvedValueOnce(undefined);
    const oldOpen = handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "old.html", bounds);
    await vi.waitFor(() => expect(htmlPreviewGateway.open).toHaveBeenCalledTimes(1));
    await handlers.get("html-preview:open")!({}, "panel-1", { kind: "project", id: project.id }, "new.html", bounds);

    rejectOld(new Error("old failed"));
    await expect(oldOpen).rejects.toThrow("old failed");
    htmlPreviewGateway.setBounds.mockClear();
    await handlers.get("html-preview:set-bounds")!({}, "panel-1", { ...bounds, x: 99 });

    expect(htmlPreviewGateway.setBounds).toHaveBeenCalledWith("panel-1", { ...bounds, x: 99 });
  });

  it("opens only http(s) URLs externally, rejecting other schemes", async () => {
    const { handlers, shellGateway } = setup();

    await handlers.get("shell:open-external")!({}, "https://example.com/readme");
    expect(shellGateway.openExternal).toHaveBeenCalledWith("https://example.com/readme");

    await expect(handlers.get("shell:open-external")!({}, "file:///etc/passwd")).rejects.toThrow(/http\(s\)/);
    await expect(handlers.get("shell:open-external")!({}, "javascript:alert(1)")).rejects.toThrow(/http\(s\)/);
    expect(shellGateway.openExternal).toHaveBeenCalledOnce();
  });
});

describe("PC 루트 · Google Drive IPC", () => {
  it("문서 폴더 선택기는 드라이브 루트에서, 레포 선택기는 dev 루트에서 시작한다", async () => {
    const { handlers, chooseDirectory, pcRootsInfo } = setup();
    pcRootsInfo.effective.drive = "G:\\내 드라이브";
    pcRootsInfo.effective.dev = "D:\\dev";
    pcRootsInfo.effective.data = "D:\\data";

    await handlers.get("work-projects:add-member-folder")!({}, "wp-1", "docs");
    expect(chooseDirectory).toHaveBeenLastCalledWith("G:\\내 드라이브");
    await handlers.get("work-projects:add-member-folder")!({}, "wp-1", "repo");
    expect(chooseDirectory).toHaveBeenLastCalledWith("D:\\dev");
    await handlers.get("work-projects:choose-local-folder")!({});
    expect(chooseDirectory).toHaveBeenLastCalledWith("D:\\data");
  });

  it("루트를 대화상자로 지정하고 null로 자동 탐지에 되돌리며, 모르는 키는 거부한다", async () => {
    const { handlers, settingsGateway, pcRootsGateway, chooseDirectory } = setup();

    await handlers.get("pc-roots:choose")!({}, "drive");
    expect(settingsGateway.update).toHaveBeenCalledWith({ pcRoots: { drive: "C:\\Work" } });
    await handlers.get("pc-roots:clear")!({}, "dev");
    expect(settingsGateway.update).toHaveBeenCalledWith({ pcRoots: { dev: null } });
    await handlers.get("pc-roots:redetect")!({});
    expect(pcRootsGateway.redetect).toHaveBeenCalledOnce();

    chooseDirectory.mockResolvedValueOnce(null);
    await expect(handlers.get("pc-roots:choose")!({}, "data")).resolves.toBeNull();
    await expect(handlers.get("pc-roots:choose")!({}, "onedrive")).rejects.toThrow(/key/);
  });

  it("문서 루트 종류는 알려진 id나 null(자동)만 저장한다", async () => {
    const { handlers, settingsGateway } = setup();

    await handlers.get("pc-roots:set-drive-kind")!({}, "nas");
    expect(settingsGateway.update).toHaveBeenCalledWith({ driveKind: "nas" });
    await handlers.get("pc-roots:set-drive-kind")!({}, null);
    expect(settingsGateway.update).toHaveBeenCalledWith({ driveKind: null });
    await expect(handlers.get("pc-roots:set-drive-kind")!({}, "ftp")).rejects.toThrow(/Drive kind/);
  });

  it("드라이브 루트 없이 폴더를 만들려 하면 이유를 말하고 멈춘다", async () => {
    const { handlers, workProjectRegistry, projectService } = setup();
    Object.assign(workProjectRegistry.workProjects, {
      "wp-1": { id: "wp-1", name: "R_바이브코딩", category: "연구개발", members: [] },
    });

    await expect(handlers.get("drive:create-folder")!({}, "wp-1", { templateId: null })).rejects.toThrow(/Google Drive/);
    await expect(handlers.get("drive:overview")!({})).resolves.toEqual({ root: null, available: false, folders: [] });
    expect(projectService.registerManualFolder).not.toHaveBeenCalled();
  });

  it("폴더 템플릿은 설정에 있는 id로만 고른다", async () => {
    const { handlers, workProjectRegistry } = setup();
    Object.assign(workProjectRegistry.workProjects, {
      "wp-1": { id: "wp-1", name: "R_바이브코딩", category: "연구개발", members: [] },
    });

    await expect(handlers.get("drive:create-folder")!({}, "wp-1", { templateId: "없는것" })).rejects.toThrow(
      /폴더 템플릿을 찾을 수 없습니다/,
    );
    await expect(handlers.get("drive:create-folder")!({}, "wp-1", { template: true })).rejects.toThrow(/unknown/);
  });

  it("제안 경로가 없는 문서 폴더는 드라이브로 옮기지 않는다", async () => {
    const { handlers, workProjectRegistry, projectService, project } = setup();
    Object.assign(workProjectRegistry.workProjects, {
      "wp-1": { id: "wp-1", name: "R_DOTORI", category: "연구개발", members: [{ projectId: project.id, role: "docs" }] },
    });

    await expect(handlers.get("drive:migrate-docs")!({}, "wp-1", project.id)).rejects.toThrow(/옮겨 갈 폴더/);
    expect(projectService.relinkProject).not.toHaveBeenCalled();
  });

  describe("Drive 이름에 맞추기", () => {
    let drive: string;

    beforeEach(async () => {
      drive = await mkdtemp(path.join(os.tmpdir(), "mcw-ipc-align-"));
      await mkdir(path.join(drive, "P_커리어"));
      await mkdir(path.join(drive, "D_도구"));
    });

    afterEach(async () => {
      await rm(drive, { recursive: true, force: true });
    });

    function alignSetup() {
      const context = setup();
      context.pcRootsInfo.effective.drive = drive;
      context.project.rootPath = path.join(drive, "S_커리어");
      context.project.displayName = "S_커리어";
      Object.assign(context.workProjectRegistry.workProjects, {
        "wp-1": {
          id: "wp-1",
          name: "S_커리어",
          category: "개인",
          members: [{ projectId: context.project.id, role: "docs" }],
        },
        "wp-2": { id: "wp-2", name: "R_도구", category: "연구", members: [] },
      });
      return context;
    }
    const categories = [
      { code: "P", name: "개인" },
      { code: "D", name: "회사" },
    ];
    const career = { workProjectId: "wp-1", folder: "P_커리어" };

    it("계획을 읽기만 하고, 직접 고른 폴더를 받아 다시 계산한다", async () => {
      const { handlers, settingsGateway, workProjectService, projectService } = alignSetup();

      await expect(handlers.get("drive:align-plan")!({}, { "wp-2": null })).resolves.toMatchObject({
        available: true,
        projects: [
          { workProjectId: "wp-1", folder: { name: "P_커리어" }, relinks: [{ to: path.join(drive, "P_커리어") }] },
          { workProjectId: "wp-2", folder: null },
        ],
      });
      await expect(Promise.resolve().then(() => handlers.get("drive:align-plan")!({}, { "wp-2": 3 }))).rejects.toThrow(
        /folder/,
      );
      expect(settingsGateway.update).not.toHaveBeenCalled();
      expect(workProjectService.updateWorkProjectMetadata).not.toHaveBeenCalled();
      expect(projectService.relinkProject).not.toHaveBeenCalled();
    });

    it("구분 설정, 업무 프로젝트, 폴더 경로, 표시 이름을 고른 것만 바꾼다", async () => {
      const { handlers, settingsGateway, workProjectService, projectService, project } = alignSetup();

      await handlers.get("drive:align")!({}, { projects: [career], categories, removeUnusedCategories: false });

      const saved = settingsGateway.update.mock.calls[0]![0] as AppSettingsPatch;
      expect(saved.projects?.categories?.slice(0, 2)).toMatchObject(categories);
      expect(workProjectService.updateWorkProjectMetadata.mock.calls).toEqual([["wp-1", { name: "P_커리어" }]]);
      expect(projectService.relinkProject.mock.calls).toEqual([[project.id, path.join(drive, "P_커리어")]]);
      expect(projectService.updateProjectMetadata.mock.calls).toEqual([[project.id, { displayName: "P_커리어" }]]);
    });

    it("모양이 틀린 요청은 아무것도 쓰기 전에 거부한다", async () => {
      const { handlers, settingsGateway, workProjectService } = alignSetup();
      const send = (request: unknown) => Promise.resolve().then(() => handlers.get("drive:align")!({}, request));
      const base = { projects: [career], categories, removeUnusedCategories: true };

      await expect(send({ ...base, root: "C:\\" })).rejects.toThrow(/unknown fields/);
      await expect(send({ ...base, projects: [career, career] })).rejects.toThrow(/twice/);
      await expect(send({ ...base, projects: [{ ...career, folder: "P_없음" }] })).rejects.toThrow(/P_없음/);
      await expect(send({ ...base, categories: [{ code: "pp", name: "개인" }] })).rejects.toThrow(/code/);
      await expect(send({ ...base, categories: [{ code: "P", name: "가".repeat(33) }] })).rejects.toThrow(/32/);
      await expect(
        send({ ...base, categories: [{ code: "P", name: "회사" }, { code: "D", name: " 회사 " }] }),
      ).rejects.toThrow(/구분 이름이 겹칩니다: 회사/);
      await expect(send({ ...base, removeUnusedCategories: "yes" })).rejects.toThrow(/boolean/);
      expect(settingsGateway.update).not.toHaveBeenCalled();
      expect(workProjectService.updateWorkProjectMetadata).not.toHaveBeenCalled();
    });
  });
});

describe("설정 프로필 IPC", () => {
  it("기본 경로·내보내기·미리보기·적용을 게이트웨이로 넘긴다 — 적용은 경로를 받지 않는다", async () => {
    const { handlers, profileGateway } = setup();
    expect(await handlers.get("profile:default-path")!({})).toContain("_config");
    await handlers.get("profile:export")!({});
    await handlers.get("profile:preview")!({});
    await handlers.get("profile:apply")!({}, "C:\Windows\evil.json");
    expect(profileGateway.exportProfile).toHaveBeenCalledOnce();
    expect(profileGateway.previewImport).toHaveBeenCalledOnce();
    expect(profileGateway.applyImport).toHaveBeenCalledWith();
  });
});


it("records prompt IPC sends once, retaining successful queue registration if recording fails", async () => {
  const h = setup();
  const result = await h.handlers.get("deliveries:send")!({}, "session-1", "request");
  expect(h.deliveries.enqueue).toHaveBeenCalledExactlyOnceWith({ to: "session-1", text: "request", raw: true });
  expect(h.board.recordDirect).toHaveBeenCalledExactlyOnceWith(result);
  h.board.recordDirect.mockRejectedValueOnce(new Error("disk full"));
  const next = await h.handlers.get("deliveries:send")!({}, "session-1", "request");
  expect(next).toMatchObject({ id: "d1", state: "held", recordingWarning: expect.stringContaining("disk full") });
  expect(h.deliveries.enqueue).toHaveBeenCalledTimes(2);
});

it("forwards deliveries:send-all with optional sessionId and rejects empty sessionId", async () => {
  const h = setup();
  await h.handlers.get("deliveries:send-all")!({});
  expect(h.deliveries.sendAllNow).toHaveBeenCalledWith(undefined);
  await h.handlers.get("deliveries:send-all")!({}, "session-1");
  expect(h.deliveries.sendAllNow).toHaveBeenCalledWith("session-1");
  expect(() => h.handlers.get("deliveries:send-all")!({}, "")).toThrow(/Session id/);
});

describe("session control", () => {
  const phone = { kind: "remote", deviceId: "phone" } as const;
  const sessions = (h: ReturnType<typeof setup>, ...list: Array<{ id: string; projectId?: string; status?: string }>) =>
    h.coordinator.list.mockReturnValue(list.map((session) => ({ projectId: "project-1", status: "working", ...session })) as never);
  const call = async (h: ReturnType<typeof setup>, channel: string, ...args: unknown[]) => h.handlers.get(channel)!({}, ...args);

  it("refuses typing while a phone controls the session", async () => {
    const h = setup();
    sessions(h, { id: "s" });
    h.control.input("s", phone);
    await expect(call(h, "terminals:write", "s", "a")).rejects.toThrow(CONTROL_REFUSED);
    expect(h.sizesGateway.desktopInput).not.toHaveBeenCalled();
    expect(h.humanInput.note).not.toHaveBeenCalled();
    expect(h.coordinator.write).not.toHaveBeenCalled();
  });

  it("lets the terminal's automatic replies through without moving control", async () => {
    const h = setup();
    sessions(h, { id: "s" });
    h.control.input("s", phone);
    await call(h, "terminals:write", "s", "\x1b[I");
    expect(h.coordinator.write).toHaveBeenCalledWith("s", "\x1b[I");
    expect(h.control.holder("s")).toEqual(phone);
  });

  it("takes free control by typing, but not on a session that has ended", async () => {
    const h = setup();
    sessions(h, { id: "s" }, { id: "done", status: "exited" });
    await call(h, "terminals:write", "s", "a");
    await call(h, "terminals:write", "done", "a");
    expect(h.control.entries()).toEqual([["s", { kind: "local" }]]);
  });

  it.each([
    ["terminals:stop", "stop", ["s"]],
    ["terminals:resume", "resume", [{ sessionId: "s", cols: 80, rows: 24 }]],
    ["terminals:remove", "remove", ["s"]],
    ["terminals:rename", "rename", ["s", "이름"]],
  ] as const)("runs %s only when nobody else controls the session", async (channel, method, args) => {
    const h = setup();
    sessions(h, { id: "s" });
    h.control.input("s", phone);
    await expect(call(h, channel, ...args)).rejects.toThrow(CONTROL_REFUSED);
    expect(h.coordinator[method]).not.toHaveBeenCalled();
    h.control.forget("s");
    await call(h, channel, ...args);
    expect(h.coordinator[method]).toHaveBeenCalledTimes(1);
    expect(h.control.holder("s")).toBeNull();
  });

  it("removes nothing of a folder while a phone controls one of its sessions", async () => {
    const h = setup();
    sessions(h, { id: "a" }, { id: "b" }, { id: "other", projectId: "project-2" });
    h.control.input("b", phone);
    await expect(call(h, "projects:remove", "project-1")).rejects.toThrow(CONTROL_REFUSED);
    expect(h.coordinator.removeProjectSessions).not.toHaveBeenCalled();
    h.control.forget("b");
    h.control.input("other", phone);
    await call(h, "projects:remove", "project-1");
    expect(h.coordinator.removeProjectSessions).toHaveBeenCalledWith("project-1");
  });

  it("claims control first and the size after it", async () => {
    const h = setup();
    sessions(h, { id: "s" });
    h.control.input("s", phone);
    h.sizesGateway.desktopInput.mockImplementationOnce(async () => {
      expect(h.control.holder("s")).toEqual({ kind: "local" });
      throw new Error("resize failed");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await call(h, "terminals:claim-control", "s");
    logged.mockRestore();
    expect(h.sizesGateway.desktopInput).toHaveBeenCalledWith("s");
    expect(h.control.holder("s")).toEqual({ kind: "local" });
  });

  it("does not claim a session that is missing or has ended", async () => {
    const h = setup();
    sessions(h, { id: "done", status: "exited" });
    await expect(call(h, "terminals:claim-control", "none")).rejects.toThrow();
    await expect(call(h, "terminals:claim-control", "done")).rejects.toThrow();
    expect(h.control.entries()).toEqual([]);
  });

  it("lists who controls what", async () => {
    const h = setup();
    h.control.input("s", phone);
    expect(await call(h, "terminals:controls")).toEqual([{ sessionId: "s", holder: { kind: "remote", deviceId: "phone", name: "내 폰" } }]);
  });
});
