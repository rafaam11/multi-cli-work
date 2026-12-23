// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedProject } from "../../shared/project-types";
import { readGitDiff } from "./git-diff";
import type { SharedWorktree } from "../../shared/worktree-types";
import { normalizeWorkspacePath } from "./git-worktree";
import { addWorktreeEntry, parseWorktreeRegistry, readWorktreeRegistry } from "./worktree-registry";
import { WorktreeService } from "./worktree-service";

const execFileAsync = promisify(execFile);

let tempRoot: string;
let repoRoot: string;
let registryPath: string;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execFileAsync(
    "git",
    ["-c", "user.email=test@example.com", "-c", "user.name=Test", ...args],
    { cwd, windowsHide: true },
  );
  return result.stdout;
}

function project(): SharedProject {
  return {
    id: "project-1",
    rootPath: repoRoot,
    displayName: "Repo",
    sources: ["manual"],
    providerRefs: { claude: [], codex: [] },
    status: null,
    memo: "",
    tracks: [],
    hidden: false,
    order: null,
    createdAt: "2026-07-13T00:00:00.000Z",
    updatedAt: "2026-07-13T00:00:00.000Z",
  };
}

function service(
  removeWorktreeSessions = vi.fn(async () => undefined),
  hasWorktreeSessions?: (id: string) => boolean | Promise<boolean>,
  stopWorktreeSessions = vi.fn(async () => undefined),
  requireSessionControl?: (id: string) => void,
) {
  let nextId = 0;
  return {
    removeWorktreeSessions,
    stopWorktreeSessions,
    service: new WorktreeService({
      registryPath,
      getProject: async (projectId) => (projectId === "project-1" ? project() : null),
      removeWorktreeSessions,
      stopWorktreeSessions,
      ...(hasWorktreeSessions ? { hasWorktreeSessions } : {}),
      ...(requireSessionControl ? { requireSessionControl } : {}),
      idFactory: () => `worktree-${++nextId}`,
      now: () => "2026-07-13T01:00:00.000Z",
    }),
  };
}

/** 앱 밖(에이전트·git)에서 만든 워크트리를 동기화로 들인다. 앱이 워크트리를 아는 길은 이것뿐이다. */
async function discover(worktrees: WorktreeService, branch: string): Promise<SharedWorktree> {
  const worktreePath = path.join(tempRoot, "outside", branch);
  await git(repoRoot, "worktree", "add", "-b", branch, worktreePath);
  const { workspaces } = await worktrees.sync([project()]);
  const found = workspaces.find((workspace) => normalizeWorkspacePath(workspace.path) === normalizeWorkspacePath(worktreePath));
  return (await worktrees.get(found!.worktreeId!))!;
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-worktree-"));
  repoRoot = path.join(tempRoot, "repo");
  registryPath = path.join(tempRoot, "registry", "worktrees.json");
  await fs.mkdir(repoRoot, { recursive: true });
  await git(repoRoot, "init", "-b", "main");
  await fs.writeFile(path.join(repoRoot, "readme.md"), "hello\n", "utf8");
  await git(repoRoot, "add", ".");
  await git(repoRoot, "commit", "-m", "init");
});

afterEach(async () => {
  // Windows briefly holds handles after git exits; plain rm intermittently fails with EBUSY.
  await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// Every case here runs real git, several times over; a Windows runner can take seconds per call.
describe("worktree service against a real repo", { timeout: 30_000 }, () => {
  it("resolves session cwd inside a newly created worktree and rejects unrelated repositories", async () => {
    const { service: worktrees } = service();
    const externalPath = path.join(tempRoot, "external");
    await git(repoRoot, "worktree", "add", "-b", "external", externalPath);
    const nested = path.join(externalPath, "src");
    await fs.mkdir(nested);
    const location = await worktrees.resolveSessionWorkspace(project().id, nested, [project()]);
    expect(location?.worktreeId).toBeTruthy();
    expect(location?.cwd).toBe(nested);
    expect(await fs.realpath((await worktrees.get(location!.worktreeId!))!.path)).toBe(await fs.realpath(externalPath));
    expect(await worktrees.resolveSessionWorkspace(project().id, repoRoot, [project()])).toEqual({ cwd: repoRoot });
    const unrelated = path.join(tempRoot, "unrelated");
    await fs.mkdir(unrelated);
    await git(unrelated, "init");
    expect(await worktrees.resolveSessionWorkspace(project().id, unrelated, [project()])).toBeNull();
  });
  it("discovers external worktrees and reuses their registry id", async () => {
    const { service: worktrees } = service();
    const externalPath = path.join(tempRoot, "외부 worktree");
    await git(repoRoot, "worktree", "add", "-b", "external", externalPath);

    const first = await worktrees.sync([project()]);
    const discovered = first.workspaces.find(
      (workspace) => normalizeWorkspacePath(workspace.path) === normalizeWorkspacePath(externalPath),
    );
    expect(discovered).toMatchObject({ kind: "worktree", branch: "external", availability: "available" });

    const second = await worktrees.sync([project()]);
    expect(
      second.workspaces.find(
        (workspace) => normalizeWorkspacePath(workspace.path) === normalizeWorkspacePath(externalPath),
      )?.worktreeId,
    ).toBe(discovered?.worktreeId);
    await expect(worktrees.ownerForPath(externalPath, [project()])).resolves.toEqual({
      projectId: "project-1",
      worktreeId: discovered?.worktreeId,
    });
  });

  it("refreshes an existing registry entry after an external branch checkout", async () => {
    const { service: worktrees } = service();
    const found = await discover(worktrees, "before");
    await git(found.path, "checkout", "-b", "after");

    await worktrees.sync([project()]);
    expect(await worktrees.get(found.id)).toMatchObject({ id: found.id, path: found.path, branch: "after" });
  });

  it("removes a clean worktree after stopping its sessions", async () => {
    const stopWorktreeSessions = vi.fn(async () => undefined);
    let createdPath = "";
    const removeWorktreeSessions = vi.fn(async () => {
      await expect(fs.stat(createdPath)).rejects.toThrow();
      expect(stopWorktreeSessions).toHaveBeenCalled();
    });
    const { service: worktrees } = service(removeWorktreeSessions, undefined, stopWorktreeSessions);
    const created = await discover(worktrees, "feature-clean");
    createdPath = created.path;

    const result = await worktrees.remove(created.id, false);

    expect(result).toEqual({ removed: true });
    expect(stopWorktreeSessions).toHaveBeenCalledWith(created.id);
    expect(removeWorktreeSessions).toHaveBeenCalledWith(created.id);
    await expect(fs.stat(created.path)).rejects.toThrow();
    expect((await readWorktreeRegistry({ registryPath })).worktrees).toEqual({});
  });

  it("touches nothing while someone else controls one of its sessions", async () => {
    const refuse = vi.fn((_id: string) => { throw new Error("controlled elsewhere"); });
    const { service: worktrees, stopWorktreeSessions, removeWorktreeSessions } = service(undefined, undefined, undefined, refuse);
    const created = await discover(worktrees, "feature-controlled");

    await expect(worktrees.remove(created.id, true)).rejects.toThrow("controlled elsewhere");

    expect(refuse).toHaveBeenCalledWith(created.id);
    expect(stopWorktreeSessions).not.toHaveBeenCalled();
    expect(removeWorktreeSessions).not.toHaveBeenCalled();
    await expect(fs.stat(created.path)).resolves.toBeDefined();
  });

  it("keeps sessions and the registry when git removal fails after processes stop", async () => {
    const removeWorktreeSessions = vi.fn(async () => undefined);
    let createdPath = "";
    const stopWorktreeSessions = vi.fn(async (_id: string) => {
      await fs.writeFile(path.join(createdPath, "readme.md"), "changed after status\n", "utf8");
    });
    const { service: worktrees } = service(removeWorktreeSessions, undefined, stopWorktreeSessions);
    const created = await discover(worktrees, "feature-remove-fails");
    createdPath = created.path;

    await expect(worktrees.remove(created.id, false)).rejects.toThrow();

    expect(stopWorktreeSessions).toHaveBeenCalledWith(created.id);
    expect(removeWorktreeSessions).not.toHaveBeenCalled();
    expect((await readWorktreeRegistry({ registryPath })).worktrees[created.id]).toBeDefined();
  });

  it("retries session cleanup after Git already removed the worktree", async () => {
    const removeWorktreeSessions = vi.fn()
      .mockRejectedValueOnce(new Error("log cleanup failed"))
      .mockResolvedValueOnce(undefined);
    const { service: worktrees } = service(removeWorktreeSessions);
    const created = await discover(worktrees, "feature-cleanup-retry");

    await expect(worktrees.remove(created.id, false)).rejects.toThrow("log cleanup failed");
    await expect(fs.stat(created.path)).rejects.toThrow();
    expect((await readWorktreeRegistry({ registryPath })).worktrees[created.id]).toBeDefined();

    await expect(worktrees.remove(created.id, false)).resolves.toEqual({ removed: true });
    expect(removeWorktreeSessions).toHaveBeenCalledTimes(2);
    expect((await readWorktreeRegistry({ registryPath })).worktrees[created.id]).toBeUndefined();
  });

  it("aborts before stopping sessions when git status cannot be read", async () => {
    const removeWorktreeSessions = vi.fn(async () => undefined);
    const stopWorktreeSessions = vi.fn(async () => undefined);
    const { service: worktrees } = service(removeWorktreeSessions, undefined, stopWorktreeSessions);
    const created = await discover(worktrees, "feature-status-fails");
    await fs.rename(path.join(created.path, ".git"), path.join(created.path, ".git-missing"));

    await expect(worktrees.remove(created.id, false)).rejects.toThrow();

    expect(stopWorktreeSessions).not.toHaveBeenCalled();
    expect(removeWorktreeSessions).not.toHaveBeenCalled();
    expect((await readWorktreeRegistry({ registryPath })).worktrees[created.id]).toBeDefined();

    await expect(worktrees.remove(created.id, true)).rejects.toThrow();
    expect(stopWorktreeSessions).not.toHaveBeenCalled();
    expect(removeWorktreeSessions).not.toHaveBeenCalled();
  });

  it("refuses to remove a dirty worktree without touching its sessions, until forced", async () => {
    const removeWorktreeSessions = vi.fn(async () => undefined);
    const { service: worktrees } = service(removeWorktreeSessions);
    const created = await discover(worktrees, "feature-dirty");
    await fs.writeFile(path.join(created.path, "wip.txt"), "uncommitted\n", "utf8");

    const refused = await worktrees.remove(created.id, false);

    expect(refused).toEqual({ removed: false, reason: "dirty", message: expect.stringContaining("1개") });
    expect(removeWorktreeSessions).not.toHaveBeenCalled();
    expect((await fs.stat(created.path)).isDirectory()).toBe(true);

    const forced = await worktrees.remove(created.id, true);

    expect(forced).toEqual({ removed: true });
    expect(removeWorktreeSessions).toHaveBeenCalledWith(created.id);
    await expect(fs.stat(created.path)).rejects.toThrow();
  });

  it("refuses to remove a locked worktree", async () => {
    const { service: worktrees } = service();
    const created = await discover(worktrees, "feature-locked");
    await git(repoRoot, "worktree", "lock", "--reason", "test lock", created.path);

    await expect(worktrees.remove(created.id, false)).rejects.toThrow(/unlocked/i);
    expect((await fs.stat(created.path)).isDirectory()).toBe(true);
  });

  it("removes stale registry entries without sessions during sync", async () => {
    const { service: worktrees } = service();
    const created = await discover(worktrees, "feature-stale-sessionless");
    await git(repoRoot, "worktree", "remove", created.path);

    const snapshot = await worktrees.sync([project()]);

    expect(snapshot.workspaces.some((workspace) => workspace.worktreeId === created.id)).toBe(false);
    expect((await readWorktreeRegistry({ registryPath })).worktrees[created.id]).toBeUndefined();
  });

  it("keeps a worktree registered while a sync is in flight, under its original id", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let staleChecks = 0;
    // The stale entry parks the first sync inside this session check, holding it in flight while
    // a PR review registers its own checkout, an entry the sync's registry snapshot has never seen.
    const { service: worktrees } = service(undefined, async () => {
      staleChecks += 1;
      if (staleChecks === 1) await gate;
      return false;
    });
    const stale = await discover(worktrees, "feature-stale-race");
    await git(repoRoot, "worktree", "remove", stale.path);

    // Both waits sit on real git commands. vi.waitFor's default 1 s is shorter than those can take
    // on a loaded Windows runner, so the bound is spelled out — and the test's own with it.
    const gitWait = { timeout: 10_000 };
    const inFlight = worktrees.sync([project()]);
    await vi.waitFor(() => expect(staleChecks).toBe(1), gitWait);
    const racePath = path.join(tempRoot, "outside", "feature-race");
    await git(repoRoot, "worktree", "add", "-b", "feature-race", racePath);
    const stamp = "2026-07-13T01:00:00.000Z";
    const created: SharedWorktree = {
      id: "review-1", projectId: "project-1", path: racePath, branch: "feature-race", createdAt: stamp, updatedAt: stamp,
    };
    await addWorktreeEntry(created, { registryPath });
    release();
    await inFlight;
    const registry = await readWorktreeRegistry({ registryPath });
    expect(registry.worktrees[created.id]).toBeDefined();
    expect(registry.worktrees[stale.id]).toBeUndefined();
    const after = await worktrees.sync([project()]);
    expect(after.workspaces.find((workspace) => workspace.worktreeId === created.id)).toMatchObject({
      branch: "feature-race",
      availability: "available",
    });
  }, 30_000);

  it("keeps a stale registry entry while it still owns sessions, then drops it on the next sync", async () => {
    const active = new Set<string>();
    const { service: worktrees } = service(undefined, (id) => active.has(id));
    const created = await discover(worktrees, "feature-stale");
    active.add(created.id);
    await git(repoRoot, "worktree", "remove", created.path);

    const snapshot = await worktrees.sync([project()]);
    expect(snapshot.workspaces.find((workspace) => workspace.worktreeId === created.id)).toMatchObject({
      availability: "missing",
      prunableReason: "Git no longer reports this worktree",
    });
    expect((await readWorktreeRegistry({ registryPath })).worktrees[created.id]).toBeDefined();

    active.clear();
    await worktrees.sync([project()]);
    expect((await readWorktreeRegistry({ registryPath })).worktrees[created.id]).toBeUndefined();
  });

});

describe("readGitDiff", () => {
  it("reports tracked changes and untracked files separately", async () => {
    await fs.writeFile(path.join(repoRoot, "readme.md"), "hello changed\n", "utf8");
    await fs.writeFile(path.join(repoRoot, "fresh.txt"), "new\n", "utf8");

    const result = await readGitDiff(repoRoot);

    expect(result.isRepo).toBe(true);
    expect(result.diff).toContain("readme.md");
    expect(result.diff).toContain("+hello changed");
    expect(result.untracked).toEqual(["fresh.txt"]);
    expect(result.truncated).toBe(false);
  });

  it("collapses a folder that is not a repository to isRepo: false", async () => {
    const plainDir = path.join(tempRoot, "plain");
    await fs.mkdir(plainDir, { recursive: true });

    expect(await readGitDiff(plainDir)).toEqual({ isRepo: false, diff: "", untracked: [], truncated: false });
  });
});

describe("worktree registry parsing", () => {
  it("rejects unknown fields and mismatched keys", () => {
    const worktree = {
      id: "w1",
      projectId: "p1",
      path: "C:\\wt",
      branch: "main",
      createdAt: "2026-07-13T00:00:00.000Z",
      updatedAt: "2026-07-13T00:00:00.000Z",
    };
    const base = { schemaVersion: 1, updatedAt: "2026-07-13T00:00:00.000Z" };

    expect(() => parseWorktreeRegistry({ ...base, worktrees: { w1: { ...worktree, extra: 1 } } })).toThrow(
      /unknown fields/,
    );
    expect(() => parseWorktreeRegistry({ ...base, worktrees: { other: worktree } })).toThrow(/does not match/);
    expect(parseWorktreeRegistry({ ...base, worktrees: { w1: worktree } }).worktrees.w1).toEqual(worktree);
  });
});
