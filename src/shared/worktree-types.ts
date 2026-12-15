/**
 * A git worktree of a project: one an agent or git made, found by sync, or the checkout the app makes
 * for a PR review. The app shows them but has no way for the user to make or remove one.
 *
 * Lives in its own file (`~/.multi-cli-work/worktrees.json`) rather than as a field on
 * `projects.json`: the project registry's exact-keys parser makes any new field there break
 * downgrades. See docs/superpowers/specs/registry-contract.md §8.
 */
export interface SharedWorktree {
  id: string;
  projectId: string;
  /** Absolute path of the worktree directory — the cwd its sessions run in. */
  path: string;
  branch: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorktreeRegistryV1 {
  schemaVersion: 1;
  updatedAt: string;
  worktrees: Record<string, SharedWorktree>;
}

/**
 * Finishing a PR review removes its checkout. A dirty one is refused rather than thrown, so the
 * review flow can ask before discarding the changes.
 */
export type WorktreeRemovalResult = { removed: true } | { removed: false; reason: "dirty"; message: string };

export type WorktreeAvailability = "available" | "missing";

/** Runtime-only Git state. This deliberately does not change the v1 registry schema above. */
export interface GitWorkspaceView {
  workspaceKey: string;
  kind: "main" | "worktree";
  projectId: string;
  worktreeId: string | null;
  path: string;
  branch: string | null;
  head: string | null;
  changedFileCount: number;
  availability: WorktreeAvailability;
  lockedReason: string | null;
  prunableReason: string | null;
}

export interface WorktreeWorkspaceSnapshot {
  workspaces: GitWorkspaceView[];
  warnings: Record<string, string>;
}
