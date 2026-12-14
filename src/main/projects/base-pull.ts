import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import {
  BASE_BRANCHES,
  type BasePullResult,
  type BasePullSkipReason,
  type BasePullTarget,
} from "../../shared/base-pull-types";
import {
  classifyGitFailure,
  FETCH_TIMEOUT_MS,
  GitRunError,
  parseBranchStatus,
  QUERY_TIMEOUT_MS,
  runGit,
} from "../repo-sync/engine/git";

/**
 * 패인 머리줄의 "최신 dev·main 받기" 버튼. 원격의 최신 기준 브랜치를 지금 체크아웃된 브랜치에 들인다 —
 * 앞으로 감을 수 있으면 감고, 작업 브랜치가 갈라져 있으면 merge 커밋을 만든다. push·브랜치 전환·stash·reset은
 * 하지 않는다. 그 폴더에서 세션이 돌고 있을 수 있으므로, 안 될 일은 작업 파일을 건드리기 전에 가려낸다.
 */

/** 큰 레포의 체크아웃이 중간에 끊기면 작업 트리가 반쯤 바뀐 채 남는다. 조회보다 훨씬 넉넉히 준다. */
const MERGE_TIMEOUT_MS = 120_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/** 이 상태 파일이 있으면 사람이나 에이전트가 하던 merge·rebase·cherry-pick이 멈춰 있는 것이다. */
const IN_PROGRESS_MARKERS = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"];

export interface PullBaseOptions {
  /** 레포별 잠금 안에서 돌린다. 잠금을 못 얻으면 false. */
  withLock(repoPath: string, run: () => Promise<void>): Promise<boolean>;
}

const query = (rootPath: string, args: string[]) => runGit(rootPath, args, QUERY_TIMEOUT_MS);

/** 실패가 "없음"을 뜻하는 조회용. */
async function queryOrNull(rootPath: string, args: string[]): Promise<string | null> {
  try {
    return (await query(rootPath, args)).trim() || null;
  } catch {
    return null;
  }
}

async function exists(candidate: string): Promise<boolean> {
  try {
    await fs.access(candidate);
    return true;
  } catch {
    return false;
  }
}

function remoteRef(target: BasePullTarget): string {
  return `refs/remotes/${target.remote}/${target.base}`;
}

/** 지금 누르면 무엇을 받는지. 로컬에 있는 ref만 읽고 네트워크는 쓰지 않는다. 받을 것이 없으면 null. */
export async function readBasePullTarget(rootPath: string): Promise<BasePullTarget | null> {
  const branch = await queryOrNull(rootPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!branch) return null;
  const remotes = ((await queryOrNull(rootPath, ["remote"])) ?? "").split(/\r?\n/).filter(Boolean);
  const tracked = await queryOrNull(rootPath, ["config", "--get", `branch.${branch}.remote`]);
  const remote =
    [tracked, "origin"].find((name): name is string => name !== null && remotes.includes(name)) ??
    (remotes.length === 1 ? remotes[0] : null);
  if (!remote) return null;

  // 기준 브랜치에 있으면 그 브랜치만 본다. main에 있는데 원격에 main이 없다고 dev를 합치지는 않는다.
  const candidates = (BASE_BRANCHES as readonly string[]).includes(branch) ? [branch] : BASE_BRANCHES;
  const refs = await queryOrNull(rootPath, [
    "for-each-ref",
    "--format=%(refname)",
    ...candidates.map((base) => `refs/remotes/${remote}/${base}`),
  ]);
  const found = new Set((refs ?? "").split(/\r?\n/));
  const base = candidates.find((candidate) => found.has(`refs/remotes/${remote}/${candidate}`));
  return base ? { branch, base, remote } : null;
}

/**
 * 합치면 충돌할 파일. `merge-tree`는 결과를 객체로만 만들고 작업 트리와 인덱스를 건드리지 않는다.
 * 깨끗이 합쳐지면 빈 배열, 이 명령을 모르는 git(2.38 미만)이면 null — 그때는 merge를 해 보고 되돌린다.
 */
function previewConflicts(rootPath: string, ref: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", rootPath, "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", "HEAD", ref],
      { windowsHide: true, timeout: QUERY_TIMEOUT_MS, maxBuffer: MAX_BUFFER_BYTES },
      (error, stdout) => {
        if (!error) return resolve([]);
        // 종료 코드 1만 "충돌 있음"이다. 첫 칸은 만든 tree의 id, 그 뒤가 충돌한 파일이다.
        if ((error as { code?: unknown }).code !== 1) return resolve(null);
        resolve([...new Set(String(stdout).split("\0").slice(1).filter(Boolean))]);
      },
    );
  });
}

/** git이 "덮어쓰게 된다"며 시작 전에 멈췄을 때 stderr에 탭으로 들여 적은 파일들. 그런 실패가 아니면 null. */
function overlappingFiles(error: unknown): string[] | null {
  if (!(error instanceof GitRunError) || !/would be overwritten by merge/i.test(error.stderr)) return null;
  return error.stderr
    .split(/\r?\n/)
    .filter((line) => line.startsWith("\t"))
    .map((line) => line.trim());
}

export async function pullBaseBranch(rootPath: string, options: PullBaseOptions): Promise<BasePullResult> {
  const toplevel = await queryOrNull(rootPath, ["rev-parse", "--show-toplevel"]);
  if (!toplevel) return { status: "skipped", reason: "not-a-repo", target: null };
  const repoPath = path.resolve(toplevel);

  let result: BasePullResult | null = null;
  const ran = await options.withLock(repoPath, async () => {
    result = await pullLocked(repoPath);
  });
  if (ran && result) return result;
  return {
    status: "failed",
    failKind: "timeout",
    error: "같은 레포의 다른 최신화가 끝나지 않음",
    target: await readBasePullTarget(repoPath),
  };
}

async function pullLocked(repoPath: string): Promise<BasePullResult> {
  const before = await readBasePullTarget(repoPath);
  const skip = (reason: BasePullSkipReason, extra: Partial<BasePullResult> = {}): BasePullResult => ({
    status: "skipped",
    reason,
    target: before,
    ...extra,
  });

  try {
    const gitDir = (await query(repoPath, ["rev-parse", "--absolute-git-dir"])).trim();
    for (const marker of IN_PROGRESS_MARKERS) {
      if (await exists(path.join(gitDir, marker))) return skip("in-progress-op");
    }
    if (!before) return skip("no-base");

    await runGit(repoPath, ["fetch", "--prune", before.remote], FETCH_TIMEOUT_MS);
    // 방금 받은 원격 상태로 다시 고른다. 마지막 fetch 뒤에 dev가 생겼거나 지워졌을 수 있다.
    const target = await readBasePullTarget(repoPath);
    if (!target) return skip("no-base");
    const ref = remoteRef(target);

    const counts = await query(repoPath, ["rev-list", "--left-right", "--count", `HEAD...${ref}`]);
    const [ahead, behind] = counts.trim().split(/\s+/).map(Number);
    if (behind === 0) return { status: "up-to-date", target, ahead, behind };

    if (ahead === 0) {
      try {
        await runGit(repoPath, ["merge", "--ff-only", "--no-autostash", ref], MERGE_TIMEOUT_MS);
      } catch (error) {
        const files = overlappingFiles(error);
        if (files) return skip("overlap", { target, files });
        throw error;
      }
      return { status: "updated", target, commits: behind };
    }

    // main·dev 자체가 갈라졌으면 merge 커밋을 만들지 않는다 — 앱의 다른 최신화와 같은 규칙이다.
    if (target.branch === target.base) return skip("diverged", { target, ahead, behind });
    return await mergeInto(repoPath, gitDir, target, behind);
  } catch (error) {
    return { status: "failed", target: before, ...classifyGitFailure(error) };
  }
}

/** 갈라진 작업 브랜치에 기준 브랜치를 합친다. 되돌릴 수 있도록 추적 파일이 깨끗할 때만 시작한다. */
async function mergeInto(
  repoPath: string,
  gitDir: string,
  target: BasePullTarget,
  behind: number,
): Promise<BasePullResult> {
  const ref = remoteRef(target);
  const status = parseBranchStatus(
    await query(repoPath, ["status", "--porcelain=v2", "--branch", "--untracked-files=no", "-z"]),
  );
  if (status.trackedChanges > 0) return { status: "skipped", reason: "dirty", target };

  const conflicts = await previewConflicts(repoPath, ref);
  if (conflicts && conflicts.length > 0) return { status: "skipped", reason: "conflict", target, files: conflicts };

  try {
    // 이미 갈라져 있어 어차피 merge 커밋이 된다. `--no-ff`는 사용자의 `merge.ff=only` 설정에 막히지 않게 한다.
    await runGit(repoPath, ["merge", "--no-ff", "--no-edit", "--no-autostash", ref], MERGE_TIMEOUT_MS);
  } catch (error) {
    const files = overlappingFiles(error);
    if (files) return { status: "skipped", reason: "overlap", target, files };
    if (!(await exists(path.join(gitDir, "MERGE_HEAD")))) throw error;
    const unmerged = await queryOrNull(repoPath, ["diff", "--name-only", "--diff-filter=U", "-z"]);
    await runGit(repoPath, ["merge", "--abort"], MERGE_TIMEOUT_MS);
    if (unmerged) {
      return { status: "skipped", reason: "conflict", target, files: unmerged.split("\0").filter(Boolean) };
    }
    throw error;
  }
  return { status: "merged", target, commits: behind };
}
