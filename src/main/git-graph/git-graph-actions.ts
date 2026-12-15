import type {
  GitGraphAction,
  GitGraphActionType,
  GitGraphHead,
  GitGraphOperation,
  GitGraphResetMode,
} from "../../shared/git-graph-types";
import { asGitGraphError, assertCommitHash, changeGit, GitGraphError, GitGraphRunError, readGit, readGitOrNull, REMOTE_TIMEOUT_MS } from "./git-graph-git";
import { readHead, readOperation } from "./git-graph-read";

const MAX_TEXT_LENGTH = 10_000;
const MAX_REF_LENGTH = 255;
const REF_PATTERN = /^refs\/(heads|remotes|tags)\/./;
const RESET_MODES: readonly GitGraphResetMode[] = ["soft", "mixed", "hard"];
const OPERATIONS: readonly GitGraphOperation[] = ["merge", "rebase", "cherry-pick", "revert"];

type Fields = Record<string, unknown>;

function text(fields: Fields, key: string, maxLength = MAX_REF_LENGTH): string {
  const value = fields[key];
  if (typeof value !== "string" || !value || value.length > maxLength || value.includes("\0")) {
    throw new GitGraphError(`Git 작업의 ${key} 값이 올바르지 않습니다`);
  }
  return value;
}

/** ref 이름은 git이 받는 인자라서 옵션(`-`로 시작)으로 읽힐 수 있는 값을 여기서 막는다. */
function refName(fields: Fields, key: string): string {
  const value = text(fields, key);
  if (value.startsWith("-")) throw new GitGraphError(`이름은 -로 시작할 수 없습니다: ${value}`);
  return value;
}

function hash(fields: Fields, key = "hash"): string {
  const value = fields[key];
  assertCommitHash(value);
  return value;
}

/** 이름 대신 전체 ref나 해시만 받는다. 같은 이름의 태그와 브랜치가 섞이지 않는다. */
function revision(fields: Fields, key: string): string {
  const value = text(fields, key);
  if (!REF_PATTERN.test(value)) assertCommitHash(value);
  return value;
}

function flag(fields: Fields, key: string): boolean {
  if (typeof fields[key] !== "boolean") throw new GitGraphError(`Git 작업의 ${key} 값이 올바르지 않습니다`);
  return fields[key];
}

function mainline(fields: Fields): number | null {
  const value = fields.mainline;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 64) {
    throw new GitGraphError("기준 부모 번호가 올바르지 않습니다");
  }
  return value;
}

function oneOf<T extends string>(fields: Fields, key: string, allowed: readonly T[]): T {
  const value = allowed.find((candidate) => candidate === fields[key]);
  if (!value) throw new GitGraphError(`Git 작업의 ${key} 값이 올바르지 않습니다`);
  return value;
}

/** 종류마다 받는 칸만 골라 새 객체를 만든다. 모르는 종류나 칸은 git까지 가지 않는다. */
const PARSERS: { [Type in GitGraphActionType]: (fields: Fields) => Omit<Extract<GitGraphAction, { type: Type }>, "type"> } = {
  "checkout-branch": (f) => ({ branch: refName(f, "branch") }),
  "checkout-remote-branch": (f) => ({ remote: refName(f, "remote"), branch: refName(f, "branch"), localName: refName(f, "localName") }),
  "checkout-commit": (f) => ({ hash: hash(f) }),
  "create-branch": (f) => ({ hash: hash(f), name: refName(f, "name"), checkout: flag(f, "checkout") }),
  "rename-branch": (f) => ({ branch: refName(f, "branch"), name: refName(f, "name") }),
  "delete-branch": (f) => ({ branch: refName(f, "branch"), hash: hash(f), force: flag(f, "force") }),
  "delete-remote-branch": (f) => ({ remote: refName(f, "remote"), branch: refName(f, "branch") }),
  "push-branch": (f) => ({ branch: refName(f, "branch"), remote: refName(f, "remote"), force: flag(f, "force") }),
  merge: (f) => ({ ref: revision(f, "ref"), noFastForward: flag(f, "noFastForward"), squash: flag(f, "squash") }),
  rebase: (f) => ({ onto: revision(f, "onto") }),
  reset: (f) => ({ hash: hash(f), mode: oneOf(f, "mode", RESET_MODES) }),
  "cherry-pick": (f) => ({ hash: hash(f), mainline: mainline(f), noCommit: flag(f, "noCommit") }),
  revert: (f) => ({ hash: hash(f), mainline: mainline(f) }),
  drop: (f) => ({ hash: hash(f) }),
  "create-tag": (f) => ({
    hash: hash(f),
    name: refName(f, "name"),
    message: f.message === null ? null : text(f, "message", MAX_TEXT_LENGTH),
  }),
  "delete-tag": (f) => ({ tag: refName(f, "tag"), remote: f.remote === null ? null : refName(f, "remote") }),
  "push-tag": (f) => ({ tag: refName(f, "tag"), remote: refName(f, "remote") }),
  "stash-save": (f) => ({
    message: f.message === "" ? "" : text(f, "message", MAX_TEXT_LENGTH),
    includeUntracked: flag(f, "includeUntracked"),
  }),
  "stash-apply": (f) => ({ hash: hash(f) }),
  "stash-pop": (f) => ({ hash: hash(f) }),
  "stash-drop": (f) => ({ hash: hash(f) }),
  "stash-branch": (f) => ({ hash: hash(f), name: refName(f, "name") }),
  "discard-changes": () => ({}),
  "clean-untracked": () => ({}),
  fetch: () => ({}),
  pull: () => ({}),
  abort: (f) => ({ operation: oneOf(f, "operation", OPERATIONS) }),
};

export function parseGitGraphAction(value: unknown): GitGraphAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new GitGraphError("Git 작업이 올바르지 않습니다");
  const fields = value as Fields;
  const type = fields.type;
  if (typeof type !== "string" || !Object.hasOwn(PARSERS, type)) throw new GitGraphError("모르는 Git 작업입니다");
  return { type, ...PARSERS[type as GitGraphActionType](fields) } as GitGraphAction;
}

export function parseSeenHead(value: unknown): GitGraphHead | null {
  if (value === null) return null;
  if (!value || typeof value !== "object") throw new GitGraphError("HEAD 값이 올바르지 않습니다");
  const fields = value as Fields;
  return { hash: hash(fields), branch: fields.branch === null ? null : text(fields, "branch") };
}

/**
 * HEAD나 작업 폴더를 바꾸는 일. 화면을 읽은 뒤 다른 세션이 커밋하거나 브랜치를 옮겼다면, 사용자가 확인 창에서
 * 본 것과 다른 것이 바뀐다. 그럴 때는 하지 않고 새로 읽게 한다.
 */
const NEEDS_SEEN_HEAD: ReadonlySet<GitGraphActionType> = new Set([
  "checkout-branch",
  "checkout-remote-branch",
  "checkout-commit",
  "merge",
  "rebase",
  "reset",
  "cherry-pick",
  "revert",
  "drop",
  "stash-apply",
  "stash-pop",
  "stash-branch",
  "discard-changes",
  "clean-untracked",
  "pull",
]);

async function assertRefName(rootPath: string, fullName: string, name: string): Promise<void> {
  try {
    await readGit(rootPath, ["check-ref-format", fullName]);
  } catch {
    throw new GitGraphError(`쓸 수 없는 이름입니다: ${name}`);
  }
}

const branchTip = (rootPath: string, branch: string): Promise<string | null> =>
  readGitOrNull(rootPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);

async function assertRemote(rootPath: string, remote: string): Promise<void> {
  const remotes = (await readGit(rootPath, ["remote"])).split(/\r?\n/);
  if (!remotes.includes(remote)) throw new GitGraphError(`원격 저장소를 찾을 수 없습니다: ${remote}`);
}

/** stash 번호는 다른 세션이 하나 더 쌓으면 밀린다. 해시로 지금 번호를 찾는다. */
async function stashSelector(rootPath: string, stashHash: string): Promise<string> {
  const hashes = (await readGit(rootPath, ["stash", "list", "--format=%H"])).split(/\r?\n/);
  const index = hashes.indexOf(stashHash);
  if (index === -1) throw new GitGraphError("이 stash는 이미 없어졌습니다");
  return `stash@{${index}}`;
}

/** 전체 ref를 주면 git이 "Merge branch 'refs/heads/x'"라고 적는다. git이 평소 쓰는 문구를 대신 만든다. */
function mergeMessage(ref: string, current: string | null): string {
  const [, kind, name] = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(ref) ?? [];
  const what =
    kind === "heads" ? `branch '${name}'` : kind === "remotes" ? `remote-tracking branch '${name}'` : kind === "tags" ? `tag '${name}'` : `commit '${ref}'`;
  return `Merge ${what}${current && current !== "main" && current !== "master" ? ` into ${current}` : ""}`;
}

async function dropCommit(rootPath: string, commitHash: string): Promise<void> {
  const parents = (await readGit(rootPath, ["rev-list", "--parents", "--max-count=1", commitHash, "--"])).trim().split(" ").slice(1);
  if (parents.length !== 1) throw new GitGraphError("최초 커밋과 merge 커밋은 지울 수 없습니다");
  const reachable = await readGit(rootPath, ["merge-base", "--is-ancestor", commitHash, "HEAD"]).then(() => true, () => false);
  if (!reachable) throw new GitGraphError("현재 브랜치에 있는 커밋만 지울 수 있습니다");
  // rebase는 뒤따르는 merge를 펴 버린다. 커밋 하나만 빠질 줄 알았던 기록의 모양이 통째로 바뀐다.
  const merges = await readGit(rootPath, ["rev-list", "--merges", "--max-count=1", `${commitHash}..HEAD`, "--"]);
  if (merges.trim()) throw new GitGraphError("뒤에 merge 커밋이 있어 이 커밋만 지울 수 없습니다");
  await changeGit(rootPath, ["rebase", "--onto", parents[0]!, commitHash]);
}

async function pushBranch(rootPath: string, { branch, remote, force }: Extract<GitGraphAction, { type: "push-branch" }>): Promise<void> {
  await assertRemote(rootPath, remote);
  if (!(await branchTip(rootPath, branch))) throw new GitGraphError(`브랜치를 찾을 수 없습니다: ${branch}`);
  const tracked = await readGitOrNull(rootPath, ["config", "--get", `branch.${branch}.remote`]);
  await changeGit(
    rootPath,
    [
      "push",
      // 이 앱은 뒤에서 fetch를 하므로 lease만으로는 남의 새 커밋을 "이미 본 것"으로 여긴다. 그 커밋을 실제로
      // 받아 작업했는지까지 확인한다.
      ...(force ? ["--force-with-lease", "--force-if-includes"] : []),
      ...(tracked ? [] : ["--set-upstream"]),
      remote,
      `refs/heads/${branch}:refs/heads/${branch}`,
    ],
    REMOTE_TIMEOUT_MS,
  );
}

async function perform(rootPath: string, action: GitGraphAction, head: GitGraphHead | null): Promise<void> {
  const git = (...args: string[]) => changeGit(rootPath, args);
  const gitRemote = (...args: string[]) => changeGit(rootPath, args, REMOTE_TIMEOUT_MS);
  switch (action.type) {
    case "checkout-branch":
      return void (await git("switch", "--no-guess", action.branch));
    case "checkout-remote-branch":
      await assertRefName(rootPath, `refs/heads/${action.localName}`, action.localName);
      return void (await git("switch", "--create", action.localName, "--track", `refs/remotes/${action.remote}/${action.branch}`));
    case "checkout-commit":
      return void (await git("switch", "--detach", action.hash));
    case "create-branch":
      await assertRefName(rootPath, `refs/heads/${action.name}`, action.name);
      return void (await (action.checkout
        ? git("switch", "--no-track", "--create", action.name, action.hash)
        : git("branch", "--no-track", action.name, action.hash)));
    case "rename-branch":
      await assertRefName(rootPath, `refs/heads/${action.name}`, action.name);
      return void (await git("branch", "--move", action.branch, action.name));
    case "delete-branch": {
      const tip = await branchTip(rootPath, action.branch);
      if (!tip) throw new GitGraphError(`브랜치를 찾을 수 없습니다: ${action.branch}`);
      if (tip !== action.hash) throw new GitGraphError(`그새 ${action.branch}에 새 커밋이 생겨 지우지 않았습니다`);
      return void (await git("branch", action.force ? "-D" : "-d", action.branch));
    }
    case "delete-remote-branch":
      await assertRemote(rootPath, action.remote);
      return void (await gitRemote("push", action.remote, "--delete", `refs/heads/${action.branch}`));
    case "push-branch":
      return pushBranch(rootPath, action);
    case "merge":
      return void (await (action.squash
        ? git("merge", "--squash", action.ref)
        : git("merge", ...(action.noFastForward ? ["--no-ff"] : []), "-m", mergeMessage(action.ref, head?.branch ?? null), action.ref)));
    case "rebase":
      return void (await git("rebase", action.onto));
    case "reset":
      return void (await git("reset", `--${action.mode}`, action.hash, "--"));
    case "cherry-pick":
      return void (await git(
        "cherry-pick",
        ...(action.mainline === null ? [] : ["--mainline", String(action.mainline)]),
        ...(action.noCommit ? ["--no-commit"] : []),
        action.hash,
      ));
    case "revert":
      return void (await git("revert", "--no-edit", ...(action.mainline === null ? [] : ["--mainline", String(action.mainline)]), action.hash));
    case "drop":
      return dropCommit(rootPath, action.hash);
    case "create-tag":
      await assertRefName(rootPath, `refs/tags/${action.name}`, action.name);
      return void (await (action.message === null
        ? git("tag", action.name, action.hash)
        : git("tag", "--annotate", "-m", action.message, action.name, action.hash)));
    case "delete-tag":
      // 원격이 거절하면 로컬 태그도 남겨 둔다. 반만 지워지면 어느 쪽이 남았는지 화면에서 알 수 없다.
      if (action.remote !== null) {
        await assertRemote(rootPath, action.remote);
        await gitRemote("push", action.remote, "--delete", `refs/tags/${action.tag}`);
      }
      return void (await git("tag", "--delete", action.tag));
    case "push-tag":
      await assertRemote(rootPath, action.remote);
      return void (await gitRemote("push", action.remote, `refs/tags/${action.tag}`));
    case "stash-save":
      return void (await git(
        "stash",
        "push",
        ...(action.includeUntracked ? ["--include-untracked"] : []),
        ...(action.message ? ["-m", action.message] : []),
      ));
    case "stash-apply":
    case "stash-pop":
    case "stash-drop":
      return void (await git("stash", action.type.slice("stash-".length), await stashSelector(rootPath, action.hash)));
    case "stash-branch":
      await assertRefName(rootPath, `refs/heads/${action.name}`, action.name);
      return void (await git("stash", "branch", action.name, await stashSelector(rootPath, action.hash)));
    case "discard-changes":
      return void (await git("reset", "--hard", "HEAD", "--"));
    case "clean-untracked":
      return void (await git("clean", "--force", "-d"));
    case "fetch":
      return void (await gitRemote("fetch", "--all", "--prune"));
    case "pull":
      return void (await gitRemote("pull", "--ff-only"));
    case "abort": {
      const running = await readOperation(rootPath);
      if (running !== action.operation) throw new GitGraphError("중단할 작업이 이미 끝났습니다");
      return void (await git(action.operation, "--abort"));
    }
  }
}

export async function runGitGraphAction(rootPath: string, action: GitGraphAction, seenHead: GitGraphHead | null): Promise<void> {
  const head = await readHead(rootPath);
  const guarded = NEEDS_SEEN_HEAD.has(action.type) || (action.type === "create-branch" && action.checkout);
  if (guarded && (head?.hash !== seenHead?.hash || (head?.branch ?? null) !== (seenHead?.branch ?? null))) {
    throw new GitGraphError("그새 다른 곳에서 커밋하거나 브랜치를 옮겼습니다. 새로 읽은 화면을 보고 다시 해 주세요");
  }
  const runningBefore = await readOperation(rootPath);
  try {
    await perform(rootPath, action, head);
  } catch (error) {
    if (!(error instanceof GitGraphRunError)) throw asGitGraphError(error);
    const stopped = runningBefore ? null : await readOperation(rootPath);
    if (!stopped) throw asGitGraphError(error);
    const conflicts = (await readGitOrNull(rootPath, ["diff", "--name-only", "--diff-filter=U"]))?.split(/\r?\n/) ?? [];
    const files = conflicts.length > 3 ? `${conflicts.slice(0, 3).join(", ")} 외 ${conflicts.length - 3}개` : conflicts.join(", ");
    throw new GitGraphError(
      files ? `충돌이 나서 멈췄습니다(${stopped}): ${files}` : `중간에 멈췄습니다(${stopped}). ${asGitGraphError(error).message}`,
      { cause: error },
    );
  }
}
