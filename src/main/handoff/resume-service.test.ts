import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionView } from "../../shared/api-types";
import type {
  CrossPcClaim,
  CrossPcReadResult,
  PcHandoffFile,
  ResumeAgentOption,
  ResumePlan,
} from "../../shared/cross-pc-types";
import type { GitContext } from "../../shared/handoff-types";
import type { ProjectRegistryV1, SharedProject } from "../../shared/project-types";
import type { WorkProjectRepoSync } from "../../shared/repo-sync-types";
import type { GitWorkspaceView } from "../../shared/worktree-types";
import type { DeliveryRecord } from "../../shared/delivery-types";
import { RESUME_SYNC_WAIT_MS, RESUME_TOKEN_TTL_MS, ResumeService } from "./resume-service";

const HOST = "other-host-1";
const SID = "sess-1";
const ROOT = path.resolve("/work/app");
const WT = path.resolve("/work/app-wt/feat-x");
const OTHER_ROOT = path.resolve("/work/other");
const T0 = Date.parse("2026-12-07T12:00:00.000Z");

function projectOf(id: string, rootPath: string): SharedProject {
  return {
    id,
    rootPath,
    displayName: null,
    sources: ["manual"],
    providerRefs: { claude: [], codex: [] },
    status: null,
    memo: "",
    tracks: [],
    hidden: false,
    order: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function handoffOf(options: { kind?: string; branch?: string | null; remote?: string | null } = {}): PcHandoffFile {
  const branch = options.branch === undefined ? "feat/x" : options.branch;
  const remote = options.remote === undefined ? "https://github.com/me/app.git" : options.remote;
  return {
    format: "multi-cli-work-handoff",
    version: 1,
    hostId: HOST,
    pcName: "회사-노트북",
    writtenAt: "2026-12-07T09:00:00.000Z",
    session: {
      sessionId: SID,
      kind: options.kind ?? "claude",
      provider: "claude",
      label: "로그인 버그",
      status: "idle",
      lastActivityAt: "2026-12-07T08:59:00.000Z",
      closedAt: null,
      project: { name: "app", path: "dev/app", pathKind: "logical" },
      workProject: null,
      git: null,
      lastPrompt: null,
      lastReplyAt: null,
    },
    lastPrompt: null,
    lastReply: null,
    replyMatchesPrompt: false,
    git:
      branch === null
        ? null
        : { branch, head: "abc123", changedFiles: [], changedCount: 0, ahead: 0, behind: 0, remote },
    authored: null,
  };
}

function workspaceOf(partial: Partial<GitWorkspaceView> & Pick<GitWorkspaceView, "projectId" | "path">): GitWorkspaceView {
  const kind = partial.kind ?? "worktree";
  return {
    workspaceKey: `${kind}:${partial.path}`,
    kind,
    worktreeId: kind === "main" ? null : "w1",
    branch: null,
    head: "h",
    changedFileCount: 0,
    availability: "available",
    lockedReason: null,
    prunableReason: null,
    ...partial,
  };
}

function gitOf(branch: string, changedCount: number | null = 0): GitContext {
  return { branch, head: "h", changedFiles: [], changedCount, ahead: null, behind: null, remote: null };
}

function reportOf(result: Partial<WorkProjectRepoSync["report"]["results"][number]>): WorkProjectRepoSync {
  return {
    source: "fallback",
    report: {
      schemaVersion: 1,
      startedAt: "2026-12-07T12:00:00.000Z",
      finishedAt: "2026-12-07T12:00:01.000Z",
      results: [{ path: ROOT, status: "up-to-date", finishedAt: "2026-12-07T12:00:01.000Z", cached: false, ...result }],
      pending: [],
      summary: "",
    },
  };
}

function claimOf(sourceSessionId: string): CrossPcClaim {
  return {
    sourceHostId: HOST,
    sourceSessionId,
    claimedAt: "2026-12-06T21:03:00.000Z",
    sourceLastActivityAt: "2026-12-06T20:00:00.000Z",
    byHostId: "home-host",
    byPcName: "집-데스크톱",
  };
}

interface SetupOptions {
  read?: CrossPcReadResult | null | (() => Promise<CrossPcReadResult | null>);
  projects?: SharedProject[];
  owner?: (rootPath: string) => { projectId: string; worktreeId: string | null } | null;
  workspaces?: GitWorkspaceView[] | (() => Promise<never>);
  git?: Record<string, GitContext>;
  agents?: ResumeAgentOption[] | (() => Promise<never>);
  sync?: () => Promise<WorkProjectRepoSync | null>;
  create?: () => Promise<TerminalSessionView>;
  claims?: CrossPcClaim[];
  recordClaim?: () => Promise<boolean>;
  chosen?: string | null;
}

function setup(options: SetupOptions = {}) {
  let clock = T0;
  const projects = [...(options.projects ?? [projectOf("p1", ROOT)])];
  const order: string[] = [];
  const readResult = options.read === undefined ? { file: handoffOf(), localPath: ROOT } : options.read;
  const crossPc = {
    read: vi.fn(typeof readResult === "function" ? readResult : async () => structuredClone(readResult)),
    claims: vi.fn(() => options.claims ?? []),
    recordClaim: vi.fn(
      options.recordClaim ??
        (async () => {
          order.push("claim");
          return true;
        }),
    ),
  };
  const workspaces = options.workspaces;
  const worktrees = {
    ownerForPath: vi.fn(async (rootPath: string, _projects: SharedProject[]) => options.owner?.(rootPath) ?? null),
    sync: vi.fn(
      typeof workspaces === "function"
        ? workspaces
        : async (_projects: SharedProject[]) => ({ workspaces: workspaces ?? [], warnings: {} }),
    ),
  };
  const registerManualFolder = vi.fn(async (rootPath: string, _displayName: string): Promise<ProjectRegistryV1> => {
    projects.push(projectOf("registered", rootPath));
    return {
      schemaVersion: 1,
      updatedAt: "2026-12-07T12:00:00.000Z",
      projects: Object.fromEntries(projects.map((project) => [project.id, project])),
    };
  });
  const syncPaths = vi.fn(async (_label: string, _paths: string[], _request: { force: boolean; waitMs?: number }) =>
    options.sync ? options.sync() : reportOf({ status: "updated", commits: 3 }),
  );
  const create = vi.fn(async (input: { projectId: string }) => {
    if (options.create) return options.create();
    order.push("create");
    return { id: "new-session", projectId: input.projectId } as unknown as TerminalSessionView;
  });
  const enqueue = vi.fn(
    async (request: { to: string; text: string; from?: string | null; raw?: boolean }) =>
      ({ id: "d1", ...request }) as unknown as DeliveryRecord,
  );
  const recordDirect = vi.fn(async () => undefined);
  const chooseDirectory = vi.fn(async () => (options.chosen === undefined ? null : options.chosen));
  const git = options.git ?? { [ROOT]: gitOf("feat/x", 2) };
  const readGitContext = vi.fn(async (cwd: string) => git[cwd] ?? null);
  const service = new ResumeService({
    crossPc,
    worktrees,
    projects: async () => [...projects],
    registerManualFolder,
    repoSync: { syncPaths },
    agents: async () =>
      typeof options.agents === "function"
        ? options.agents()
        : options.agents ?? [
        { id: "claude", label: "Claude", available: true },
        { id: "codex", label: "Codex", available: true },
        { id: "powershell", label: "PowerShell", available: true },
        { id: "gemini", label: "Gemini", available: false },
      ],
    spawn: { create, delivery: { enqueue }, board: { recordDirect } },
    chooseDirectory,
    readGitContext,
    now: () => clock,
  });
  return {
    service,
    crossPc,
    worktrees,
    registerManualFolder,
    syncPaths,
    create,
    enqueue,
    chooseDirectory,
    order,
    advance(ms: number) {
      clock += ms;
    },
  };
}

function ready(plan: ResumePlan | null): Extract<ResumePlan, { state: "ready" }> {
  if (plan?.state !== "ready") throw new Error(`expected a ready plan, got ${JSON.stringify(plan)}`);
  return plan;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ResumeService.plan", () => {
  it("returns not-arrived when the handoff has not arrived", async () => {
    const h = setup({ read: null });
    expect(await h.service.plan(HOST, SID)).toEqual({ state: "not-arrived" });
  });

  it("returns not-arrived when reading the handoff throws", async () => {
    const h = setup({ read: async () => Promise.reject(new Error("drive gone")) });
    expect(await h.service.plan(HOST, SID)).toEqual({ state: "not-arrived" });
  });

  it("returns missing with a clone command when the folder is absent and the handoff has a remote", async () => {
    const h = setup({ read: { file: handoffOf(), localPath: null } });
    expect(await h.service.plan(HOST, SID)).toEqual({
      state: "missing",
      cloneCommand: "git clone https://github.com/me/app.git",
      claims: [],
    });
  });

  it("returns missing without a clone command when there is no plain remote", async () => {
    const none = setup({ read: { file: handoffOf({ remote: null }), localPath: null } });
    expect(await none.service.plan(HOST, SID)).toMatchObject({ state: "missing", cloneCommand: null });
    const noGit = setup({ read: { file: handoffOf({ branch: null }), localPath: null } });
    expect(await noGit.service.plan(HOST, SID)).toMatchObject({ state: "missing", cloneCommand: null });
    const shell = setup({ read: { file: handoffOf({ remote: "https://x/a.git; rm -rf ~" }), localPath: null } });
    expect(await shell.service.plan(HOST, SID)).toMatchObject({ state: "missing", cloneCommand: null });
    const option = setup({ read: { file: handoffOf({ remote: "--upload-pack=evil" }), localPath: null } });
    expect(await option.service.plan(HOST, SID)).toMatchObject({ state: "missing", cloneCommand: null });
  });

  it("opens at the root of the registered project for the resolved path when it has the source branch", async () => {
    const h = setup();
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.here).toEqual({
      openPath: ROOT,
      openKind: "root",
      branch: "feat/x",
      branchMismatch: null,
      changedCount: 2,
    });
    expect(plan.register).toBe(false);
    expect(plan.token).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("uses the project ownerForPath reports for the folder", async () => {
    const h = setup({
      read: { file: handoffOf(), localPath: WT },
      projects: [projectOf("p1", ROOT), projectOf("p2", OTHER_ROOT)],
      owner: (rootPath) => (rootPath === WT ? { projectId: "p2", worktreeId: "w9" } : null),
      git: { [OTHER_ROOT]: gitOf("feat/x", 0) },
    });
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.register).toBe(false);
    expect(plan.here.openPath).toBe(OTHER_ROOT);
    await h.service.resume(plan.token, "claude");
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p2" }));
  });

  it("opens a worktree of the same project on the source branch when the root has another branch", async () => {
    const h = setup({
      workspaces: [
        workspaceOf({ projectId: "p1", path: ROOT, kind: "main", branch: "main" }),
        workspaceOf({ projectId: "p2", path: path.resolve("/work/x"), branch: "feat/x", worktreeId: "other" }),
        workspaceOf({ projectId: "p1", path: path.resolve("/work/gone"), branch: "feat/x", worktreeId: "gone", availability: "missing" }),
        workspaceOf({ projectId: "p1", path: WT, branch: "feat/x", worktreeId: "w1" }),
      ],
      git: { [ROOT]: gitOf("main", 0), [WT]: gitOf("feat/x", 5) },
    });
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.here).toEqual({
      openPath: WT,
      openKind: "worktree",
      branch: "feat/x",
      branchMismatch: null,
      changedCount: 5,
    });
    await h.service.resume(plan.token, "claude");
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", worktreeId: "w1" }));
    expect(h.syncPaths).toHaveBeenCalledWith(expect.any(String), [WT], { force: true, waitMs: RESUME_SYNC_WAIT_MS });
  });

  it("opens at the root with a branch mismatch when no available checkout has the source branch", async () => {
    const h = setup({
      workspaces: [
        workspaceOf({ projectId: "p1", path: ROOT, kind: "main", branch: "main" }),
        workspaceOf({ projectId: "p1", path: WT, branch: "feat/x", worktreeId: "w1", availability: "missing" }),
      ],
      git: { [ROOT]: gitOf("main", 1) },
    });
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.here).toEqual({
      openPath: ROOT,
      openKind: "root",
      branch: "main",
      branchMismatch: { source: "feat/x", local: "main" },
      changedCount: 1,
    });
    await h.service.resume(plan.token, "claude");
    const input = h.create.mock.calls[0][0];
    expect(input).not.toHaveProperty("worktreeId");
    expect(h.enqueue.mock.calls[0][0].text).toContain("- 브랜치 다름: 원래 feat/x, 이 PC main. 브랜치는 바꾸지 않았다.");
  });

  it("falls back to the root when the worktree list cannot be read", async () => {
    const h = setup({
      workspaces: async () => Promise.reject(new Error("registry locked")),
      git: { [ROOT]: gitOf("main", 0) },
    });
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.here).toMatchObject({ openPath: ROOT, openKind: "root", branchMismatch: { source: "feat/x", local: "main" } });
  });

  it("marks an unregistered folder for registration and opens it as is", async () => {
    const h = setup({ projects: [projectOf("p2", OTHER_ROOT)], git: { [ROOT]: gitOf("feat/x", 0) } });
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.register).toBe(true);
    expect(plan.here).toMatchObject({ openPath: ROOT, openKind: "root", branchMismatch: null });
    expect(h.registerManualFolder).not.toHaveBeenCalled();
  });

  it("returns this session's claims, the source agent as the default and every agent", async () => {
    const h = setup({
      read: { file: handoffOf({ kind: "codex" }), localPath: ROOT },
      claims: [claimOf(SID), claimOf("someone-else")],
    });
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.claims).toEqual([claimOf(SID)]);
    expect(plan.defaultAgent).toBe("codex");
    expect(plan.agents.map((agent) => [agent.id, agent.available])).toEqual([
      ["claude", true],
      ["codex", true],
      ["powershell", true],
      ["gemini", false],
    ]);
  });

  it("still plans when the agent list cannot be read", async () => {
    const h = setup({ agents: async () => Promise.reject(new Error("agents.json unreadable")) });
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.agents).toEqual([]);
    expect(plan.defaultAgent).toBe("claude");
  });

  it("defaults to Claude for a shell session and to an available agent when the source's is not", async () => {
    const shell = setup({ read: { file: handoffOf({ kind: "powershell" }), localPath: ROOT } });
    expect(ready(await shell.service.plan(HOST, SID)).defaultAgent).toBe("claude");
    const unavailable = setup({ read: { file: handoffOf({ kind: "gemini" }), localPath: ROOT } });
    expect(ready(await unavailable.service.plan(HOST, SID)).defaultAgent).toBe("claude");
  });
});

describe("ResumeService.resume", () => {
  it("syncs the open location with force, opens the session and hands it the resume prompt", async () => {
    const h = setup();
    const plan = ready(await h.service.plan(HOST, SID));
    const result = await h.service.resume(plan.token, "codex");
    expect(result).toEqual({ sessionId: "new-session", sync: { state: "updated", commits: 3 } });
    expect(h.syncPaths).toHaveBeenCalledWith("app", [ROOT], { force: true, waitMs: RESUME_SYNC_WAIT_MS });
    expect(RESUME_SYNC_WAIT_MS).toBe(10_000);
    const input = h.create.mock.calls[0][0];
    expect(input).toEqual({ projectId: "p1", kind: "codex", cols: 80, rows: 24 });
    const delivery = h.enqueue.mock.calls[0][0];
    expect(delivery).toMatchObject({ to: "new-session", from: null, raw: true });
    expect(delivery.text).toContain("## 이 PC 상태");
    expect(delivery.text).toContain("- 최신화: 3커밋 fast-forward");
    expect(delivery.text).toContain("- 이 PC의 커밋 안 한 변경: 2개");
  });

  it("opens the session after 10 seconds without the sync result", async () => {
    vi.useFakeTimers();
    const h = setup({ sync: () => new Promise<never>(() => undefined) });
    const plan = ready(await h.service.plan(HOST, SID));
    let settled = false;
    const pending = h.service.resume(plan.token, "claude").finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.sync).toEqual({ state: "unknown" });
    expect(h.enqueue.mock.calls[0][0].text).toContain("- 최신화: 최신화 확인 못 함");
  });

  it("opens the session when the sync fails", async () => {
    const h = setup({ sync: async () => Promise.reject(new Error("hm crashed")) });
    const plan = ready(await h.service.plan(HOST, SID));
    expect((await h.service.resume(plan.token, "claude")).sync).toEqual({ state: "unknown" });
  });

  it("rejects a token used twice", async () => {
    const h = setup();
    const plan = ready(await h.service.plan(HOST, SID));
    await h.service.resume(plan.token, "claude");
    await expect(h.service.resume(plan.token, "claude")).rejects.toThrow();
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("rejects an expired or unknown token", async () => {
    const h = setup();
    const plan = ready(await h.service.plan(HOST, SID));
    h.advance(RESUME_TOKEN_TTL_MS + 1);
    await expect(h.service.resume(plan.token, "claude")).rejects.toThrow();
    await expect(h.service.resume("00000000-0000-4000-8000-000000000000", "claude")).rejects.toThrow();
    expect(RESUME_TOKEN_TTL_MS).toBe(10 * 60 * 1000);
    expect(h.syncPaths).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("rejects an agent this PC cannot run", async () => {
    const h = setup();
    const plan = ready(await h.service.plan(HOST, SID));
    await expect(h.service.resume(plan.token, "gemini")).rejects.toThrow();
    await expect(
      h.service.resume(ready(await h.service.plan(HOST, SID)).token, "nope"),
    ).rejects.toThrow();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("registers an unregistered folder when resuming", async () => {
    const h = setup({ projects: [projectOf("p2", OTHER_ROOT)], git: { [ROOT]: gitOf("feat/x", 0) } });
    const plan = ready(await h.service.plan(HOST, SID));
    await h.service.resume(plan.token, "claude");
    expect(h.registerManualFolder).toHaveBeenCalledWith(ROOT, "app");
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: "registered" }));
  });

  it("opens in the project ownerForPath finds at resume time instead of registering", async () => {
    let owner: { projectId: string; worktreeId: string | null } | null = null;
    const h = setup({
      projects: [projectOf("p2", OTHER_ROOT)],
      owner: () => owner,
      git: { [ROOT]: gitOf("feat/x", 0) },
    });
    const plan = ready(await h.service.plan(HOST, SID));
    expect(plan.register).toBe(true);
    owner = { projectId: "p2", worktreeId: "w7" };
    await h.service.resume(plan.token, "claude");
    expect(h.registerManualFolder).not.toHaveBeenCalled();
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p2", worktreeId: "w7" }));
  });

  it("records a claim for the source session only after the session opens", async () => {
    const h = setup();
    const plan = ready(await h.service.plan(HOST, SID));
    h.advance(5_000);
    await h.service.resume(plan.token, "claude");
    expect(h.order).toEqual(["create", "claim"]);
    expect(h.crossPc.recordClaim).toHaveBeenCalledWith({
      sourceHostId: HOST,
      sourceSessionId: SID,
      claimedAt: new Date(T0 + 5_000).toISOString(),
      sourceLastActivityAt: "2026-12-07T08:59:00.000Z",
    });
  });

  it("leaves no claim when the session cannot be created", async () => {
    const h = setup({ create: async () => Promise.reject(new Error("PTY를 열지 못했습니다")) });
    const plan = ready(await h.service.plan(HOST, SID));
    await expect(h.service.resume(plan.token, "claude")).rejects.toThrow("PTY를 열지 못했습니다");
    expect(h.crossPc.recordClaim).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("still resumes when the claim is not written", async () => {
    const off = setup({ recordClaim: async () => false });
    const offPlan = ready(await off.service.plan(HOST, SID));
    await expect(off.service.resume(offPlan.token, "claude")).resolves.toMatchObject({ sessionId: "new-session" });
    const failing = setup({ recordClaim: async () => Promise.reject(new Error("disk full")) });
    const failingPlan = ready(await failing.service.plan(HOST, SID));
    await expect(failing.service.resume(failingPlan.token, "claude")).resolves.toMatchObject({ sessionId: "new-session" });
  });
});

describe("ResumeService.chooseFolder", () => {
  it("remembers the chosen folder for the session and plans with it", async () => {
    const h = setup({ read: { file: handoffOf(), localPath: null }, chosen: ROOT });
    expect(await h.service.plan(HOST, SID)).toMatchObject({ state: "missing" });
    const plan = ready(await h.service.chooseFolder(HOST, SID));
    expect(plan.here.openPath).toBe(ROOT);
    expect(ready(await h.service.plan(HOST, SID)).here.openPath).toBe(ROOT);
    expect(await h.service.plan(HOST, "another-session")).toMatchObject({ state: "missing" });
  });

  it("returns null when the dialog is cancelled", async () => {
    const h = setup({ read: { file: handoffOf(), localPath: null }, chosen: null });
    expect(await h.service.chooseFolder(HOST, SID)).toBeNull();
  });
});
