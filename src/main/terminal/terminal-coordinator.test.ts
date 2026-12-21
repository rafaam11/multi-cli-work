// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SharedProject } from "../../shared/project-types";
import { sizeMarker } from "../../shared/terminal-replay";
import type {
  TerminalAttachment,
  TerminalEvent,
  TerminalLaunchSpec,
  TerminalSession,
  TerminalWorkerEvent,
} from "../../shared/terminal-types";
import { appendSessionLog, readAppState, readSessionLog } from "../state/app-state";
import type { BuiltinAgentId } from "../../shared/agent-types";
import { BUILTIN_AGENTS } from "../agents/builtin-agents";
import { SessionMarksStore } from "../state/session-marks";
import type { SessionFollowUp } from "../../shared/follow-up";
import { TerminalCoordinator, type SessionMarksGateway, type TerminalWorkerGateway } from "./terminal-coordinator";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-coordinator-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

/** Polls a condition that only real I/O can advance — a microtask flush would run ahead of it. */
async function until(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

class FakeWorker implements TerminalWorkerGateway {
  readonly create = vi.fn(async (spec: TerminalLaunchSpec): Promise<TerminalSession> => ({
    id: spec.sessionId,
    projectId: spec.projectId,
    tool: spec.tool,
    kind: spec.kind,
    // The worker echoes the spec; titles are main's business and are merged in by the coordinator.
    cwd: spec.cwd,
    providerConversationId: spec.providerConversationId ?? null,
    status: "starting",
    pid: 123,
    createdAt: spec.createdAt,
    updatedAt: spec.createdAt,
    exitCode: null,
  }));
  readonly attach = vi.fn(async (sessionId: string): Promise<TerminalAttachment> => {
    throw new Error(`not running: ${sessionId}`);
  });
  readonly write = vi.fn(async () => undefined);
  readonly resize = vi.fn(async () => undefined);
  readonly stop = vi.fn(async () => undefined);
  readonly release = vi.fn(async (_id: string, _generation?: string, _force?: boolean) => undefined);
  private listener: (event: TerminalWorkerEvent) => void = () => undefined;
  private exitListener: (code: number) => void = () => undefined;

  onEvent(listener: (event: TerminalWorkerEvent) => void): () => void {
    this.listener = listener;
    return () => undefined;
  }

  onExit(listener: (code: number) => void): () => void {
    this.exitListener = listener;
    return () => undefined;
  }

  emit(event: TerminalWorkerEvent): void {
    this.listener(event);
  }

  emitWorkerExit(code: number): void {
    this.exitListener(code);
  }
}

const project: SharedProject = {
  id: "project-1",
  rootPath: "C:\\Work",
  displayName: "Work",
  sources: ["manual"],
  providerRefs: { claude: [], codex: [] },
  status: null,
  memo: "",
  tracks: [],
  hidden: false,
  order: null,
  createdAt: "2026-07-11T00:00:00.000Z",
  updatedAt: "2026-07-11T00:00:00.000Z",
};

async function coordinator(
  root: string,
  worker = new FakeWorker(),
  _codexSessions?: {
    snapshot(cwd: string): Promise<ReadonlySet<string>>;
    waitForNew(cwd: string, knownIds: ReadonlySet<string>, signal?: AbortSignal): Promise<string | null>;
  },
  appendLog?: (logDir: string, sessionId: string, data: string, maxBytes: number, trimSlackBytes?: number) => Promise<void>,
  statusDir?: string,
  hasProviderConversation?: (conversationId: string) => Promise<boolean>,
  getLaunchProfile?: (agentId: string, id?: string | null) => Promise<import("../../shared/launch-profile").LaunchProfile | null>,
  extra: {
    marks?: SessionMarksGateway;
    now?: () => string;
    findConversation?: import("./terminal-coordinator").TerminalCoordinatorOptions["findConversation"];
    extraLaunchEnv?: import("./terminal-coordinator").TerminalCoordinatorOptions["extraLaunchEnv"];
  } = {},
) {
  const onCodexStatus = vi.fn();
  const instance = new TerminalCoordinator({
    onCodexStatus,
    ...(extra.marks ? { marks: extra.marks } : {}),
    ...(extra.findConversation ? { findConversation: extra.findConversation, titlePollMs: 10 } : {}),
    ...(extra.extraLaunchEnv ? { extraLaunchEnv: extra.extraLaunchEnv } : {}),
    getLaunchProfile,
    ...(hasProviderConversation
      ? { hasProviderConversation: (_session, _agent, conversationId) => hasProviderConversation(conversationId) }
      : {}),
    worker,
    statePath: path.join(root, "state.json"),
    logDir: path.join(root, "logs"),
    claudeSettingsPath: path.join(root, "claude-settings.json"),
    getProject: async (id) => (id === project.id ? project : null),
    getExecutables: async () => ({
      agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd", agy: "agy.exe", "claude-rc": "claude.exe" },
      vscode: "code.cmd",
    }),
    getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
    toolSessionCwd: () => "C:\\Users\\me",
    env: { SYSTEMROOT: "C:\\Windows" },
    idFactory: () => "session-1",
    now: extra.now ?? (() => "2026-07-11T01:00:00.000Z"),
    appendLog,
    logFlushMs: 60_000,
    statusDir,
  });
  await instance.initialize();
  return { instance, worker, onCodexStatus };
}

function memoryMarks(initial: Record<string, SessionFollowUp> = {}) {
  const marks = { ...initial };
  return {
    marks,
    load: vi.fn(async (known: ReadonlySet<string>) => Object.fromEntries(Object.entries(marks).filter(([id]) => known.has(id)))),
    set: vi.fn(async (id: string, followUp: SessionFollowUp | null) => { if (followUp) marks[id] = followUp; else delete marks[id]; }),
  };
}

describe("TerminalCoordinator", () => {
  it("resolves a new-session profile once and does not override the saved conversation when resuming", async () => {
    const getProfile = vi.fn(async () => ({ id: "p", name: "Profile", agentId: "claude" as const, model: "sonnet", effort: "medium" }));
    const { instance, worker } = await coordinator(await tempRoot(), new FakeWorker(), undefined, undefined, undefined, undefined, getProfile);
    await instance.create({ projectId: project.id, kind: "claude", cols: 80, rows: 24, launchProfileId: "p" });
    expect(getProfile).toHaveBeenCalledWith("claude", "p");
    expect(worker.create.mock.calls[0][0].args).toContain("--model=sonnet");
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 }); await instance.flush();
    await instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(getProfile).toHaveBeenCalledTimes(1);
    expect(worker.create.mock.calls[1][0].args).not.toContain("--model=sonnet");
    expect(worker.create.mock.calls[1][0].args).toContain("--resume");
    await instance.flush();
  });
  it("forks Claude into a distinct process and adopts only the child's hook ID", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: project.id, kind: "claude", cols: 80, rows: 24 });
    instance.applyProviderStatus("session-1", "awaiting-input"); await instance.flush();
    const child = await instance.fork({ sourceSessionId: "session-1", name: "Branch", cols: 90, rows: 30 });
    expect(child.id).not.toBe("session-1"); expect(child.providerConversationId).toBeNull();
    const spec = worker.create.mock.calls[1][0];
    expect(spec.args).toContain("--fork-session");
    instance.applyProviderStatus({ sessionId: child.id, provider: "claude", generation: spec.generation, event: "SessionStart", at: "2026-07-11T02:00:00Z", status: "idle", providerConversationId: "child-conversation" });
    await instance.flush();
    expect(instance.list().find(session => session.id === child.id)?.providerConversationId).toBe("child-conversation");
    expect(instance.list().find(session => session.id === "session-1")?.providerConversationId).toBe("session-1");
  });
  it("retains failed exit logs and releases only after a durable retry", async () => {
    const root = await tempRoot();
    let fail = true;
    const append = vi.fn(async (...args: Parameters<typeof appendSessionLog>) => {
      if (fail) throw new Error("disk full");
      await appendSessionLog(...args);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { instance, worker } = await coordinator(root, new FakeWorker(), undefined, append);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    worker.emit({ type: "data", sessionId: "session-1", data: "preserve me", sequence: 1 });
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await expect(instance.flush()).rejects.toThrow("disk full");
    expect(worker.release).not.toHaveBeenCalled();
    fail = false;
    await instance.flush();
    expect(await readSessionLog(path.join(root, "logs"), "session-1", 1024)).toBe("preserve me");
    expect(worker.release).toHaveBeenCalledWith("session-1", expect.any(String), false);
    error.mockRestore();
  });

  it("releases explicit removals and rejects old-generation exit events after resume", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    const generation = worker.create.mock.calls[0][0].generation;
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0, generation });
    await instance.flush();
    await instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 99, generation });
    await instance.flush();
    expect(instance.list()[0].status).toBe("starting");
    await instance.remove("session-1");
    expect(worker.release).toHaveBeenLastCalledWith("session-1", worker.create.mock.calls[1][0].generation, true);
  });

  it("announces a removed session to its listeners, and nothing for an unknown one", async () => {
    const root = await tempRoot();
    const { instance } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    const events: TerminalEvent[] = [];
    instance.onEvent((event) => events.push(event));
    await instance.remove("session-1");
    expect(events.at(-1)).toEqual({ type: "removed", sessionId: "session-1" });
    events.length = 0;
    await instance.remove("session-unknown");
    expect(events).toEqual([]);
  });

  it("keeps failed in-flight chunks ahead of newly received output without timer retry loops", async () => {
    const root = await tempRoot();
    const gate = deferred<void>();
    let fail = true;
    const append = vi.fn(async (...args: Parameters<typeof appendSessionLog>) => {
      if (fail) { await gate.promise; throw new Error("disk unavailable"); }
      await appendSessionLog(...args);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { instance, worker } = await coordinator(root, new FakeWorker(), undefined, append);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    vi.useFakeTimers();
    try {
      worker.emit({ type: "data", sessionId: "session-1", data: "first", sequence: 1 });
      await vi.advanceTimersByTimeAsync(60_000);
      worker.emit({ type: "data", sessionId: "session-1", data: "second", sequence: 2 });
      await vi.advanceTimersByTimeAsync(60_000);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(append).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); error.mockRestore(); }
    fail = false;
    await instance.flush();
    expect(await readSessionLog(path.join(root, "logs"), "session-1", 1024)).toBe("firstsecond");
  });

  it("does not allow resume to replace an exited replay while persistence is failing", async () => {
    const root = await tempRoot();
    let fail = true;
    const append = vi.fn(async (...args: Parameters<typeof appendSessionLog>) => {
      if (fail) throw new Error("disk full");
      await appendSessionLog(...args);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { instance, worker } = await coordinator(root, new FakeWorker(), undefined, append);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    worker.emit({ type: "data", sessionId: "session-1", data: "old output", sequence: 1 });
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await expect(instance.flush()).rejects.toThrow("disk full");
    await expect(instance.resume({ sessionId: "session-1", cols: 80, rows: 24 })).rejects.toThrow("disk full");
    expect(worker.create).toHaveBeenCalledTimes(1);
    fail = false;
    await instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(await readSessionLog(path.join(root, "logs"), "session-1", 1024)).toBe("old output");
    error.mockRestore();
  });

  it("drains the tail and releases naturally when both output timers fired during a slow append", async () => {
    const root = await tempRoot();
    const gate = deferred<void>();
    const append = vi.fn(async (...args: Parameters<typeof appendSessionLog>) => {
      await gate.promise;
      await appendSessionLog(...args);
    });
    const { instance, worker } = await coordinator(root, new FakeWorker(), undefined, append);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    vi.useFakeTimers();
    try {
      worker.emit({ type: "data", sessionId: "session-1", data: "first", sequence: 1 });
      await vi.advanceTimersByTimeAsync(60_000);
      worker.emit({ type: "data", sessionId: "session-1", data: "tail", sequence: 2 });
      await vi.advanceTimersByTimeAsync(60_000);
    } finally { vi.useRealTimers(); }
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await until(() => instance.list()[0].status === "exited", "exit event");
    gate.resolve();
    await until(() => worker.release.mock.calls.length > 0, "natural release after final log append");
    expect(await readSessionLog(path.join(root, "logs"), "session-1", 1024)).toBe("firsttail");
  });

  it("keeps explicit removal retryable when releasing a live worker fails", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    worker.release.mockRejectedValueOnce(new Error("worker busy"));
    await expect(instance.remove("session-1")).rejects.toThrow("worker busy");
    expect(instance.list()).toHaveLength(1);
    expect((await instance.state()).state.sessions["session-1"]).toBeDefined();
    await instance.remove("session-1");
    expect(instance.list()).toHaveLength(0);
    expect((await instance.state()).state.sessions["session-1"]).toBeUndefined();
  });
  it("resolves project and provider data in main before creating a worker session", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);

    const session = await instance.create({ projectId: "project-1", kind: "claude", cols: 90, rows: 30 });

    expect(worker.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        cwd: "C:\\Work",
        executable: "claude.exe",
        args: [
          "--session-id",
          "session-1",
          "--settings",
          path.join(root, "claude-settings.json"),
          "--dangerously-skip-permissions",
        ],
        env: expect.objectContaining({ MULTI_CLI_WORK_SESSION_ID: "session-1" }),
      }),
    );
    expect(session).toMatchObject({ id: "session-1", providerConversationId: "session-1" });
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].providerConversationId).toBe("session-1");
  });

  it("forwards the work-project brief path in the session environment when the folder has one", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    const getWorkProjectBrief = vi.fn(async (projectId: string) =>
      projectId === project.id ? path.join(root, "project-briefs", "wp-1.md") : null,
    );
    const instance = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async (id) => (id === project.id ? project : null),
      getWorkProjectBrief,
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: "code.cmd",
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: { SYSTEMROOT: "C:\\Windows" },
      idFactory: () => "session-1",
      now: () => "2026-07-11T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await instance.initialize();

    await instance.create({ projectId: "project-1", kind: "claude", cols: 90, rows: 30 });

    expect(getWorkProjectBrief).toHaveBeenCalledWith(project.id, { sessionId: "session-1", agentId: "claude" });
    expect(worker.create).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({
          MULTI_CLI_WORK_PROJECT_BRIEF: path.join(root, "project-briefs", "wp-1.md"),
        }),
      }),
    );
  });

  it("launches without the brief variable when the folder is 미분류 or the brief fails", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    const instance = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async (id) => (id === project.id ? project : null),
      getWorkProjectBrief: async () => {
        throw new Error("registry unreadable");
      },
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: "code.cmd",
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: { SYSTEMROOT: "C:\\Windows" },
      idFactory: () => "session-1",
      now: () => "2026-07-11T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await instance.initialize();

    await instance.create({ projectId: "project-1", kind: "claude", cols: 90, rows: 30 });

    const spec = worker.create.mock.calls[0][0];
    expect(spec.env).not.toHaveProperty("MULTI_CLI_WORK_PROJECT_BRIEF");
  });

  it("runs a maintenance session in the home directory with no folder attached", async () => {
    const root = await tempRoot();
    const getProject = vi.fn(async () => project);
    const worker = new FakeWorker();
    const instance = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject,
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: null,
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: {},
      idFactory: () => "session-tool",
      now: () => "2026-07-11T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await instance.initialize();

    const session = await instance.createTool({ tool: "claude-update", cols: 80, rows: 24 });

    expect(getProject).not.toHaveBeenCalled();
    expect(worker.create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: null,
        tool: "claude-update",
        kind: "powershell",
        cwd: "C:\\Users\\me",
        executable: "powershell.exe",
        args: ["-NoLogo", "-NoExit", "-Command", "claude update"],
      }),
    );
    expect(session).toMatchObject({ projectId: null, tool: "claude-update" });

    // Resuming re-runs the update instead of falling back to a bare shell.
    worker.emit({ type: "exit", sessionId: "session-tool", exitCode: 0 });
    await instance.flush();
    await instance.resume({ sessionId: "session-tool", cols: 80, rows: 24 });

    expect(getProject).not.toHaveBeenCalled();
    expect(worker.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ args: ["-NoLogo", "-NoExit", "-Command", "claude update"], cwd: "C:\\Users\\me" }),
    );
  });

  it("picks up the provider's title, persists it, and tells the renderer", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    let providerTitle: string | null = null;
    const events: TerminalEvent[] = [];
    const instance = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async () => project,
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: null,
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      readTitle: async () => providerTitle,
      env: {},
      idFactory: () => "session-1",
      now: () => "2026-07-11T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await instance.initialize();
    instance.onEvent((event) => events.push(event));
    const created = await instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    expect(created.title).toBeNull();

    // Nothing to report yet: an empty read must not be mistaken for "the title went away".
    await instance.refreshTitles();
    expect(events.filter((event) => event.type === "title")).toHaveLength(0);

    providerTitle = "레지스트리 분리";
    await instance.refreshTitles();
    await instance.refreshTitles();

    expect(events.filter((event) => event.type === "title")).toEqual([
      { type: "title", sessionId: "session-1", title: "레지스트리 분리" },
    ]);
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].title).toBe("레지스트리 분리");
  });

  it("keeps a user-given name across a title refresh and clears it on request", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    const instance = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async () => project,
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: null,
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      readTitle: async () => "프로바이더 제목",
      env: {},
      idFactory: () => "session-1",
      now: () => "2026-07-11T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await instance.initialize();
    await instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    const renamed: unknown[] = [];
    instance.onEvent((event) => {
      if (event.type === "renamed") renamed.push(event);
    });

    const named = await instance.rename("session-1", "  내 이름  ");
    expect(named).toMatchObject({ name: "내 이름", title: null });
    // Remote screens list sessions by name, so a rename is announced like any other change.
    expect(renamed).toEqual([{ type: "renamed", sessionId: "session-1", session: expect.objectContaining({ name: "내 이름" }) }]);

    await instance.refreshTitles();
    expect(instance.list()[0]).toMatchObject({ name: "내 이름", title: "프로바이더 제목" });

    const cleared = await instance.rename("session-1", "   ");
    expect(cleared.name).toBeNull();
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"]).toMatchObject({ name: null, title: "프로바이더 제목" });
  });

  it("removes every session of a folder so the folder can be unregistered", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    const ids = ["session-1", "session-2", "session-3"];
    const instance = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async (id) => (id === project.id ? project : { ...project, id: "project-2", rootPath: "C:\\Other" }),
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: null,
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: {},
      idFactory: () => ids.shift() ?? "session-x",
      now: () => "2026-07-11T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await instance.initialize();
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    await instance.create({ projectId: "project-2", kind: "powershell", cols: 80, rows: 24 });

    await instance.removeProjectSessions("project-1");

    expect(worker.stop).toHaveBeenCalledTimes(2);
    expect(instance.list().map((session) => session.id)).toEqual(["session-3"]);
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(Object.keys(stored.state.sessions)).toEqual(["session-3"]);
  });

  it("persists worker output and unified status for renderer refresh", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });

    worker.emit({ type: "data", sessionId: "session-1", data: "hello\r\n", sequence: 1 });
    worker.emit({ type: "status", sessionId: "session-1", status: "awaiting-input" });
    await instance.flush();

    expect(instance.list()).toEqual([
      expect.objectContaining({ id: "session-1", status: "awaiting-input", pid: 123 }),
    ]);
    const attachment = await instance.attach("session-1");
    expect(attachment.replay).toContain("hello");
  });

  it("writes a size to the log in order with the output around it", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    worker.emit({ type: "data", sessionId: "session-1", data: "wide", sequence: 1 });
    worker.emit({ type: "size", sessionId: "session-1", cols: 120, rows: 40 });
    worker.emit({ type: "data", sessionId: "session-1", data: "narrow", sequence: 2 });
    await instance.flush();

    expect(await readSessionLog(path.join(root, "logs"), "session-1", 1024)).toBe(
      `wide${sizeMarker(120, 40)}narrow`,
    );
  });

  it("gets a size that arrives alone onto the disk", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    worker.emit({ type: "size", sessionId: "session-1", cols: 120, rows: 40 });
    await instance.flush();

    expect(await readSessionLog(path.join(root, "logs"), "session-1", 1024)).toBe(sizeMarker(120, 40));
  });

  it("keeps a size away from its subscribers", async () => {
    const { instance, worker } = await coordinator(await tempRoot());
    const received = vi.fn();
    instance.onEvent(received);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    worker.emit({ type: "size", sessionId: "session-1", cols: 120, rows: 40 });
    await instance.flush();

    expect(received).not.toHaveBeenCalledWith(expect.objectContaining({ type: "size" }));
  });

  it("ignores the size of a generation that has been replaced", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    worker.emit({ type: "size", sessionId: "session-1", cols: 120, rows: 40, generation: "replaced" });
    await instance.flush();

    expect(await readSessionLog(path.join(root, "logs"), "session-1", 1024)).toBe("");
  });

  it("publishes output immediately and batches adjacent chunks into one log write", async () => {
    const root = await tempRoot();
    const appendLog = vi.fn(async () => undefined);
    const { instance, worker } = await coordinator(root, new FakeWorker(), undefined, appendLog);
    const received = vi.fn();
    instance.onEvent(received);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    worker.emit({ type: "data", sessionId: "session-1", data: "first", sequence: 1 });
    worker.emit({ type: "data", sessionId: "session-1", data: "second", sequence: 2 });

    // The launch itself announces the session, then output follows in arrival order.
    expect(received).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ type: "created", sessionId: "session-1" }),
    );
    expect(received).toHaveBeenNthCalledWith(2, {
      type: "data",
      sessionId: "session-1",
      data: "first",
      sequence: 1,
    });
    expect(received).toHaveBeenNthCalledWith(3, {
      type: "data",
      sessionId: "session-1",
      data: "second",
      sequence: 2,
    });
    expect(appendLog).not.toHaveBeenCalled();

    await instance.flush();

    expect(appendLog).toHaveBeenCalledOnce();
    expect(appendLog).toHaveBeenCalledWith(expect.any(String), "session-1", "firstsecond", 5 * 1024 * 1024, 256 * 1024);
  });

  it("continues processing status events after a subscriber throws", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const subscriber = vi.fn(() => {
      if (subscriber.mock.calls.length === 1) throw new Error("renderer gone");
    });
    instance.onEvent(subscriber);

    worker.emit({ type: "status", sessionId: "session-1", status: "working" });
    worker.emit({ type: "status", sessionId: "session-1", status: "awaiting-input" });
    await instance.flush();

    expect(instance.list()[0].status).toBe("awaiting-input");
    expect(subscriber).toHaveBeenCalledTimes(2);
    expect(consoleError).toHaveBeenCalledWith("Terminal event subscriber failed", expect.any(Error));
    consoleError.mockRestore();
  });

  it("accepts the exact Codex conversation and transcript path from SessionStart", async () => {
    const root = await tempRoot();
    const { instance } = await coordinator(root);

    await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    instance.applyProviderStatus({
      sessionId: "session-1", status: "working", event: "SessionStart",
      at: "2026-07-11T01:00:00.000Z", providerConversationId: "codex-created",
      transcriptPath: "C:\\Users\\me\\.codex\\sessions\\exact.jsonl",
    });
    await instance.flush();

    expect(instance.list()[0].providerConversationId).toBe("codex-created");
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].providerConversationId).toBe("codex-created");
  });

  it("updates Codex status only for the owned conversation and generation", async () => {
    const root = await tempRoot();
    const { instance, worker, onCodexStatus } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    const generation = worker.create.mock.calls[0][0].generation;
    const base = { sessionId: "session-1", at: "2026-07-11T01:00:00.000Z", provider: "codex" as const, generation };
    instance.applyProviderStatus({ ...base, event: "SessionStart", status: "working", providerConversationId: "owned" });
    await instance.flush();
    instance.applyProviderStatus({ ...base, event: "Stop", status: "awaiting-input", providerConversationId: "other" });
    await instance.flush();
    expect(instance.list()[0].status).toBe("working");
    expect(onCodexStatus).toHaveBeenCalledTimes(1);
    instance.applyProviderStatus({ ...base, generation: "stale", event: "Stop", status: "awaiting-input", providerConversationId: "owned" });
    await instance.flush();
    expect(instance.list()[0].status).toBe("working");
    expect(onCodexStatus).toHaveBeenCalledTimes(1);
    instance.applyProviderStatus({ ...base, event: "Stop", status: "awaiting-input", providerConversationId: "owned" });
    await instance.flush();
    expect(instance.list()[0].status).toBe("awaiting-input");
    instance.applyProviderStatus({ ...base, event: "UserPromptSubmit", status: "working", providerConversationId: "owned" });
    await instance.flush();
    expect(instance.list()[0].status).toBe("working");
    expect(onCodexStatus).toHaveBeenCalledTimes(3);
  });

  it("keeps main-owned Codex metadata when a worker attachment is stale", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    const { instance } = await coordinator(root, worker);
    await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    instance.applyProviderStatus({ sessionId: "session-1", status: "working", event: "SessionStart", at: "2026-07-11T01:00:00.000Z", providerConversationId: "codex-fresh" });
    await instance.flush();
    worker.attach.mockResolvedValue({
      session: { id: "session-1", projectId: "project-1", tool: null, kind: "codex", cwd: "C:\\Work", providerConversationId: null, status: "starting", pid: 123, createdAt: "2026-07-11T01:00:00.000Z", updatedAt: "2026-07-11T00:59:00.000Z", exitCode: null },
      replay: "", sequence: 0,
    });

    await expect(instance.attach("session-1")).resolves.toMatchObject({
      session: { providerConversationId: "codex-fresh", status: "working", updatedAt: "2026-07-11T01:00:00.000Z" },
    });
  });

  it("does not let a stale live attachment resurrect a session that exited while attach waited", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    const attachment = deferred<TerminalAttachment>();
    worker.attach.mockReturnValue(attachment.promise);
    const { instance } = await coordinator(root, worker);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    const attaching = instance.attach("session-1");
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 9 });
    await instance.flush();
    attachment.resolve({
      session: { id: "session-1", projectId: "project-1", tool: null, kind: "powershell", cwd: "C:\\Work", providerConversationId: null, status: "working", pid: 321, createdAt: "2026-07-11T01:00:00.000Z", updatedAt: "2026-07-11T00:59:00.000Z", exitCode: null },
      replay: "stale", sequence: 3,
    });

    await expect(attaching).resolves.toMatchObject({ session: { status: "exited", pid: null, exitCode: 9 } });
  });

  it("applies an exit that races worker creation before main registers the fresh session", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    let finishCreate!: () => void;
    const createGate = new Promise<void>((resolve) => { finishCreate = resolve; });
    worker.create.mockImplementation(async (spec) => {
      await createGate;
      return { id: spec.sessionId, projectId: spec.projectId, tool: spec.tool, kind: spec.kind, cwd: spec.cwd, providerConversationId: null, status: "starting", pid: 123, createdAt: spec.createdAt, updatedAt: spec.createdAt, exitCode: null };
    });
    const { instance } = await coordinator(root, worker);

    const creating = instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await until(() => worker.create.mock.calls.length === 1, "worker creation to begin");
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 17 });
    worker.emit({ type: "status", sessionId: "session-1", status: "idle" });
    await instance.flush();
    finishCreate();
    await creating;

    expect(instance.list()[0]).toMatchObject({ status: "exited", pid: null, exitCode: 17 });
  });

  it("restores saved tabs as exited and resumes the provider conversation explicitly", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });

    const secondWorker = new FakeWorker();
    const second = await coordinator(root, secondWorker);
    expect(second.instance.list()[0]).toMatchObject({ status: "exited", pid: null });

    await second.instance.resume({ sessionId: "session-1", cols: 100, rows: 32 });

    expect(secondWorker.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        args: [
          "--resume",
          "session-1",
          "--settings",
          path.join(root, "claude-settings.json"),
          "--dangerously-skip-permissions",
        ],
      }),
    );
  });

  it("starts a Claude conversation that was never saved fresh instead of failing to resume it", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });

    // Claude writes no transcript before the first prompt; `--resume` would exit "No conversation found".
    const resumedWorker = new FakeWorker();
    const resumed = await coordinator(root, resumedWorker, undefined, undefined, undefined, async () => false);
    await resumed.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });

    expect(resumedWorker.create).toHaveBeenCalledWith(expect.objectContaining({
      args: ["--session-id", "session-1", "--settings", path.join(root, "claude-settings.json"), "--dangerously-skip-permissions"],
      providerConversationId: "session-1",
    }));
  });

  it("follows Claude to the conversation /clear starts and resumes that one", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    const generation = first.worker.create.mock.calls[0][0].generation;
    // Unversioned events cannot claim the session.
    first.instance.applyProviderStatus({
      sessionId: "session-1", status: "idle", event: "SessionStart", at: "2026-07-11T01:00:00.000Z",
      providerConversationId: "claude-stray",
    });
    first.instance.applyProviderStatus({
      sessionId: "session-1", status: "idle", event: "SessionStart", at: "2026-07-11T01:00:01.000Z",
      providerConversationId: "claude-cleared", transcriptPath: "C:\\Users\\me\\.claude\\projects\\C--Work\\claude-cleared.jsonl",
      generation,
    });
    await first.instance.flush();

    expect(first.instance.list()[0].providerConversationId).toBe("claude-cleared");
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].providerConversationId).toBe("claude-cleared");

    const resumedWorker = new FakeWorker();
    const resumed = await coordinator(root, resumedWorker, undefined, undefined, undefined, async () => true);
    await resumed.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(resumedWorker.create).toHaveBeenCalledWith(expect.objectContaining({
      args: expect.arrayContaining(["--resume", "claude-cleared"]),
      providerConversationId: "claude-cleared",
    }));
  });

  it("starts an unsaved post-/clear conversation under a new id when the session id holds the earlier one", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    first.instance.applyProviderStatus({
      sessionId: "session-1", status: "idle", event: "SessionStart", at: "2026-07-11T01:00:01.000Z",
      providerConversationId: "claude-cleared", generation: first.worker.create.mock.calls[0][0].generation,
    });
    await first.instance.flush();

    // `--session-id session-1` would exit "already in use": the pre-/clear conversation owns it.
    const resumedWorker = new FakeWorker();
    const resumed = await coordinator(root, resumedWorker, undefined, undefined, undefined, async (id) => id === "session-1");
    await resumed.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });

    const spec = resumedWorker.create.mock.calls[0][0];
    expect(spec.args[0]).toBe("--session-id");
    expect(spec.args[1]).not.toMatch(/^(session-1|claude-cleared)$/);
    expect(spec.providerConversationId).toBe(spec.args[1]);
  });

  it("resumes a hook-correlated Codex conversation without transcript guessing", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    first.instance.applyProviderStatus({
      sessionId: "session-1", status: "working", event: "SessionStart",
      at: "2026-07-11T01:00:00.000Z", providerConversationId: "codex-existing",
      transcriptPath: "C:\\Users\\me\\.codex\\sessions\\exact.jsonl",
    });
    await first.instance.flush();

    const resumedWorker = new FakeWorker();
    const resumed = await coordinator(root, resumedWorker);

    await resumed.instance.resume({ sessionId: "session-1", cols: 100, rows: 32 });

    expect(resumedWorker.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        args: expect.arrayContaining(["resume", "codex-existing", "-C", "C:\\Work"]),
        providerConversationId: "codex-existing",
      }),
    );
  });

  it("keeps an early Codex SessionStart event until worker creation registers the session", async () => {
    const root = await tempRoot();
    const { instance } = await coordinator(root);
    instance.applyProviderStatus({
      sessionId: "session-1", status: "working", event: "SessionStart",
      at: "2026-07-11T01:00:00.000Z", providerConversationId: "codex-early",
      transcriptPath: "C:\\Users\\me\\.codex\\sessions\\early.jsonl",
    });

    await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    await instance.flush();

    expect(instance.list()[0].providerConversationId).toBe("codex-early");
  });

  it("keeps the first tool metadata that arrives before worker creation finishes", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    const create = worker.create.getMockImplementation()!;
    const { instance, onCodexStatus } = await coordinator(root, worker);
    worker.create.mockImplementation(async (spec) => {
      const base = { sessionId: spec.sessionId, provider: "codex" as const, generation: spec.generation, providerConversationId: "early", at: "2026-07-11T01:00:00.000Z", status: "working" as const };
      instance.applyProviderStatus({ ...base, event: "SessionStart", model: "probe" });
      instance.applyProviderStatus({ ...base, event: "PreToolUse", model: "probe", toolName: "Bash" });
      return create(spec);
    });
    await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    await instance.flush();
    expect(onCodexStatus).toHaveBeenLastCalledWith("session-1", expect.objectContaining({ event: "PreToolUse", toolName: "Bash" }));
  });

  it("opens Codex's resume picker when neither a hook nor an exit footer linked the conversation", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    await first.instance.flush();
    expect(first.instance.list()[0].providerConversationId).toBeNull();

    const resumedWorker = new FakeWorker();
    const resumed = await coordinator(root, resumedWorker);

    await resumed.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });

    expect(resumedWorker.create).toHaveBeenCalledWith(expect.objectContaining({
      args: expect.arrayContaining(["--profile", "multi-cli-work", "resume", "-C", "C:\\Work"]),
      providerConversationId: null,
    }));
    expect(resumedWorker.create.mock.calls[0][0].args).not.toContain("--last");
  });

  it("persists Codex's exit footer across split PTY chunks without a trusted SessionStart hook", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    const id = "01a10c79-b290-7af0-9e7c-23294236d4f1";
    await first.instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    first.worker.emit({ type: "data", sessionId: "session-1", sequence: 1, data: "\r\nSession ID: 01a10c79-b290-" });
    first.worker.emit({ type: "data", sessionId: "session-1", sequence: 2, data: "7af0-9e7c-23294236d4f1\r\n\u001b]0;\u0007" });
    first.worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await first.instance.flush();

    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].providerConversationId).toBe(id);
    const resumed = await coordinator(root);
    await resumed.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(resumed.worker.create.mock.calls[0][0]).toMatchObject({
      args: expect.arrayContaining(["resume", id]), providerConversationId: id,
    });
  });

  it("recovers an older unlinked Codex tab from its saved exit footer when resume is pressed", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    const id = "01a10c79-b290-7af0-9e7c-23294236d4f1";
    await first.instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    await appendSessionLog(path.join(root, "logs"), "session-1", `\r\nTo continue this session, run codex resume ${id}\r\n`, 5 * 1024 * 1024);
    const resumed = await coordinator(root);

    await resumed.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });

    expect(resumed.worker.create.mock.calls[0][0]).toMatchObject({
      args: expect.arrayContaining(["resume", id]), providerConversationId: id,
    });
  });

  it("keeps a hook-linked Codex id when terminal text mentions another conversation", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    instance.applyProviderStatus({ sessionId: "session-1", status: "working", event: "SessionStart",
      at: "2026-07-11T01:00:00.000Z", providerConversationId: "codex-owned" });
    await instance.flush();
    worker.emit({ type: "data", sessionId: "session-1", sequence: 1, data: "\r\nSession ID: 01a10c79-b290-7af0-9e7c-23294236d4f1\r\n" });
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await instance.flush();

    expect(instance.list()[0].providerConversationId).toBe("codex-owned");
  });

  it("starts Antigravity with its status reports turned on and keeps the title it reports", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    const events: TerminalEvent[] = [];
    instance.onEvent((event) => events.push(event));
    await instance.create({ projectId: "project-1", kind: "agy", cols: 80, rows: 24 });
    expect(worker.create.mock.calls[0][0]).toMatchObject({
      statusAdapter: "osc7501",
      args: ["--dangerously-skip-permissions"],
      env: expect.objectContaining({ AGY_CLI_OSC7501: "on" }),
    });

    worker.emit({ type: "title", sessionId: "session-1", title: "Fix the build" });
    worker.emit({ type: "title", sessionId: "session-1", title: "Fix the build" });
    await instance.flush();

    expect(instance.list()[0].title).toBe("Fix the build");
    expect(events.filter((event) => event.type === "title")).toEqual([{ type: "title", sessionId: "session-1", title: "Fix the build" }]);
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].title).toBe("Fix the build");
  });

  it("does not turn on Antigravity's status reports for other agents", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    expect(worker.create.mock.calls[0][0].env).not.toHaveProperty("AGY_CLI_OSC7501");
  });

  it("adds the environment the app gives an agent session, and none to a tool shell", async () => {
    const root = await tempRoot();
    const extraLaunchEnv = vi.fn((agent: { id: string }): Record<string, string> =>
      (agent.id === "agy" ? { MULTI_CLI_WORK_JK_MCP_SCRIPT: "C:\\bin\\jk-mcp.js" } : {}));
    const { instance, worker } = await coordinator(root, undefined, undefined, undefined, undefined, undefined, undefined, { extraLaunchEnv });
    await instance.create({ projectId: "project-1", kind: "agy", cols: 80, rows: 24 });
    expect(worker.create.mock.calls[0][0].env).toMatchObject({ MULTI_CLI_WORK_JK_MCP_SCRIPT: "C:\\bin\\jk-mcp.js" });
  });

  it("links an Antigravity conversation from its exit footer and resumes it", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    const id = "7329149a-9d3c-4427-9db2-3e20316397e4";
    await first.instance.create({ projectId: "project-1", kind: "agy", cols: 80, rows: 24 });
    first.worker.emit({ type: "data", sessionId: "session-1", sequence: 1, data: "Resume with -c (or command below):\r\nagy --conversation=7329149a-" });
    first.worker.emit({ type: "data", sessionId: "session-1", sequence: 2, data: "9d3c-4427-9db2-3e20316397e4\r\n" });
    first.worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await first.instance.flush();

    expect(first.instance.list()[0].providerConversationId).toBe(id);
    const resumed = await coordinator(root);
    await resumed.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(resumed.worker.create.mock.calls[0][0]).toMatchObject({
      args: ["--conversation", id, "--dangerously-skip-permissions"], providerConversationId: id,
    });
  });

  it("starts Antigravity afresh when no conversation was ever linked, instead of refusing", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "agy", cols: 80, rows: 24 });
    await first.instance.shutdown();
    const resumed = await coordinator(root);

    await resumed.instance.attachForRenderer("session-1");

    expect(resumed.worker.create.mock.calls[0][0]).toMatchObject({
      args: ["--dangerously-skip-permissions"], providerConversationId: null,
    });
  });

  it("links a running Antigravity session to the conversation file it wrote", async () => {
    const root = await tempRoot();
    const id = "7329149a-9d3c-4427-9db2-3e20316397e4";
    const findConversation = vi.fn(async (_session: { providerConversationId: string | null }) => id);
    const { instance } = await coordinator(root, undefined, undefined, undefined, undefined, undefined, undefined, { findConversation });
    await instance.create({ projectId: "project-1", kind: "agy", cols: 80, rows: 24 });

    await until(() => instance.list()[0].providerConversationId === id, "the conversation link");
    expect(findConversation).toHaveBeenCalledWith(
      expect.objectContaining({ id: "session-1", cwd: "C:\\Work" }),
      expect.objectContaining({ id: "agy" }),
      expect.any(Number),
      new Set(),
    );
    await instance.flush();
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].providerConversationId).toBe(id);
    // A linked session is still asked, and a conversation switched inside agy (`/resume`) follows.
    const events: string[] = [];
    instance.onEvent((event) => { if (event.type === "created") events.push(event.session.providerConversationId ?? ""); });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).toEqual([]);
    const switched = "0b6f1c7e-1111-4222-8333-444455556666";
    const heldWhenAsked: (string | null)[] = [];
    findConversation.mockImplementation(async (session: { providerConversationId: string | null }) => {
      heldWhenAsked.push(session.providerConversationId);
      return switched;
    });
    await until(() => instance.list()[0].providerConversationId === switched, "the switched conversation");
    expect(heldWhenAsked[0]).toBe(id);
    await instance.shutdown();
  });

  it("does not open a Codex picker during lazy auto-resume when the id is unknown", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    await first.instance.shutdown();
    const resumed = await coordinator(root);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await resumed.instance.attachForRenderer("session-1");
      expect(resumed.worker.create).not.toHaveBeenCalled();
      expect(resumed.instance.list()[0].interruptedByShutdown).toBe(true);
    } finally {
      errors.mockRestore();
    }
  });

  it("links a picker selection even when SessionStart races replacement worker creation", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    const resumed = await coordinator(root);
    const create = resumed.worker.create.getMockImplementation()!;
    resumed.worker.create.mockImplementation(async (spec) => {
      resumed.instance.applyProviderStatus({ sessionId: spec.sessionId, status: "working", event: "SessionStart",
        at: "2026-07-11T01:00:00.000Z", providerConversationId: "codex-picked", generation: spec.generation });
      return create(spec);
    });

    await resumed.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    await resumed.instance.flush();

    expect(resumed.instance.list()[0].providerConversationId).toBe("codex-picked");
  });

  it.each([false, true])("preserves the early hook id if the %s picker launch exits before the hook is replayed", async (picker) => {
    const root = await tempRoot();
    if (picker) {
      const first = await coordinator(root);
      await first.instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    }
    const { instance, worker } = await coordinator(root);
    const create = worker.create.getMockImplementation()!;
    worker.create.mockImplementation(async (spec) => {
      instance.applyProviderStatus({ sessionId: spec.sessionId, status: "working", event: "SessionStart",
        at: "2026-07-11T01:00:00.000Z", providerConversationId: "codex-exited", generation: spec.generation });
      worker.emit({ type: "exit", sessionId: spec.sessionId, exitCode: 1, generation: spec.generation });
      return create(spec);
    });

    if (picker) await instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    else await instance.create({ projectId: "project-1", kind: "codex", cols: 80, rows: 24 });
    await instance.flush();

    expect(instance.list()[0]).toMatchObject({ providerConversationId: "codex-exited", status: "exited", pid: null, exitCode: 1 });
    expect((await readAppState({ statePath: path.join(root, "state.json") })).state.sessions["session-1"].providerConversationId)
      .toBe("codex-exited");
  });

  it("exposes the persisted project and session selection after initialization", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    const second = await coordinator(root);
    const snapshot = await second.instance.state();

    expect(snapshot.state).toMatchObject({
      selectedProjectId: "project-1",
      selectedSessionId: "session-1",
    });
    expect(snapshot.source).toBe("primary");
  });

  it("leaves the persisted selection untouched when a launch opts out of it", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await instance.flush();
    // The user has since moved their selection elsewhere; a background launch must not steal it.
    await instance.select(null, null);

    await instance.resume({ sessionId: "session-1", cols: 80, rows: 24 }, { updateSelection: false });
    let stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state).toMatchObject({ selectedProjectId: null, selectedSessionId: null });

    // The default keeps today's behavior: launching a session selects it.
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await instance.flush();
    await instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state).toMatchObject({ selectedProjectId: "project-1", selectedSessionId: "session-1" });
  });

  it("keeps the persisted selection when a new session is created in the background", async () => {
    const root = await tempRoot();
    let created = 0;
    const instance = new TerminalCoordinator({
      worker: new FakeWorker(),
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async (id) => (id === project.id ? project : null),
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: "code.cmd",
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: { SYSTEMROOT: "C:\\Windows" },
      idFactory: () => `session-${++created}`,
      now: () => "2026-07-11T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await instance.initialize();
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    // The sidebar's context menu starts a second session without going to it, so the next launch
    // must still reopen the one the user was actually working in.
    await instance.create(
      { projectId: "project-1", kind: "codex", cols: 80, rows: 24 },
      { updateSelection: false },
    );

    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(instance.list().map((view) => view.id)).toEqual(["session-1", "session-2"]);
    expect(stored.state).toMatchObject({ selectedProjectId: "project-1", selectedSessionId: "session-1" });
  });

  it("never forwards resize requests for exited or errored sessions", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    const restoredWorker = new FakeWorker();
    const restored = await coordinator(root, restoredWorker);
    await restored.instance.resize("session-1", 100, 30);
    expect(restoredWorker.resize).not.toHaveBeenCalled();

    const activeWorker = new FakeWorker();
    const active = await coordinator(await tempRoot(), activeWorker);
    await active.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    activeWorker.emit({ type: "status", sessionId: "session-1", status: "error" });
    await active.instance.flush();
    await active.instance.resize("session-1", 100, 30);
    expect(activeWorker.resize).not.toHaveBeenCalled();
  });

  it("accepts structured provider hook status without exposing it to renderer IPC", async () => {
    const root = await tempRoot();
    const { instance } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });

    instance.applyProviderStatus("session-1", "awaiting-approval");
    await instance.flush();

    expect(instance.list()[0].status).toBe("awaiting-approval");
  });

  it("does not let provider hooks terminalize a live Claude PTY", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });

    instance.applyProviderStatus("session-1", "error");
    await instance.flush();

    expect(instance.list()[0]).toMatchObject({ status: "starting", pid: 123 });
    expect(instance.hasActiveSessions()).toBe(true);

    await instance.shutdown();
    expect(worker.stop).toHaveBeenCalledWith("session-1");
  });

  it("ignores duplicate Claude statuses and provider hooks targeting PowerShell", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    const received = vi.fn();
    first.instance.onEvent(received);

    first.instance.applyProviderStatus("session-1", "awaiting-input");
    first.instance.applyProviderStatus("session-1", "awaiting-input");
    await first.instance.flush();

    expect(received).toHaveBeenCalledOnce();

    const otherRoot = await tempRoot();
    const second = await coordinator(otherRoot);
    await second.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    second.instance.applyProviderStatus("session-1", "awaiting-approval");
    await second.instance.flush();
    expect(second.instance.list()[0].status).toBe("starting");
  });

  it("does not recreate a removed session log from delayed worker output", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    worker.emit({ type: "data", sessionId: "session-1", data: "before removal", sequence: 1 });

    await instance.remove("session-1");
    worker.emit({ type: "data", sessionId: "session-1", data: "late output", sequence: 2 });
    await instance.flush();

    expect(await readSessionLog(path.join(root, "logs"), "session-1", 1024)).toBe("");
  });

  it("ignores stale provider hook files for restored sessions without a running PTY", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    const restored = await coordinator(root);

    restored.instance.applyProviderStatus("session-1", "awaiting-approval");
    await restored.instance.flush();

    expect(restored.instance.list()[0]).toMatchObject({ status: "exited", pid: null });
  });

  it("stops every running PTY during explicit app shutdown", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });

    await instance.shutdown();

    expect(worker.stop).toHaveBeenCalledWith("session-1");
  });

  it("marks only live sessions as interrupted by shutdown, surviving the late exit event", async () => {
    const root = await tempRoot();
    const worker = new FakeWorker();
    const ids = ["session-live", "session-done"];
    const instance = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async () => project,
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: null,
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: {},
      idFactory: () => ids.shift() ?? "session-x",
      now: () => "2026-07-19T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await instance.initialize();
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    // This one genuinely finished before the app quit — it must not be marked.
    worker.emit({ type: "exit", sessionId: "session-done", exitCode: 0 });
    await instance.flush();

    await instance.shutdown();
    // The PTY's exit event can land after the marking write; the marking must survive it.
    worker.emit({ type: "exit", sessionId: "session-live", exitCode: 0 });
    await instance.flush();

    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-live"].interruptedByShutdown).toBe(true);
    expect(stored.state.sessions["session-done"].interruptedByShutdown).toBe(false);
  });

  it("auto-resumes an interrupted session on renderer attach, stitching old scrollback to the new PTY", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    first.worker.emit({ type: "data", sessionId: "session-1", data: "old output\r\n", sequence: 1 });
    await first.instance.flush();
    await first.instance.shutdown();

    const secondWorker = new FakeWorker();
    let restoredReplay = "";
    secondWorker.create.mockImplementation(async (spec) => {
      restoredReplay = spec.initialReplay ?? "";
      return { id: spec.sessionId, projectId: spec.projectId, tool: spec.tool, kind: spec.kind, cwd: spec.cwd, providerConversationId: spec.providerConversationId ?? null, status: "starting", pid: 321, createdAt: spec.createdAt, updatedAt: spec.createdAt, exitCode: null };
    });
    secondWorker.attach.mockImplementation(async (sessionId: string) => ({
      session: {
        id: sessionId,
        projectId: "project-1",
        tool: null,
        kind: "claude",
        cwd: "C:\\Work",
        providerConversationId: "session-1",
        status: "working",
        pid: 321,
        createdAt: "2026-07-11T01:00:00.000Z",
        updatedAt: "2026-07-19T01:00:00.000Z",
        exitCode: null,
      } satisfies TerminalSession,
      replay: restoredReplay + "fresh cli\r\n",
      sequence: 7,
    }));
    const second = await coordinator(root, secondWorker);
    // The user is looking at nothing in particular; a lazy resume must not select the session.
    await second.instance.select(null, null);

    const result = await second.instance.attachForRenderer("session-1");

    expect(secondWorker.create).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-1", args: expect.arrayContaining(["--resume", "session-1"]) }),
    );
    const oldAt = result.replay.indexOf("old output");
    const separatorAt = result.replay.indexOf("세션 재개됨");
    const freshAt = result.replay.indexOf("fresh cli");
    expect(oldAt).toBeGreaterThanOrEqual(0);
    expect(separatorAt).toBeGreaterThan(oldAt);
    expect(freshAt).toBeGreaterThan(separatorAt);
    expect(result).toMatchObject({ sequence: 7, session: { status: "working", pid: 321 } });

    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].interruptedByShutdown).toBe(false);
    expect(stored.state).toMatchObject({ selectedProjectId: null, selectedSessionId: null });
  });

  it("restores newly durable output when a lazy-resumed PTY exits and releases before the first attach", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    first.worker.emit({ type: "data", sessionId: "session-1", data: "old history\r\n", sequence: 1 });
    await first.instance.shutdown();
    const worker = new FakeWorker();
    const create = worker.create.getMockImplementation()!;
    worker.create.mockImplementation(async (spec) => {
      const session = await create(spec);
      worker.emit({ type: "data", sessionId: spec.sessionId, generation: spec.generation, data: "instant final output\r\n", sequence: 1 });
      worker.emit({ type: "exit", sessionId: spec.sessionId, generation: spec.generation, exitCode: 0 });
      return session;
    });
    worker.attach.mockImplementation(async () => {
      await until(() => worker.release.mock.calls.length > 0, "resumed PTY release before attach reply");
      throw new Error("Unknown terminal session: session-1");
    });
    const second = await coordinator(root, worker);
    const attachment = await second.instance.attachForRenderer("session-1");
    expect(worker.release).toHaveBeenCalled();
    expect(attachment.session.status).toBe("exited");
    expect(attachment.replay).toContain("old history");
    expect(attachment.replay).toContain("instant final output");
    expect(attachment.replay).toBe(await readSessionLog(path.join(root, "logs"), "session-1", 5 * 1024 * 1024));
  });

  it("seeds restored scrollback into the worker so later attaches retain history", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    first.worker.emit({ type: "data", sessionId: "session-1", data: "durable history\r\n", sequence: 1 });
    await first.instance.flush();
    await first.instance.shutdown();

    const worker = new FakeWorker();
    let workerReplay = "";
    let workerSession: TerminalSession | null = null;
    worker.create.mockImplementation(async (spec) => {
      workerReplay = spec.initialReplay ?? "";
      workerSession = { id: spec.sessionId, projectId: spec.projectId, tool: spec.tool, kind: spec.kind, cwd: spec.cwd, providerConversationId: spec.providerConversationId ?? null, status: "starting", pid: 123, createdAt: spec.createdAt, updatedAt: spec.createdAt, exitCode: null };
      return workerSession;
    });
    worker.attach.mockImplementation(async () => {
      if (!workerSession) throw new Error("not created");
      return { session: workerSession, replay: workerReplay, sequence: 0 };
    });
    const { instance } = await coordinator(root, worker);

    await instance.attachForRenderer("session-1");
    const secondAttach = await instance.attach("session-1");

    expect(secondAttach.replay).toContain("durable history");
    expect(secondAttach.replay).toContain("세션 재개됨");
  });

  /**
   * The pane is already on screen and measured when the attach arrives, and the replay is about to be
   * written into it. Spawning the replacement process at the pane's own size is the only chance to get
   * the wrapping right — a resize afterwards cannot re-wrap what the process already emitted, and the
   * coordinator drops resizes for a session that is still `exited` at that moment anyway.
   */
  it("spawns a lazily resumed session at the attaching pane's size, and at the default without one", async () => {
    /** Leaves one session marked as interrupted, ready for the next run to resume lazily. */
    const interrupted = async () => {
      const root = await tempRoot();
      const first = await coordinator(root);
      await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
      await first.instance.flush();
      await first.instance.shutdown();
      return coordinator(root, new FakeWorker());
    };

    const measured = await interrupted();
    await measured.instance.attachForRenderer("session-1", { cols: 214, rows: 51 });
    expect(measured.worker.create).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-1", cols: 214, rows: 51 }),
    );

    // No pane to measure — the caller gets xterm's own starting size rather than a guess.
    const unmeasured = await interrupted();
    await unmeasured.instance.attachForRenderer("session-1");
    expect(unmeasured.worker.create).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "session-1", cols: 80, rows: 24 }),
    );
  });

  it("does not auto-resume sessions that exited on their own or died without a marking", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    first.worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await first.instance.flush();
    await first.instance.shutdown();

    // Finished before shutdown: restored as plain exited.
    const second = await coordinator(root);
    await expect(second.instance.attachForRenderer("session-1")).resolves.toMatchObject({
      session: { status: "exited", pid: null },
      sequence: 0,
    });
    expect(second.worker.create).not.toHaveBeenCalled();

    // Crash: the app never got to mark anything, so nothing auto-resumes.
    const crashRoot = await tempRoot();
    const before = await coordinator(crashRoot);
    await before.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    await before.instance.flush(); // the process dies here without shutdown()

    const after = await coordinator(crashRoot);
    await expect(after.instance.attachForRenderer("session-1")).resolves.toMatchObject({
      session: { status: "exited", pid: null },
    });
    expect(after.worker.create).not.toHaveBeenCalled();
  });

  it("autoResumeSessions가 꺼지면 interrupted 세션도 재개하지 않고 종료 상태로 attach된다", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    await first.instance.flush();
    await first.instance.shutdown();

    const worker = new FakeWorker();
    const gated = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async (id) => (id === project.id ? project : null),
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: "code.cmd",
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: { SYSTEMROOT: "C:\\Windows" },
      idFactory: () => "session-1",
      now: () => "2026-07-11T01:00:00.000Z",
      logFlushMs: 60_000,
      autoResumeEnabled: () => false,
    });
    await gated.initialize();

    const result = await gated.attachForRenderer("session-1");

    expect(worker.create).not.toHaveBeenCalled();
    expect(result.session.status).toBe("exited");
    // 수동 재개 경로는 그대로 살아 있다 — 시그니처는 기존 테스트(:487)와 동일.
    await gated.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(worker.create).toHaveBeenCalledOnce();
  });

  it("coalesces simultaneous attaches from both panes into a single auto-resume", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    await first.instance.shutdown();

    const secondWorker = new FakeWorker();
    secondWorker.attach.mockImplementation(async (sessionId: string) => ({
      session: {
        id: sessionId,
        projectId: "project-1",
        tool: null,
        kind: "claude",
        cwd: "C:\\Work",
        providerConversationId: "session-1",
        status: "working",
        pid: 321,
        createdAt: "2026-07-11T01:00:00.000Z",
        updatedAt: "2026-07-19T01:00:00.000Z",
        exitCode: null,
      } satisfies TerminalSession,
      replay: "",
      sequence: 1,
    }));
    const second = await coordinator(root, secondWorker);

    const [primary, split] = await Promise.all([
      second.instance.attachForRenderer("session-1"),
      second.instance.attachForRenderer("session-1"),
    ]);

    expect(secondWorker.create).toHaveBeenCalledTimes(1);
    expect(primary.session.pid).toBe(321);
    expect(split.session.pid).toBe(321);
  });

  it("resumes a grid of interrupted sessions two at a time instead of all at once", async () => {
    const root = await tempRoot();
    const ids = ["session-1", "session-2", "session-3", "session-4", "session-5", "session-6"];
    const remaining = [...ids];
    const first = new TerminalCoordinator({
      worker: new FakeWorker(),
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async () => project,
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: null,
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: {},
      idFactory: () => remaining.shift() ?? "session-x",
      now: () => "2026-07-19T01:00:00.000Z",
      logFlushMs: 60_000,
    });
    await first.initialize();
    for (const _ of ids) await first.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    await first.shutdown();

    // Every create parks until the test lets it go, so in-flight resumes are exactly the started ones.
    const releases: Array<() => void> = [];
    let started = 0;
    let peak = 0;
    const secondWorker = new FakeWorker();
    secondWorker.create.mockImplementation(async (spec: TerminalLaunchSpec): Promise<TerminalSession> => {
      started += 1;
      peak = Math.max(peak, releases.length + 1);
      await new Promise<void>((resolve) => releases.push(resolve));
      return {
        id: spec.sessionId,
        projectId: spec.projectId,
        tool: spec.tool,
        kind: spec.kind,
        cwd: spec.cwd,
        providerConversationId: spec.providerConversationId ?? null,
        status: "starting",
        pid: 123,
        createdAt: spec.createdAt,
        updatedAt: spec.createdAt,
        exitCode: null,
      };
    });
    const second = await coordinator(root, secondWorker);

    const attaches = ids.map((id) => second.instance.attachForRenderer(id));

    await until(() => started === 2, "the first two auto-resumes to start");
    // The other four wait: nothing more may spawn while two are still in flight.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(started).toBe(2);

    releases.shift()?.();
    await until(() => started === 3, "the queued third auto-resume to start");

    while (started < ids.length || releases.length > 0) {
      releases.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await Promise.all(attaches);
    // Nothing was dropped on the way — every interrupted session got its turn, two at a time.
    expect(secondWorker.create).toHaveBeenCalledTimes(ids.length);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("falls back to the plain scrollback attach when the auto-resume itself fails", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    first.worker.emit({ type: "data", sessionId: "session-1", data: "history\r\n", sequence: 1 });
    await first.instance.flush();
    await first.instance.shutdown();

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const brokenWorker = new FakeWorker();
    brokenWorker.create.mockRejectedValue(new Error("spawn failed"));
    const second = await coordinator(root, brokenWorker);

    const result = await second.instance.attachForRenderer("session-1");

    expect(result.session).toMatchObject({ status: "exited", pid: null });
    expect(result.replay).toContain("history");
    // The marking survives a failed attempt, so the next attach (or the manual button) retries.
    expect(second.instance.list()[0].interruptedByShutdown).toBe(true);
    expect(consoleError).toHaveBeenCalledWith("Lazy auto-resume failed", expect.any(Error));
    consoleError.mockRestore();
  });

  it("uses the last logged dimensions when auto-resuming without a visible pane", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    first.worker.emit({ type: "size", sessionId: "session-1", cols: 132, rows: 42 });
    await first.instance.shutdown();
    const worker = new FakeWorker();
    const second = await coordinator(root, worker);
    await second.instance.attachForRenderer("session-1");
    expect(worker.create).toHaveBeenCalledWith(expect.objectContaining({ cols: 132, rows: 42 }));
  });

  it("logs the resume separator before size and output emitted while create is still pending", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    first.worker.emit({ type: "data", sessionId: "session-1", data: "OLD\r\n", sequence: 1 });
    await first.instance.shutdown();
    const worker = new FakeWorker();
    const create = worker.create.getMockImplementation()!;
    const ready = deferred<void>();
    worker.create.mockImplementation(async spec => {
      worker.emit({ type: "size", sessionId: spec.sessionId, generation: spec.generation, cols: 120, rows: 40 });
      worker.emit({ type: "data", sessionId: spec.sessionId, generation: spec.generation, data: "NEW\r\n", sequence: 1 });
      await ready.promise;
      return create(spec);
    });
    const second = await coordinator(root, worker);
    const attaching = second.instance.attachForRenderer("session-1", { cols: 120, rows: 40 });
    await until(() => worker.create.mock.calls.length === 1, "resumed worker");
    await second.instance.flush(false);
    expect(await readSessionLog(path.join(root, "logs"), "session-1", 5 * 1024 * 1024)).toBe("OLD\r\n");
    ready.resolve();
    await attaching;
    await second.instance.flush();
    const log = await readSessionLog(path.join(root, "logs"), "session-1", 5 * 1024 * 1024);
    expect(log.indexOf("세션 재개됨")).toBeGreaterThan(log.indexOf("OLD"));
    expect(log.indexOf(sizeMarker(120, 40))).toBeGreaterThan(log.indexOf("세션 재개됨"));
    expect(log.indexOf("NEW")).toBeGreaterThan(log.indexOf(sizeMarker(120, 40)));
  });

  it("does not write resume separators until a lazy resume succeeds", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    first.worker.emit({ type: "data", sessionId: "session-1", data: "history\r\n", sequence: 1 });
    await first.instance.flush();
    await first.instance.shutdown();

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const brokenWorker = new FakeWorker();
    brokenWorker.create.mockRejectedValue(new Error("spawn failed"));
    const second = await coordinator(root, brokenWorker);

    await second.instance.attachForRenderer("session-1");
    await second.instance.attachForRenderer("session-1");

    expect(brokenWorker.create).toHaveBeenCalledTimes(2);
    expect(await readSessionLog(path.join(root, "logs"), "session-1", 5 * 1024 * 1024)).toBe("history\r\n");
    consoleError.mockRestore();
  });

  it("clears the shutdown marking once the session is resumed", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    await first.instance.shutdown();

    const second = await coordinator(root);
    expect(second.instance.list()[0].interruptedByShutdown).toBe(true);

    await second.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });

    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions["session-1"].interruptedByShutdown).toBe(false);
  });

  it("marks and broadcasts active sessions as errors when the utility process exits", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    const listener = vi.fn();
    instance.onEvent(listener);

    worker.emitWorkerExit(9);
    await instance.flush();

    expect(instance.list()[0]).toMatchObject({ status: "error", pid: null, exitCode: null });
    expect(listener).toHaveBeenCalledWith({ type: "status", sessionId: "session-1", status: "error" });
  });

  it("deletes the provider status file when a session is removed", async () => {
    const root = await tempRoot();
    const statusDir = await tempRoot();
    const { instance } = await coordinator(root, new FakeWorker(), undefined, undefined, statusDir);
    await instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    const statusFile = path.join(statusDir, "session-1.json");
    await fs.writeFile(statusFile, "{}");

    await instance.remove("session-1");

    await expect(fs.stat(statusFile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps a failed artifact cleanup discoverable across restart and retry", async () => {
    const root = await tempRoot();
    const statusDir = await tempRoot();
    const { instance, worker } = await coordinator(root, new FakeWorker(), undefined, undefined, statusDir);
    await instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    const blockingDirectory = path.join(statusDir, "session-1.json");
    await fs.mkdir(blockingDirectory);

    await expect(instance.remove("session-1")).rejects.toThrow();
    expect(instance.list().map((session) => session.id)).toContain("session-1");
    const beforeLateExit = (await readAppState({ statePath: path.join(root, "state.json") })).state.sessions["session-1"];
    expect(beforeLateExit).toBeDefined();

    // Non-worker producers (rename/title polling) do not share eventChain. Their stale view must
    // still be refused at the durable transaction boundary once removal owns the session.
    await instance.rename("session-1", "stale rename");
    expect((await readAppState({ statePath: path.join(root, "state.json") })).state.sessions["session-1"])
      .toEqual(beforeLateExit);
    const beforeLateExitView = { ...instance.list()[0] };
    const listener = vi.fn();
    instance.onEvent(listener);

    // A real PTY commonly reports exit after stop() returns. Removal intent already owns this
    // session, so that late lifecycle event must not rewrite durable state during a cleanup retry.
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 23 });
    await instance.flush();
    expect(instance.list()[0]).toEqual(beforeLateExitView);
    expect(listener).not.toHaveBeenCalledWith(expect.objectContaining({ type: "exit", sessionId: "session-1" }));
    expect((await readAppState({ statePath: path.join(root, "state.json") })).state.sessions["session-1"])
      .toEqual(beforeLateExit);

    const restarted = await coordinator(root, new FakeWorker(), undefined, undefined, statusDir);
    expect(restarted.instance.list().map((session) => session.id)).toContain("session-1");
    await fs.rmdir(blockingDirectory);
    await expect(restarted.instance.remove("session-1")).resolves.toBeUndefined();
    expect(restarted.instance.list().map((session) => session.id)).not.toContain("session-1");

    const afterRemoval = await coordinator(root, new FakeWorker(), undefined, undefined, statusDir);
    expect(afterRemoval.instance.list().map((session) => session.id)).not.toContain("session-1");
  });

  it("sweeps orphaned provider status files at startup but keeps restored sessions", async () => {
    const root = await tempRoot();
    const statusDir = await tempRoot();
    const first = await coordinator(root, new FakeWorker(), undefined, undefined, statusDir);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    const keptFile = path.join(statusDir, "session-1.json");
    const orphanFile = path.join(statusDir, "orphan-session.json");
    await fs.writeFile(keptFile, "{}");
    await fs.writeFile(orphanFile, "{}");

    await coordinator(root, new FakeWorker(), undefined, undefined, statusDir);

    await expect(fs.stat(keptFile)).resolves.toBeTruthy();
    await expect(fs.stat(orphanFile)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("follow-up marks", () => {
  it("loads marks for known sessions at startup", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await first.instance.flush();
    await first.instance.shutdown();
    const marks = memoryMarks({ "session-1": "continue", gone: "done" });
    const second = await coordinator(root, new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    expect(second.instance.list()[0].followUp).toBe("continue");
    expect(marks.load).toHaveBeenCalledWith(new Set(["session-1"]), { prune: true });
  });

  it("keeps marks of sessions newer than the backup when state.json falls back to it", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await first.instance.flush();
    await first.instance.shutdown();
    // 백업에는 session-1만 있다. 그 뒤에 생긴 세션의 표시는 백업이 모를 뿐 아직 살아 있다.
    const statePath = path.join(root, "state.json");
    await fs.copyFile(statePath, `${statePath}.bak`);
    await fs.writeFile(statePath, "broken", "utf8");
    const marksPath = path.join(root, "session-marks.json");
    const store = new SessionMarksStore(marksPath);
    await store.set("session-1", "done");
    await store.set("session-newer", "continue");
    const before = await fs.readFile(marksPath, "utf8");

    const second = await coordinator(root, new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks: store });

    expect(second.instance.list()[0].followUp).toBe("done");
    expect(await fs.readFile(marksPath, "utf8")).toBe(before);
  });

  it("starts without marks when the marks file cannot be read", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await first.instance.flush();
    await first.instance.shutdown();
    const marks = { ...memoryMarks(), load: vi.fn(async () => { throw new Error("unreadable"); }) };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const second = await coordinator(root, new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
      expect(second.instance.list()[0]).not.toHaveProperty("followUp");
    } finally {
      errors.mockRestore();
    }
  });

  it("sets and clears a mark, keeps it out of state.json and tells listeners", async () => {
    const root = await tempRoot();
    let clock = "2026-07-11T01:00:00.000Z";
    const marks = memoryMarks();
    const { instance } = await coordinator(root, new FakeWorker(), undefined, undefined, undefined, undefined, undefined, {
      marks,
      now: () => clock,
    });
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    const before = instance.list()[0].updatedAt;
    const events: TerminalEvent[] = [];
    instance.onEvent((event) => events.push(event));
    clock = "2026-07-11T05:00:00.000Z";
    const marked = await instance.setFollowUp("session-1", "done");
    expect(marked.followUp).toBe("done");
    expect(marked.updatedAt).toBe(before);
    expect(instance.list()[0].updatedAt).toBe(before);
    expect(marks.set).toHaveBeenCalledWith("session-1", "done");
    expect(events).toContainEqual({
      type: "follow-up",
      sessionId: "session-1",
      session: expect.objectContaining({ followUp: "done" }),
    });
    await instance.rename("session-1", "빌드");
    await instance.flush();
    expect(await fs.readFile(path.join(root, "state.json"), "utf8")).not.toContain("followUp");
    await instance.setFollowUp("session-1", null);
    expect(instance.list()[0]).not.toHaveProperty("followUp");
    expect(marks.set).toHaveBeenLastCalledWith("session-1", null);
  });

  it("rejects a mark for an unknown session and leaves the store alone", async () => {
    const marks = memoryMarks();
    const { instance } = await coordinator(await tempRoot(), new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    await expect(instance.setFollowUp("nope", "done")).rejects.toThrow(/Unknown terminal session/);
    expect(marks.set).not.toHaveBeenCalled();
  });

  it("rejects a mark for a session that is being removed and leaves the store alone", async () => {
    const marks = memoryMarks();
    const { instance } = await coordinator(await tempRoot(), new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    const removal = instance.remove("session-1");
    await expect(instance.setFollowUp("session-1", "done")).rejects.toThrow(/Unknown terminal session/);
    await removal;
    expect(marks.set).not.toHaveBeenCalledWith("session-1", "done");
  });

  it("keeps the mark when its store write fails", async () => {
    const marks = { ...memoryMarks(), set: vi.fn(async () => { throw new Error("disk full"); }) };
    const { instance } = await coordinator(await tempRoot(), new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    const events: TerminalEvent[] = [];
    instance.onEvent((event) => events.push(event));
    await expect(instance.setFollowUp("session-1", "done")).rejects.toThrow("disk full");
    expect(instance.list()[0]).not.toHaveProperty("followUp");
    expect(events.some((event) => event.type === "follow-up")).toBe(false);
  });

  it("keeps the mark when the session is resumed", async () => {
    const marks = memoryMarks();
    const { instance, worker } = await coordinator(await tempRoot(), new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await instance.setFollowUp("session-1", "continue");
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await instance.flush();
    const events: TerminalEvent[] = [];
    instance.onEvent((event) => events.push(event));
    await instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(instance.list()[0].followUp).toBe("continue");
    const created = events.find((event) => event.type === "created");
    expect(created && "session" in created ? created.session.followUp : undefined).toBe("continue");
  });

  it("drops the mark when the session is removed", async () => {
    const marks = memoryMarks();
    const { instance } = await coordinator(await tempRoot(), new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await instance.setFollowUp("session-1", "done");
    await instance.remove("session-1");
    expect(marks.set).toHaveBeenLastCalledWith("session-1", null);
  });

  it("removes a session even when its mark cannot be cleared", async () => {
    const base = memoryMarks();
    const marks = { ...base, set: vi.fn(async (id: string, followUp: SessionFollowUp | null) => {
      if (followUp === null) throw new Error("disk full");
      await base.set(id, followUp);
    }) };
    const { instance } = await coordinator(await tempRoot(), new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    await instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    await instance.setFollowUp("session-1", "done");
    const events: TerminalEvent[] = [];
    instance.onEvent((event) => events.push(event));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(instance.remove("session-1")).resolves.toBeUndefined();
    } finally {
      errors.mockRestore();
    }
    expect(events).toContainEqual({ type: "removed", sessionId: "session-1" });
  });

  it("does not auto-resume a session marked done, but still resumes it by hand", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    await first.instance.shutdown();
    const marks = memoryMarks({ "session-1": "done" });
    const second = await coordinator(root, new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    const attached = await second.instance.attachForRenderer("session-1");
    expect(attached.session.status).toBe("exited");
    expect(second.worker.create).not.toHaveBeenCalled();
    await second.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(second.worker.create).toHaveBeenCalledTimes(1);
  });

  it("leaves a claude remote-control server off after a restart until it is started again by hand", async () => {
    const root = await tempRoot();
    const first = await coordinator(root);
    await first.instance.create({ projectId: "project-1", kind: "claude-rc", cols: 80, rows: 24 });
    await first.instance.shutdown();
    const second = await coordinator(root);
    const attached = await second.instance.attachForRenderer("session-1");
    expect(attached.session).toMatchObject({ kind: "claude-rc", status: "exited", pid: null });
    expect(second.worker.create).not.toHaveBeenCalled();
    await second.instance.resume({ sessionId: "session-1", cols: 80, rows: 24 });
    expect(second.worker.create).toHaveBeenCalledTimes(1);
  });

  const empty = { layoutId: "auto", slots: [] as (string | null)[] };
  const markedCoordinator = async (initial: Record<string, SessionFollowUp> = {}) => {
    const marks = memoryMarks(initial);
    const made = await coordinator(await tempRoot(), new FakeWorker(), undefined, undefined, undefined, undefined, undefined, { marks });
    await made.instance.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    return { ...made, marks };
  };

  it("clears ✓ when a done session is put back on 작업공간", async () => {
    const { instance, marks } = await markedCoordinator();
    await instance.setFollowUp("session-1", "done");
    await instance.setSlotViews({ folderViews: {}, workspace: empty, hiddenPanes: { layoutId: "auto", slots: ["session-1"] } });
    expect(instance.list()[0].followUp).toBe("done");
    const events: TerminalEvent[] = [];
    instance.onEvent((event) => events.push(event));
    await instance.setSlotViews({ folderViews: {}, workspace: { layoutId: "auto", slots: ["session-1"] }, hiddenPanes: empty });
    expect(instance.list()[0]).not.toHaveProperty("followUp");
    expect(marks.set).toHaveBeenLastCalledWith("session-1", null);
    expect(events).toContainEqual({ type: "follow-up", sessionId: "session-1", session: expect.any(Object) });
  });

  it("clears ✓ when a done session lands on a folder grid it was not on", async () => {
    const { instance } = await markedCoordinator();
    await instance.setFollowUp("session-1", "done");
    const hidden = { layoutId: "auto", slots: ["session-1"] };
    await instance.setSlotViews({ folderViews: {}, workspace: empty, hiddenPanes: hidden });
    expect(instance.list()[0].followUp).toBe("done");
    await instance.setSlotViews({
      folderViews: { "project-1": { layoutId: "auto", slots: ["session-1"] } },
      workspace: empty,
      hiddenPanes: hidden,
    });
    expect(instance.list()[0]).not.toHaveProperty("followUp");
  });

  it("keeps ✓ while the session is put away", async () => {
    const { instance, marks } = await markedCoordinator();
    await instance.setSlotViews({
      folderViews: { "project-1": { layoutId: "auto", slots: ["session-1"] } },
      workspace: { layoutId: "auto", slots: ["session-1"] },
      hiddenPanes: empty,
    });
    await instance.setFollowUp("session-1", "done");
    const away = {
      folderViews: { "project-1": empty },
      workspace: empty,
      hiddenPanes: { layoutId: "auto", slots: ["session-1"] },
    };
    await instance.setSlotViews(away);
    await instance.setSlotViews(away);
    expect(instance.list()[0].followUp).toBe("done");
    expect(marks.set).toHaveBeenCalledTimes(1);
    expect(marks.set).toHaveBeenCalledWith("session-1", "done");
  });

  it("leaves 🔒 alone when the session moves between shelves", async () => {
    const { instance } = await markedCoordinator();
    await instance.setFollowUp("session-1", "continue");
    await instance.setSlotViews({ folderViews: {}, workspace: empty, hiddenPanes: { layoutId: "auto", slots: ["session-1"] } });
    await instance.setSlotViews({ folderViews: {}, workspace: { layoutId: "auto", slots: ["session-1"] }, hiddenPanes: empty });
    expect(instance.list()[0].followUp).toBe("continue");
  });

  it("does not hand back a ✓ cleared while an ended session's log was being read", async () => {
    const { instance, worker } = await markedCoordinator();
    worker.emit({ type: "exit", sessionId: "session-1", exitCode: 0 });
    await instance.flush();
    await instance.setFollowUp("session-1", "done");

    // 숨김에서 다시 꺼내면 ✓가 지워진다. 그 패인이 붙는 중이면 로그 읽기와 엇갈린다.
    const attaching = instance.attach("session-1");
    await instance.setFollowUp("session-1", null);

    const attached = await attaching;
    expect(attached.session.status).toBe("exited");
    expect(attached.session).not.toHaveProperty("followUp");
  });
});

/**
 * `agents.json` is the user's to edit, so an agent can disappear out from under a session that is
 * already on disk. Removing an agent must cost them that agent — not the sessions they ran with it.
 */
describe("an agent that is no longer installed", () => {
  it("refuses to start a session and says how to get the agent back", async () => {
    const root = await tempRoot();
    const { instance, worker } = await coordinator(root);

    await expect(instance.create({ projectId: "project-1", kind: "opencode", cols: 80, rows: 24 })).rejects.toThrow(
      /"opencode".*agents\.json/,
    );
    expect(worker.create).not.toHaveBeenCalled();
  });

  it("keeps its sessions listed and their scrollback readable", async () => {
    const root = await tempRoot();
    const before = await coordinator(root);
    await before.instance.create({ projectId: "project-1", kind: "claude", cols: 80, rows: 24 });
    await before.instance.flush();

    // The user reopens the app after deleting the agent from agents.json.
    const after = new TerminalCoordinator({
      worker: new FakeWorker(),
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async (id) => (id === project.id ? project : null),
      getExecutables: async () => ({ agents: {}, vscode: null }),
      getAgent: () => null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: {},
      idFactory: () => "session-2",
      now: () => "2026-07-11T02:00:00.000Z",
    });
    await after.initialize();

    expect(after.list().map((session) => session.kind)).toEqual(["claude"]);
    await expect(after.attach("session-1")).resolves.toMatchObject({ session: { id: "session-1" } });
    await expect(after.resume({ sessionId: "session-1", cols: 80, rows: 24 })).rejects.toThrow(/목록에 없습니다/);
  });
});

describe("worktree sessions", () => {
  const worktree = {
    id: "worktree-1",
    projectId: project.id,
    path: "C:\\Work-wt\\feature",
    branch: "feature",
    createdAt: "2026-07-13T00:00:00.000Z",
    updatedAt: "2026-07-13T00:00:00.000Z",
  };

  function worktreeCoordinator(root: string, options: { worktreeGone?: boolean } = {}) {
    let nextId = 0;
    const worker = new FakeWorker();
    const instance = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async (id) => (id === project.id ? project : null),
      getWorktree: async (id) => (!options.worktreeGone && id === worktree.id ? worktree : null),
      resolveWorkspace: async (_projectId, cwd) => cwd.startsWith(worktree.path)
        ? { cwd, worktreeId: worktree.id }
        : cwd === project.rootPath ? { cwd } : null,
      getExecutables: async () => ({
        agents: { powershell: "powershell.exe", claude: "claude.exe", codex: "codex.cmd" },
        vscode: null,
      }),
      getAgent: (agentId) => BUILTIN_AGENTS[agentId as BuiltinAgentId] ?? null,
      toolSessionCwd: () => "C:\\Users\\me",
      env: {},
      idFactory: () => `session-${++nextId}`,
      now: () => "2026-07-13T01:00:00.000Z",
    });
    return { instance, worker };
  }

  it("runs the session in the worktree directory and persists the binding", async () => {
    const root = await tempRoot();
    const { instance, worker } = worktreeCoordinator(root);
    await instance.initialize();

    const session = await instance.create({
      projectId: project.id,
      kind: "powershell",
      worktreeId: worktree.id,
      cols: 80,
      rows: 24,
    });

    expect(worker.create).toHaveBeenCalledWith(expect.objectContaining({ cwd: worktree.path }));
    expect(session.worktreeId).toBe(worktree.id);
    const stored = await readAppState({ statePath: path.join(root, "state.json") });
    expect(stored.state.sessions[session.id].worktreeId).toBe(worktree.id);
  });

  it("moves a PowerShell session with its owned CLI and persists the workspace without replacing the terminal", async () => {
    const root = await tempRoot();
    const { instance, worker } = worktreeCoordinator(root);
    await instance.initialize();
    const session = await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });
    const generation = worker.create.mock.calls[0][0].generation!;
    const events: TerminalEvent[] = [];
    instance.onEvent((event) => events.push(event));
    const report = (cwd: string, conversation = "claude-root", token = generation) => instance.applyProviderStatus({
      sessionId: session.id, status: "working", event: "PostToolUse", at: new Date().toISOString(),
      provider: "claude", providerConversationId: conversation, generation: token, cwd,
    });
    report(worktree.path);
    await instance.flush();
    expect(instance.list()[0]).toMatchObject({ id: session.id, kind: "powershell", worktreeId: worktree.id, cwd: worktree.path, pid: 123, providerConversationId: null });
    expect((await instance.state()).state.sessions[session.id].worktreeId).toBe(worktree.id);
    expect(events.some((event) => event.type === "workspace")).toBe(true);
    report(project.rootPath, "subagent");
    report(project.rootPath, "claude-root", "old-generation");
    report("C:\\OtherRepo");
    await instance.flush();
    expect(instance.list()[0].worktreeId).toBe(worktree.id);
    report(project.rootPath);
    await instance.flush();
    expect(instance.list()[0].worktreeId).toBeUndefined();
    expect((await instance.state()).state.sessions[session.id]).not.toHaveProperty("worktreeId");
    expect(worker.create).toHaveBeenCalledTimes(1);
  });

  it("keeps root sessions' persisted shape unchanged — no worktreeId key at all", async () => {
    const root = await tempRoot();
    const { instance } = worktreeCoordinator(root);
    await instance.initialize();

    await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });

    const raw = JSON.parse(await fs.readFile(path.join(root, "state.json"), "utf8"));
    expect(Object.keys(raw.sessions["session-1"])).not.toContain("worktreeId");
  });

  it("refuses to resume a session whose worktree is gone instead of landing in the wrong tree", async () => {
    const root = await tempRoot();
    const before = worktreeCoordinator(root);
    await before.instance.initialize();
    const session = await before.instance.create({
      projectId: project.id,
      kind: "powershell",
      worktreeId: worktree.id,
      cols: 80,
      rows: 24,
    });
    before.worker.emit({ type: "exit", sessionId: session.id, exitCode: 0 });
    await before.instance.flush();

    const after = worktreeCoordinator(root, { worktreeGone: true });
    await after.instance.initialize();

    await expect(after.instance.resume({ sessionId: session.id, cols: 80, rows: 24 })).rejects.toThrow(
      /unknown worktree/i,
    );
    expect(after.worker.create).not.toHaveBeenCalled();
  });

  it("persists the grid panes, refuses unknown sessions, and drops removed ones", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    const { instance } = worktreeCoordinator(root);
    await instance.initialize();
    const first = await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });
    const second = await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });

    await instance.setVisibleSessions([first.id, second.id]);
    expect((await readAppState({ statePath })).state.visibleSessionIds).toEqual([first.id, second.id]);
    await expect(instance.setVisibleSessions(["missing"])).rejects.toThrow(/unknown terminal session/i);
    const tooMany = Array.from({ length: 13 }, (_, index) => `session-${index}`);
    await expect(instance.setVisibleSessions(tooMany)).rejects.toThrow(/at most 12/i);

    await instance.remove(first.id);
    expect((await readAppState({ statePath })).state.visibleSessionIds).toEqual([second.id]);

    await instance.remove(second.id);
    const raw = JSON.parse(await fs.readFile(statePath, "utf8"));
    expect(Object.keys(raw)).not.toContain("visibleSessionIds");
  });

  it("persists the saved grids, empties slots whose session is gone, and keeps the rest in place", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    const { instance } = worktreeCoordinator(root);
    await instance.initialize();
    const first = await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });
    const second = await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });

    await instance.setSlotViews({
      folderViews: { [project.id]: { layoutId: "3-main-right", slots: [first.id, null, second.id] } },
      workspace: { layoutId: "6-grid", slots: [first.id] },
      hiddenPanes: { layoutId: "solo", slots: [second.id] },
    });
    const saved = (await readAppState({ statePath })).state;
    expect(saved.folderViews).toEqual({
      [project.id]: { layoutId: "3-main-right", slots: [first.id, null, second.id] },
    });
    expect(saved.workspace).toEqual({ layoutId: "6-grid", slots: [first.id] });
    expect(saved.hiddenPanes).toEqual({ layoutId: "solo", slots: [second.id] });

    // A stale save naming a session that has since gone clears that slot instead of failing.
    await instance.setSlotViews({
      folderViews: { [project.id]: { layoutId: "2-col", slots: ["missing", first.id] } },
      workspace: { layoutId: "solo", slots: [] },
      hiddenPanes: { layoutId: "solo", slots: [] },
    });
    expect((await readAppState({ statePath })).state.folderViews).toEqual({
      [project.id]: { layoutId: "2-col", slots: [null, first.id] },
    });

    await instance.setSlotViews({
      folderViews: { [project.id]: { layoutId: "2-col", slots: [first.id, second.id] } },
      workspace: { layoutId: "2-col", slots: [first.id, second.id] },
      hiddenPanes: { layoutId: "solo", slots: [] },
    });
    await instance.remove(first.id);
    const afterRemoval = (await readAppState({ statePath })).state;
    expect(afterRemoval.folderViews?.[project.id].slots).toEqual([null, second.id]);
    expect(afterRemoval.workspace?.slots).toEqual([null, second.id]);
  });

  it("keeps the hidden shelf's sessions in memory and tells listeners only when that set changes", async () => {
    const root = await tempRoot();
    const { instance } = worktreeCoordinator(root);
    await instance.initialize();
    const first = await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });
    const second = await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });
    const changed = vi.fn();
    instance.onShelvesChanged(changed);

    await instance.setSlotViews({
      folderViews: {},
      workspace: { layoutId: "auto", slots: [first.id] },
      hiddenPanes: { layoutId: "auto", slots: [second.id, "file:project:p:README.md", "missing"] },
    });
    expect([...instance.hiddenSessionIds()]).toEqual([second.id]);
    expect(changed).toHaveBeenCalledTimes(1);

    // A layout-only save leaves the hidden set as it was.
    await instance.setSlotViews({
      folderViews: {},
      workspace: { layoutId: "2-col", slots: [first.id] },
      hiddenPanes: { layoutId: "solo", slots: [second.id] },
    });
    expect(changed).toHaveBeenCalledTimes(1);

    // A restart picks the set back up from state.json.
    const { instance: restarted } = worktreeCoordinator(root);
    await restarted.initialize();
    expect([...restarted.hiddenSessionIds()]).toEqual([second.id]);

    await instance.setSlotViews({
      folderViews: {},
      workspace: { layoutId: "auto", slots: [first.id, second.id] },
      hiddenPanes: { layoutId: "auto", slots: [] },
    });
    expect(instance.hiddenSessionIds().size).toBe(0);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("removes only the worktree's sessions, leaving root sessions alone", async () => {
    const root = await tempRoot();
    const { instance } = worktreeCoordinator(root);
    await instance.initialize();
    const inWorktree = await instance.create({
      projectId: project.id,
      kind: "powershell",
      worktreeId: worktree.id,
      cols: 80,
      rows: 24,
    });
    const atRoot = await instance.create({ projectId: project.id, kind: "powershell", cols: 80, rows: 24 });

    await instance.removeWorktreeSessions(worktree.id);

    expect(instance.list().map((session) => session.id)).toEqual([atRoot.id]);
    expect(instance.list()[0].id).not.toBe(inWorktree.id);
  });

  it("persists shell OSC cwd and resumes inside that subdirectory when it still exists under the project root", async () => {
    const root = await tempRoot();
    const projectRoot = path.join(root, "repo");
    const subDir = path.join(projectRoot, "packages", "web");
    await fs.mkdir(subDir, { recursive: true });
    let activeProjectRoot = projectRoot;
    const worker = new FakeWorker();
    const makeCoord = (w: FakeWorker) =>
      new TerminalCoordinator({
        worker: w,
        statePath: path.join(root, "state.json"),
        logDir: path.join(root, "logs"),
        claudeSettingsPath: path.join(root, "claude-settings.json"),
        getProject: async (id) =>
          id === "project-1"
            ? { ...project, id: "project-1", rootPath: activeProjectRoot }
            : null,
        getAgent: (id) => BUILTIN_AGENTS[id as keyof typeof BUILTIN_AGENTS] ?? null,
        toolSessionCwd: () => root,
        getExecutables: async () => ({
          agents: { claude: "claude", codex: "codex", agy: "agy", powershell: "powershell.exe", bash: "bash" },
          vscode: null,
        }),
        env: {},
        idFactory: () => "shell-cwd-1",
        now: () => "2026-01-01T00:00:00.000Z",
      });

    const first = makeCoord(worker);
    await first.initialize();
    const session = await first.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    worker.emit({ type: "cwd", sessionId: session.id, cwd: subDir });
    await until(() => first.list()[0]?.cwd === subDir, "shell cwd updated");
    await first.shutdown();

    // Subdirectory exists inside project root -> resumes in subDir.
    const worker2 = new FakeWorker();
    const second = makeCoord(worker2);
    await second.initialize();
    await second.resume({ sessionId: session.id, cols: 80, rows: 24 });
    expect(worker2.create).toHaveBeenCalledWith(expect.objectContaining({ cwd: subDir }));
    await second.shutdown();

    // Subdirectory removed -> falls back to projectRoot.
    await fs.rm(subDir, { recursive: true, force: true });
    const worker3 = new FakeWorker();
    const third = makeCoord(worker3);
    await third.initialize();
    await third.resume({ sessionId: session.id, cols: 80, rows: 24 });
    expect(worker3.create).toHaveBeenCalledWith(expect.objectContaining({ cwd: projectRoot }));
    await third.shutdown();

    // Project relinked to a new root -> falls back to new root even if old subdir exists.
    await fs.mkdir(subDir, { recursive: true });
    const movedRoot = path.join(root, "moved-repo");
    await fs.mkdir(movedRoot, { recursive: true });
    activeProjectRoot = movedRoot;
    const worker4 = new FakeWorker();
    const fourth = makeCoord(worker4);
    await fourth.initialize();
    // Manually persist old subDir again to simulate saved state from before relink.
    const resumed = await fourth.resume({ sessionId: session.id, cols: 80, rows: 24 });
    expect(resumed.cwd).toBe(movedRoot);
    expect(worker4.create).toHaveBeenCalledWith(expect.objectContaining({ cwd: movedRoot }));
  });

  it("keeps project root path spelling when OSC cwd reports the same directory or a subdirectory via alias", async () => {
    const root = await tempRoot();
    const realProjectRoot = path.join(root, "real-repo");
    const subDir = path.join(realProjectRoot, "sub");
    const aliasProjectRoot = path.join(root, "alias-repo");
    await fs.mkdir(subDir, { recursive: true });
    await fs.symlink(realProjectRoot, aliasProjectRoot, process.platform === "win32" ? "junction" : "dir");

    const worker = new FakeWorker();
    const coord = new TerminalCoordinator({
      worker,
      statePath: path.join(root, "state.json"),
      logDir: path.join(root, "logs"),
      claudeSettingsPath: path.join(root, "claude-settings.json"),
      getProject: async (id) => (id === "project-1" ? { ...project, id: "project-1", rootPath: aliasProjectRoot } : null),
      getAgent: (id) => BUILTIN_AGENTS[id as keyof typeof BUILTIN_AGENTS] ?? null,
      toolSessionCwd: () => root,
      getExecutables: async () => ({
        agents: { claude: "claude", codex: "codex", agy: "agy", powershell: "powershell.exe", bash: "bash" },
        vscode: null,
      }),
      env: {},
      idFactory: () => "shell-alias-1",
      now: () => "2026-01-01T00:00:00.000Z",
    });
    await coord.initialize();
    const workspaceEvents = vi.fn();
    coord.onEvent((event) => {
      if (event.type === "workspace") workspaceEvents(event);
    });

    const session = await coord.create({ projectId: "project-1", kind: "powershell", cols: 80, rows: 24 });
    // Same real directory reported via real path -> ignored, no churn.
    worker.emit({ type: "cwd", sessionId: session.id, cwd: realProjectRoot });
    await coord.flush();
    expect(coord.list()[0]?.cwd).toBe(aliasProjectRoot);
    expect(workspaceEvents).not.toHaveBeenCalled();

    // Subdirectory reported via real path -> rebased under aliasProjectRoot.
    worker.emit({ type: "cwd", sessionId: session.id, cwd: subDir });
    await until(() => workspaceEvents.mock.calls.length === 1, "rebased subdir cwd");
    expect(coord.list()[0]?.cwd).toBe(path.join(aliasProjectRoot, "sub"));
    expect(workspaceEvents).toHaveBeenCalledTimes(1);
  });
});
