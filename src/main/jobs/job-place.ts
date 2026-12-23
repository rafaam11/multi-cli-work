/** 작업이 돌 폴더를 만든다. undo는 세션 시작이 실패했을 때만 부른다. */
import fs from "node:fs/promises";
import path from "node:path";
import type { Job } from "../../shared/job-types";
import {
  addGitWorktree,
  defaultWorktreePath,
  deleteGitBranch,
  removeGitWorktree,
} from "../projects/git-worktree";
import { runReadOnlyGit } from "../projects/read-only-git";
import { addWorktreeEntry, removeWorktreeEntry } from "../projects/worktree-registry";

const NOT_A_REPO_MESSAGE = "코드 수정은 커밋이 있는 git 저장소에서만 할 수 있습니다";
const GIT_TIMEOUT_MS = 10_000;

export interface JobPlace { cwd: string; worktreeId: string | null; undo(): Promise<void> }

interface JobPlaceDeps {
  projectRoot: string;
  jobsDir: string;
  worktreeRegistryPath?: string;
  idFactory(): string;
  now(): string;
}

type PlaceJob = Pick<Job, "id" | "kind" | "projectId">;

export function jobBranch(jobId: string): string {
  return `mcw/${jobId}`;
}

export async function prepareJobPlace(job: PlaceJob, deps: JobPlaceDeps): Promise<JobPlace> {
  // The id becomes a folder name and a branch name.
  if (!/^[A-Za-z0-9_-]+$/.test(job.id)) throw new Error(`Invalid job id: ${job.id}`);
  if (job.kind === "research") return { cwd: deps.projectRoot, worktreeId: null, undo: async () => undefined };
  if (job.kind === "artifact") return prepareArtifactPlace(job, deps);
  return prepareCodePlace(job, deps);
}

async function prepareArtifactPlace(job: PlaceJob, deps: JobPlaceDeps): Promise<JobPlace> {
  const cwd = path.join(deps.jobsDir, job.id);
  await fs.mkdir(deps.jobsDir, { recursive: true });
  await fs.mkdir(cwd);
  return {
    cwd,
    worktreeId: null,
    undo: async () => {
      try {
        await fs.rmdir(cwd);
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code !== "ENOTEMPTY" && code !== "EEXIST" && code !== "ENOENT") throw error;
      }
    },
  };
}

async function prepareCodePlace(job: PlaceJob, deps: JobPlaceDeps): Promise<JobPlace> {
  const root = deps.projectRoot;
  const branch = jobBranch(job.id);
  const cwd = defaultWorktreePath(root, branch);
  const registry = deps.worktreeRegistryPath ? { registryPath: deps.worktreeRegistryPath } : {};
  const head = await requireHead(root);
  // Checked up front so that a rollback only ever deletes what this call created.
  if (await branchTip(root, branch)) throw new Error(`Branch already exists: ${branch}`);
  if (await exists(cwd)) throw new Error(`Folder already exists: ${cwd}`);

  let entryId: string | null = null;
  const discard = async (): Promise<void> => {
    const tip = await branchTip(root, branch);
    if (await exists(cwd)) {
      // The worktree may sit on a detached HEAD, whose commits the branch tip does not show.
      if (tip !== head || (await worktreeHead(cwd)) !== head || (await hasLocalFiles(cwd))) {
        throw new Error(`작업 폴더에 바뀌거나 새로 생긴 내용이 있어 지우지 않고 남겼습니다: ${cwd}`);
      }
      try {
        await removeGitWorktree(root, cwd, false);
      } catch (error) {
        throw new Error(`작업 폴더를 지우지 못해 남겼습니다: ${cwd}`, { cause: error });
      }
    }
    if (entryId) await removeWorktreeEntry(entryId, deps.now(), registry);
    if (tip === head) await deleteGitBranch(root, branch);
  };

  try {
    await addGitWorktree(root, cwd, { branch });
    const id = deps.idFactory();
    const now = deps.now();
    await addWorktreeEntry({ id, projectId: job.projectId, path: cwd, branch, createdAt: now, updatedAt: now }, registry);
    entryId = id;
    return { cwd, worktreeId: id, undo: discard };
  } catch (error) {
    await discard().catch(() => undefined);
    throw error;
  }
}

async function exists(target: string): Promise<boolean> {
  return fs.lstat(target).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

async function requireHead(root: string): Promise<string> {
  try {
    const result = await runReadOnlyGit(["-C", root, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
      windowsHide: true,
      timeout: GIT_TIMEOUT_MS,
    });
    return result.stdout.trim();
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: string };
    // Exit 1 is "no commit yet"; anything else but a missing repository keeps git's own error.
    if (code === 1 || stderr?.includes("not a git repository")) {
      throw new Error(NOT_A_REPO_MESSAGE, { cause: error });
    }
    throw error;
  }
}

async function branchTip(root: string, branch: string): Promise<string | null> {
  try {
    const result = await runReadOnlyGit(["-C", root, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
      windowsHide: true,
      timeout: GIT_TIMEOUT_MS,
    });
    return result.stdout.trim();
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return null;
    throw error;
  }
}

/** null when unreadable, which never matches a commit and so keeps the folder. */
async function worktreeHead(cwd: string): Promise<string | null> {
  return runReadOnlyGit(["-C", cwd, "rev-parse", "HEAD"], { windowsHide: true, timeout: GIT_TIMEOUT_MS }).then(
    (result) => result.stdout.trim(),
    () => null,
  );
}

/** `git worktree remove` deletes ignored files, and untracked ones too when
 *  `status.showUntrackedFiles=no`, so its own refusal is not enough to protect them. */
async function hasLocalFiles(cwd: string): Promise<boolean> {
  const result = await runReadOnlyGit(
    ["-C", cwd, "status", "--porcelain", "--untracked-files=all", "--ignored", "--ignore-submodules=none"],
    { windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
  );
  return result.stdout.length > 0;
}
