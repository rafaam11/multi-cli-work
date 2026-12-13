import { randomUUID } from "node:crypto";
import path from "node:path";
import type { CreateTerminalInput } from "../../shared/api-types";
import type {
  CrossPcClaim,
  PcClaim,
  PcHandoffFile,
  ResumeAgentOption,
  ResumeLocalState,
  ResumePlan,
  ResumeResult,
} from "../../shared/cross-pc-types";
import type { GitContext } from "../../shared/handoff-types";
import type { ProjectRegistryV1, SharedProject } from "../../shared/project-types";
import { buildResumePrompt, resumeSyncOutcome, type ResumeSyncOutcome } from "../../shared/resume-prompt";
import type { GitWorkspaceView } from "../../shared/worktree-types";
import { spawnWithFirstPrompt, type SpawnWithFirstPromptDeps } from "../control/spawn-first-prompt";
import { normalizeProjectPath } from "../projects/project-registry";
import type { WorktreeService } from "../projects/worktree-service";
import type { RepoSyncService } from "../repo-sync/repo-sync-service";
import type { CrossPcService } from "./cross-pc-service";
import { readGitContext, stripUrlCredentials } from "./git-context";

/** A plan's token is good for one resume within this time. */
export const RESUME_TOKEN_TTL_MS = 10 * 60 * 1000;
/** How long a resume waits for the fetch + fast-forward of the open location before opening anyway. */
export const RESUME_SYNC_WAIT_MS = 10_000;

/** The size jk spawn starts with; the pane resizes the session once it attaches. */
const SPAWN_COLS = 80;
const SPAWN_ROWS = 24;
const SHELL_AGENTS = new Set(["powershell", "bash"]);
/**
 * The clone line is pasted into a shell by the user, and the remote comes from another PC through
 * Drive: only URL and SCP forms made of these characters are offered, so it cannot carry a second
 * command or an option.
 */
const PLAIN_REMOTE = /^[A-Za-z0-9][A-Za-z0-9._~:/@%+-]*$/;

export const RESUME_TOKEN_ERROR = "이어받기 준비가 만료됐습니다. 상세 창을 다시 열어 주세요";

export interface ResumeServiceOptions {
  crossPc: Pick<CrossPcService, "read" | "claims" | "recordClaim">;
  worktrees: Pick<WorktreeService, "ownerForPath" | "sync">;
  /** The registered projects on this PC. */
  projects(): Promise<SharedProject[]>;
  registerManualFolder(rootPath: string, displayName: string): Promise<ProjectRegistryV1>;
  repoSync: Pick<RepoSyncService, "syncPaths">;
  agents(): Promise<ResumeAgentOption[]>;
  /** `create` opens the session and selects it, as a launch from the UI does. */
  spawn: SpawnWithFirstPromptDeps;
  chooseDirectory(): Promise<string | null>;
  readGitContext?(cwd: string): Promise<GitContext | null>;
  now?(): number;
  log?(message: string, error?: unknown): void;
}

interface OpenLocation {
  worktreeId: string | null;
  here: ResumeLocalState;
}

interface PendingResume {
  expiresAt: number;
  hostId: string;
  sessionId: string;
  file: PcHandoffFile;
  localPath: string;
  /** Null when the folder is not a project yet: resuming registers it. */
  projectId: string | null;
  worktreeId: string | null;
  label: string;
  here: ResumeLocalState;
}

function sessionKey(hostId: string, sessionId: string): string {
  return `${hostId}/${sessionId}`;
}

/** Git reports a detached HEAD as "HEAD"; that is no branch to look for or compare. */
function usableBranch(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" && value !== "HEAD" ? value : null;
}

function sourceBranchOf(file: PcHandoffFile): string | null {
  return usableBranch(file.git?.branch ?? file.session.git?.branch ?? null);
}

function cloneCommandOf(file: PcHandoffFile): string | null {
  const raw = file.git?.remote ?? file.session.git?.remote ?? null;
  if (typeof raw !== "string") return null;
  const remote = stripUrlCredentials(raw.trim());
  return PLAIN_REMOTE.test(remote) ? `git clone ${remote}` : null;
}

function defaultAgentOf(kind: string, agents: ResumeAgentOption[]): string {
  const preferred = SHELL_AGENTS.has(kind) ? "claude" : kind;
  if (agents.some((agent) => agent.id === preferred && agent.available)) return preferred;
  return agents.find((agent) => agent.available && !SHELL_AGENTS.has(agent.id))?.id ?? preferred;
}

function localState(
  openPath: string,
  openKind: ResumeLocalState["openKind"],
  git: GitContext | null,
  branchMismatch: ResumeLocalState["branchMismatch"],
  fallbackBranch: string | null = null,
): ResumeLocalState {
  return {
    openPath,
    openKind,
    branch: usableBranch(git?.branch) ?? fallbackBranch,
    branchMismatch,
    changedCount: git?.changedCount ?? null,
  };
}

/**
 * Resumes another PC's session here: a plan when the detail window opens (this PC's state and a
 * one-time token), then one call with the token and the agent. The renderer never sends a path, no
 * git command beyond the fetch + fast-forward of the shared repo sync runs, and a Drive or git
 * failure while planning reads as "not there" instead of an error.
 */
export class ResumeService {
  private readonly now: () => number;
  private readonly log: (message: string, error?: unknown) => void;
  private readonly readGit: (cwd: string) => Promise<GitContext | null>;
  private readonly pending = new Map<string, PendingResume>();
  /** Folders picked with "폴더 직접 고르기", for as long as the app runs. */
  private readonly chosen = new Map<string, string>();

  constructor(private readonly options: ResumeServiceOptions) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
    this.readGit = options.readGitContext ?? readGitContext;
  }

  async plan(hostId: string, sessionId: string): Promise<ResumePlan> {
    this.dropExpired();
    let read;
    try {
      read = await this.options.crossPc.read(hostId, sessionId);
    } catch (error) {
      this.log("resume: reading the handoff failed", error);
      read = null;
    }
    if (!read) return { state: "not-arrived" };

    const claims = this.claimsOf(hostId, sessionId);
    const localPath = this.chosen.get(sessionKey(hostId, sessionId)) ?? read.localPath;
    if (!localPath) return { state: "missing", cloneCommand: cloneCommandOf(read.file), claims };

    const projects = await this.options.projects();
    const project = await this.projectFor(localPath, projects);
    const sourceBranch = sourceBranchOf(read.file);
    const location = project
      ? await this.openLocation(project, projects, sourceBranch)
      : await this.folderLocation(localPath, sourceBranch);
    const agents = await this.agentOptions();

    const token = randomUUID();
    this.pending.set(token, {
      expiresAt: this.now() + RESUME_TOKEN_TTL_MS,
      hostId,
      sessionId,
      file: read.file,
      localPath,
      projectId: project?.id ?? null,
      worktreeId: location.worktreeId,
      label: project?.displayName ?? path.basename(project?.rootPath ?? localPath),
      here: location.here,
    });
    return {
      state: "ready",
      token,
      here: location.here,
      register: project === null,
      claims,
      agents,
      defaultAgent: defaultAgentOf(read.file.session.kind, agents),
    };
  }

  /** Lets the user point at the folder; remembered for this session while the app runs. Null when cancelled. */
  async chooseFolder(hostId: string, sessionId: string): Promise<ResumePlan | null> {
    const folder = await this.options.chooseDirectory();
    if (!folder) return null;
    this.chosen.set(sessionKey(hostId, sessionId), folder);
    return this.plan(hostId, sessionId);
  }

  /**
   * Opens the session. Rejects with nothing opened when the token is spent or stale, the agent cannot
   * run here, or the session cannot be created; the claim is written only once the session exists.
   */
  async resume(token: string, agentKind: string): Promise<ResumeResult> {
    const entry = this.pending.get(token);
    this.pending.delete(token);
    if (!entry || this.now() > entry.expiresAt) throw new Error(RESUME_TOKEN_ERROR);

    const agent = (await this.options.agents()).find((candidate) => candidate.id === agentKind);
    if (!agent?.available) throw new Error(`이 PC에서 실행할 수 없는 에이전트입니다: ${agentKind}`);

    const sync = await this.syncOpenPath(entry);
    const target =
      entry.projectId !== null
        ? { projectId: entry.projectId, worktreeId: entry.worktreeId }
        : await this.registerFolder(entry.localPath);
    const prompt = buildResumePrompt(entry.file, { localPath: entry.localPath, here: { ...entry.here, sync } });
    // No launchProfileId: the session starts with this PC's default profile, not the source PC's.
    const input: CreateTerminalInput = {
      projectId: target.projectId,
      kind: agentKind,
      ...(target.worktreeId ? { worktreeId: target.worktreeId } : {}),
      cols: SPAWN_COLS,
      rows: SPAWN_ROWS,
    };
    const { session } = await spawnWithFirstPrompt(this.options.spawn, input, prompt, null);
    this.recordClaim(entry);
    return { sessionId: session.id, sync };
  }

  private dropExpired(): void {
    const now = this.now();
    for (const [token, entry] of this.pending) {
      if (now > entry.expiresAt) this.pending.delete(token);
    }
  }

  /** An unreadable list leaves the window without a choice of agent, not without its plan. */
  private async agentOptions(): Promise<ResumeAgentOption[]> {
    try {
      return (await this.options.agents()).map(({ id, label, available }) => ({ id, label, available }));
    } catch (error) {
      this.log("resume: listing agents failed", error);
      return [];
    }
  }

  private claimsOf(hostId: string, sessionId: string): CrossPcClaim[] {
    return this.options.crossPc
      .claims()
      .filter((claim) => claim.sourceHostId === hostId && claim.sourceSessionId === sessionId);
  }

  private async ownerOf(rootPath: string, projects: SharedProject[]) {
    try {
      return await this.options.worktrees.ownerForPath(rootPath, projects);
    } catch (error) {
      this.log("resume: looking up the folder's project failed", error);
      return null;
    }
  }

  /** The project that owns the folder (a worktree belongs to its project), else the one registered at it. */
  private async projectFor(localPath: string, projects: SharedProject[]): Promise<SharedProject | null> {
    const owner = await this.ownerOf(localPath, projects);
    const owned = owner ? projects.find((project) => project.id === owner.projectId) : undefined;
    if (owned) return owned;
    const key = normalizeProjectPath(localPath);
    return projects.find((project) => normalizeProjectPath(project.rootPath) === key) ?? null;
  }

  private async workspacesOf(projects: SharedProject[]): Promise<GitWorkspaceView[]> {
    try {
      return (await this.options.worktrees.sync(projects)).workspaces;
    } catch (error) {
      this.log("resume: listing worktrees failed", error);
      return [];
    }
  }

  /** The root when it has the source branch, else a worktree of the project on it, else the root as is. */
  private async openLocation(
    project: SharedProject,
    projects: SharedProject[],
    sourceBranch: string | null,
  ): Promise<OpenLocation> {
    const rootGit = await this.readGit(project.rootPath);
    const rootBranch = usableBranch(rootGit?.branch);
    if (sourceBranch === null || rootBranch === sourceBranch) {
      return { worktreeId: null, here: localState(project.rootPath, "root", rootGit, null) };
    }
    const worktree = (await this.workspacesOf(projects)).find(
      (workspace) =>
        workspace.projectId === project.id &&
        workspace.kind === "worktree" &&
        workspace.availability === "available" &&
        workspace.worktreeId !== null &&
        workspace.branch === sourceBranch,
    );
    if (worktree?.worktreeId) {
      const git = await this.readGit(worktree.path);
      return { worktreeId: worktree.worktreeId, here: localState(worktree.path, "worktree", git, null, sourceBranch) };
    }
    return {
      worktreeId: null,
      here: localState(project.rootPath, "root", rootGit, { source: sourceBranch, local: rootBranch }),
    };
  }

  /** A folder that is not a project yet opens as it is; its worktrees are not known until it is registered. */
  private async folderLocation(localPath: string, sourceBranch: string | null): Promise<OpenLocation> {
    const git = await this.readGit(localPath);
    const branch = usableBranch(git?.branch);
    const mismatch = sourceBranch !== null && branch !== sourceBranch ? { source: sourceBranch, local: branch } : null;
    return { worktreeId: null, here: localState(localPath, "root", git, mismatch) };
  }

  private async syncOpenPath(entry: PendingResume): Promise<ResumeSyncOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), RESUME_SYNC_WAIT_MS);
    });
    const syncing = (async () =>
      this.options.repoSync.syncPaths(entry.label, [entry.here.openPath], {
        force: true,
        waitMs: RESUME_SYNC_WAIT_MS,
      }))().catch((error) => {
      this.log("resume: syncing the open location failed", error);
      return null;
    });
    try {
      const result = await Promise.race([syncing, deadline]);
      return resumeSyncOutcome(result?.report ?? null);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Checks the owner again first: the folder may have become a worktree of a project since the plan. */
  private async registerFolder(localPath: string): Promise<{ projectId: string; worktreeId: string | null }> {
    const owner = await this.ownerOf(localPath, await this.options.projects());
    if (owner) return owner;
    const registry = await this.options.registerManualFolder(localPath, path.basename(localPath));
    const key = normalizeProjectPath(localPath);
    const project = Object.values(registry.projects).find((candidate) => normalizeProjectPath(candidate.rootPath) === key);
    if (!project) throw new Error("폴더를 프로젝트로 등록하지 못했습니다");
    return { projectId: project.id, worktreeId: null };
  }

  /** Not awaited: the session is open, and a slow or failing Drive must not hold up or fail the resume. */
  private recordClaim(entry: PendingResume): void {
    const claim: PcClaim = {
      sourceHostId: entry.hostId,
      sourceSessionId: entry.sessionId,
      claimedAt: new Date(this.now()).toISOString(),
      sourceLastActivityAt: entry.file.session.lastActivityAt,
    };
    try {
      void this.options.crossPc
        .recordClaim(claim)
        .catch((error: unknown) => this.log("resume: recording the claim failed", error));
    } catch (error) {
      this.log("resume: recording the claim failed", error);
    }
  }
}
