import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  WORKING_TREE,
  type GitGraphBranch,
  type GitGraphCommit,
  type GitGraphCommitDetails,
  type GitGraphDiffRequest,
  type GitGraphFile,
  type GitGraphFileDiff,
  type GitGraphHead,
  type GitGraphOperation,
  type GitGraphQuery,
  type GitGraphRange,
  type GitGraphRef,
  type GitGraphSnapshot,
  type GitGraphTagDetails,
} from "../../shared/git-graph-types";
import { parseGitStatusV2 } from "../projects/git-commands";
import { readWorkspaceFile } from "../projects/workspace-files";
import { asGitGraphError, assertCommitHash, GitGraphError, readGit, readGitBuffer, readGitOrNull } from "./git-graph-git";

const FIELD = "\x1f";
const RECORD = "\x1e";
const MAX_DIFF_CHARS = 1024 * 1024;
const MAX_COMMITS = 50_000;
const COMMIT_FORMAT = ["%H", "%P", "%an", "%ae", "%aI", "%cI", "%s"].join("%x1f") + "%x1e";
/** 멈춘 작업이 git 폴더에 남기는 흔적. rebase는 안에서 cherry-pick을 쓰므로 먼저 본다. */
const OPERATION_MARKERS: ReadonlyArray<[string, GitGraphOperation]> = [
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
];

interface ParsedRefs {
  byCommit: Map<string, GitGraphRef[]>;
  branches: GitGraphBranch[];
}

interface StashEntry {
  commit: GitGraphCommit;
  base: string;
}

export function parseGitLog(output: string): GitGraphCommit[] {
  return output
    .split(RECORD)
    .map((record) => record.replace(/^\r?\n/, ""))
    .filter(Boolean)
    .map((record) => {
      const [hash = "", parents = "", authorName = "", authorEmail = "", authoredAt = "", committedAt = "", subject = ""] =
        record.split(FIELD);
      return { hash, parents: parents ? parents.split(" ") : [], subject, authorName, authorEmail, authoredAt, committedAt, refs: [] };
    });
}

/** 원격 이름에도 `/`가 들어갈 수 있어, 등록된 이름 가운데 가장 긴 것부터 맞춰 본다. */
function remoteOf(name: string, remotes: readonly string[]): string {
  const known = [...remotes].sort((a, b) => b.length - a.length).find((remote) => name.startsWith(`${remote}/`));
  return known ?? name.slice(0, Math.max(0, name.indexOf("/")));
}

export function parseGitRefs(output: string, remotes: readonly string[]): ParsedRefs {
  const byCommit = new Map<string, GitGraphRef[]>();
  const branches: GitGraphBranch[] = [];
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    const [objectHash = "", peeledHash = "", fullName = "", symbolicTarget = "", upstream = ""] = line.split(FIELD);
    const hash = peeledHash || objectHash;
    // origin/HEAD는 origin/main을 가리키는 별명일 뿐이라 이름표만 하나 늘린다.
    if (!hash || symbolicTarget) continue;
    let ref: GitGraphRef | null = null;
    if (fullName.startsWith("refs/heads/")) {
      ref = { fullName, name: fullName.slice("refs/heads/".length), kind: "local" };
      branches.push({ fullName, name: ref.name, hash, ...(upstream ? { upstream } : {}) });
    } else if (fullName.startsWith("refs/remotes/")) {
      const name = fullName.slice("refs/remotes/".length);
      const remote = remoteOf(name, remotes);
      ref = { fullName, name, kind: "remote", remote };
      branches.push({ fullName, name, hash, remote });
    } else if (fullName.startsWith("refs/tags/")) {
      ref = { fullName, name: fullName.slice("refs/tags/".length), kind: "tag" };
    }
    if (ref) byCommit.set(hash, [...(byCommit.get(hash) ?? []), ref]);
  }
  return { byCommit, branches };
}

export function parseStashes(output: string): StashEntry[] {
  return output
    .split(RECORD)
    .map((record) => record.replace(/^\r?\n/, ""))
    .filter(Boolean)
    .flatMap((record) => {
      const [hash = "", parents = "", selector = "", subject = "", authorName = "", authorEmail = "", committedAt = ""] =
        record.split(FIELD);
      const base = parents.split(" ")[0];
      if (!hash || !base) return [];
      const ref: GitGraphRef = { name: selector, fullName: selector, kind: "stash" };
      // 둘째 부모부터는 index와 추적 안 된 파일을 담은 내부 커밋이다. 그래프에는 바탕 커밋만 잇는다.
      return [{ base, commit: { hash, parents: [base], subject, authorName, authorEmail, authoredAt: committedAt, committedAt, refs: [ref] } }];
    });
}

/** stash를 만든 때에 맞춰 끼우되, 바탕 커밋보다는 늘 위에 둔다. 바탕이 아직 안 불러온 커밋이면 뺀다. */
export function insertStashes(commits: GitGraphCommit[], stashes: readonly StashEntry[]): GitGraphCommit[] {
  const result = [...commits];
  for (const { commit, base } of stashes) {
    const baseRow = result.findIndex((candidate) => candidate.hash === base);
    if (baseRow === -1 || result.some((candidate) => candidate.hash === commit.hash)) continue;
    const time = Date.parse(commit.committedAt);
    const olderRow = result.findIndex((candidate) => Date.parse(candidate.committedAt) < time);
    result.splice(olderRow === -1 ? baseRow : Math.min(olderRow, baseRow), 0, commit);
  }
  return result;
}

export async function readHead(rootPath: string): Promise<GitGraphHead | null> {
  const [hash, branch] = await Promise.all([
    readGitOrNull(rootPath, HEAD_ARGS),
    readGitOrNull(rootPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
  ]);
  return hash ? { hash, branch } : null;
}

export async function readOperation(rootPath: string): Promise<GitGraphOperation | null> {
  const gitDir = await readGitOrNull(rootPath, ["rev-parse", "--absolute-git-dir"]);
  if (!gitDir) return null;
  for (const [marker, operation] of OPERATION_MARKERS) {
    const found = await fs.access(path.join(gitDir, marker)).then(() => true, () => false);
    if (found) return operation;
  }
  return null;
}

const HEAD_ARGS = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
const STATUS_ARGS = ["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"];
const REF_ARGS = [
  "for-each-ref",
  `--format=${["%(objectname)", "%(*objectname)", "%(refname)", "%(symref)", "%(upstream:short)"].join(FIELD)}`,
  "refs/heads",
  "refs/remotes",
  "refs/tags",
];

const STASH_ARGS = ["stash", "list", `--format=${["%H", "%P", "%gd", "%gs", "%an", "%ae", "%cI"].join("%x1f")}%x1e`];

/** 화면에 보이는 것 중 무엇이든 바뀌면 달라지는 값의 재료. 로그는 ref가 같으면 같으므로 넣지 않는다. */
function fingerprint(headHash: string | null, status: string, refs: string, stashes: string, operation: GitGraphOperation | null): string {
  return createHash("sha1").update([headHash ?? "", status, refs, stashes, operation ?? ""].join(RECORD)).digest("hex");
}

export interface GitGraphReading {
  snapshot: GitGraphSnapshot;
  /** 이 화면이 어느 상태의 저장소인지. 로그보다 먼저 읽은 값이라, 읽는 사이 바뀌면 다음 확인에서 드러난다. */
  fingerprint: string;
}

export async function readGitGraph(rootPath: string, query: GitGraphQuery): Promise<GitGraphReading> {
  const count = Math.min(MAX_COMMITS, Math.max(1, Math.trunc(query.count)));
  try {
    const [headHash, statusOutput, remotesOutput, refsOutput, stashOutput, operation] = await Promise.all([
      readGitOrNull(rootPath, HEAD_ARGS),
      readGit(rootPath, STATUS_ARGS),
      readGit(rootPath, ["remote"]),
      readGit(rootPath, REF_ARGS),
      readGit(rootPath, STASH_ARGS),
      readOperation(rootPath),
    ]);
    const status = parseGitStatusV2(statusOutput);
    const remotes = remotesOutput.split(/\r?\n/).filter(Boolean);
    const { byCommit, branches } = parseGitRefs(refsOutput, remotes);
    const head = headHash ? { hash: headHash, branch: status.currentBranch } : null;

    // 고른 브랜치 이름은 실제로 있는 ref와 맞는 것만 쓴다. 지워진 브랜치는 조용히 빠지고, 옵션이 섞여 들 수도 없다.
    const known = new Set(branches.map((branch) => branch.fullName));
    const chosen = query.branches?.filter((name) => known.has(name)) ?? null;
    const showAll = chosen === null || chosen.length === 0;
    const revisions = showAll
      ? ["--branches", "--tags", ...(query.includeRemotes ? ["--remotes"] : []), ...(head ? ["HEAD"] : [])]
      : chosen;
    // 커밋이 없는 저장소에서 HEAD를 주면 git이 실패한다.
    const logOutput =
      head || branches.length > 0
        ? await readGit(rootPath, ["log", "--date-order", `--max-count=${count + 1}`, `--format=${COMMIT_FORMAT}`, ...revisions, "--"])
        : "";
    const parsed = parseGitLog(logOutput);
    const commits = insertStashes(parsed.slice(0, count), parseStashes(stashOutput));

    const snapshot: GitGraphSnapshot = {
      commits: commits.map((commit) => {
        const refs = (byCommit.get(commit.hash) ?? []).filter((ref) => query.includeRemotes || ref.kind !== "remote");
        const headRef: GitGraphRef[] =
          head && head.hash === commit.hash && head.branch === null ? [{ name: "HEAD", fullName: "HEAD", kind: "head" }] : [];
        return { ...commit, refs: [...headRef, ...commit.refs, ...refs] };
      }),
      hasMore: parsed.length > count,
      head,
      upstream: status.upstream,
      ahead: status.ahead,
      behind: status.behind,
      branches,
      remotes,
      changeCount: status.changes.length,
      operation,
    };
    return { snapshot, fingerprint: fingerprint(headHash, statusOutput, refsOutput, stashOutput, operation) };
  } catch (error) {
    throw asGitGraphError(error);
  }
}

/** 창이 떠 있는 동안 자주 불린다. `readGitGraph`가 준 값과 다르면 다시 읽을 때다. */
export async function readGitGraphFingerprint(rootPath: string): Promise<string> {
  const [headHash, status, refs, stashes, operation] = await Promise.all([
    readGitOrNull(rootPath, HEAD_ARGS),
    readGit(rootPath, STATUS_ARGS),
    readGit(rootPath, REF_ARGS),
    readGit(rootPath, STASH_ARGS),
    readOperation(rootPath),
  ]);
  return fingerprint(headHash, status, refs, stashes, operation);
}

/** `--raw --numstat -z` 한 번으로 상태와 줄 수를 같이 읽는다. 이름이 바뀐 파일은 경로가 두 칸이다. */
export function parseChangedFiles(output: string): GitGraphFile[] {
  const fields = output.split("\0");
  const files = new Map<string, GitGraphFile>();
  for (let index = 0; index < fields.length; ) {
    const field = fields[index++]!;
    if (field.startsWith(":")) {
      const letter = field.split(" ")[4]?.[0] ?? "M";
      const first = fields[index++] ?? "";
      if (letter === "R" || letter === "C") {
        const target = fields[index++] ?? "";
        files.set(target, { path: target, oldPath: first, status: letter === "R" ? "R" : "A", additions: null, deletions: null });
      } else {
        const status = letter === "A" || letter === "D" || letter === "U" ? letter : "M";
        files.set(first, { path: first, status, additions: null, deletions: null });
      }
      continue;
    }
    const counts = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(field);
    if (!counts) continue;
    let target = counts[3]!;
    if (!target) {
      index += 1;
      target = fields[index++] ?? "";
    }
    const file = files.get(target);
    if (file && counts[1] !== "-") {
      file.additions = Number(counts[1]);
      file.deletions = Number(counts[2]);
    }
  }
  return [...files.values()];
}

const DIFF_ARGS = ["--raw", "--numstat", "-z", "-M", "--no-ext-diff"];

function assertRange({ from, to }: GitGraphRange): void {
  if (from !== null) assertCommitHash(from);
  if (to !== WORKING_TREE) assertCommitHash(to);
}

export async function readChangedFiles(rootPath: string, range: GitGraphRange): Promise<GitGraphFile[]> {
  assertRange(range);
  const { from, to } = range;
  try {
    if (to === WORKING_TREE) {
      const [status, tracked] = await Promise.all([
        readGit(rootPath, STATUS_ARGS).then(parseGitStatusV2),
        from === null ? Promise.resolve("") : readGit(rootPath, ["diff", ...DIFF_ARGS, from, "--"]),
      ]);
      const files = parseChangedFiles(tracked);
      const conflicts = new Set(status.changes.filter((change) => change.status === "U").map((change) => change.path));
      const listed = new Set(files.map((file) => file.path));
      // 커밋이 하나도 없으면 비교할 바탕이 없다. 그때는 status가 말하는 파일을 그대로 쓴다.
      const extra = status.changes
        .filter((change) => !listed.has(change.path) && (change.status === "?" || from === null))
        .map<GitGraphFile>((change) => ({ path: change.path, status: change.status, additions: null, deletions: null }));
      return [...files.map((file) => (conflicts.has(file.path) ? { ...file, status: "U" as const } : file)), ...extra];
    }
    const args =
      from === null
        ? ["diff-tree", "--root", "--no-commit-id", "-r", ...DIFF_ARGS, to, "--"]
        : ["diff", ...DIFF_ARGS, from, to, "--"];
    return parseChangedFiles(await readGit(rootPath, args));
  } catch (error) {
    throw asGitGraphError(error);
  }
}

export async function readCommitDetails(rootPath: string, hash: string): Promise<GitGraphCommitDetails> {
  assertCommitHash(hash);
  const format = ["%H", "%P", "%s", "%B", "%an", "%ae", "%aI", "%cn", "%ce", "%cI"].join("%x1f");
  let fields: string[];
  try {
    fields = (await readGit(rootPath, ["show", "--no-patch", "--no-show-signature", `--format=${format}`, hash, "--"])).split(FIELD);
  } catch (error) {
    throw asGitGraphError(error);
  }
  const [actual = "", parentList = "", subject = "", message = "", authorName = "", authorEmail = "", authoredAt = "", committerName = "", committerEmail = "", committedAt = ""] = fields;
  if (actual.trim() !== hash) throw new GitGraphError("이 저장소에 없는 커밋입니다");
  const parents = parentList ? parentList.split(" ") : [];
  return {
    hash,
    parents,
    subject,
    message: message.trimEnd(),
    authorName,
    authorEmail,
    authoredAt,
    committerName,
    committerEmail,
    committedAt: committedAt.trim(),
    files: await readChangedFiles(rootPath, { from: parents[0] ?? null, to: hash }),
  };
}

/** 그 커밋에 없던 파일은 빈 내용으로 본다. */
async function readBlob(rootPath: string, revision: string, filePath: string): Promise<Buffer> {
  try {
    return await readGitBuffer(rootPath, ["cat-file", "blob", `${revision}:${filePath}`]);
  } catch {
    return Buffer.alloc(0);
  }
}

async function readWorkingFile(rootPath: string, filePath: string): Promise<{ text: string; binary: boolean; truncated: boolean }> {
  try {
    const file = await readWorkspaceFile(rootPath, filePath);
    return { text: file.encoding === "utf8" ? file.content : "", binary: file.encoding !== "utf8", truncated: file.truncated };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { text: "", binary: false, truncated: false };
    throw error;
  }
}

export async function readFileDiff(rootPath: string, request: GitGraphDiffRequest): Promise<GitGraphFileDiff> {
  assertRange(request);
  const { from, to, path: filePath, oldPath } = request;
  try {
    const [before, after] = await Promise.all([
      from === null ? Buffer.alloc(0) : readBlob(rootPath, from, oldPath ?? filePath),
      to === WORKING_TREE
        ? readWorkingFile(rootPath, filePath)
        : readBlob(rootPath, to, filePath).then((buffer) => ({ text: buffer.toString("utf8"), binary: buffer.includes(0), truncated: false })),
    ]);
    if (after.binary || before.includes(0)) return { original: "", modified: "", binary: true, truncated: false };
    const original = before.toString("utf8");
    return {
      original: original.slice(0, MAX_DIFF_CHARS),
      modified: after.text.slice(0, MAX_DIFF_CHARS),
      binary: false,
      truncated: after.truncated || original.length > MAX_DIFF_CHARS || after.text.length > MAX_DIFF_CHARS,
    };
  } catch (error) {
    throw asGitGraphError(error);
  }
}

export async function readTagDetails(rootPath: string, name: string): Promise<GitGraphTagDetails> {
  const format = ["%(refname)", "%(objecttype)", "%(objectname)", "%(*objectname)", "%(taggername)", "%(taggeremail:trim)", "%(taggerdate:iso-strict)", "%(contents)"].join(FIELD);
  let output: string;
  try {
    output = await readGit(rootPath, ["for-each-ref", `--format=${format}`, `refs/tags/${name}`]);
  } catch (error) {
    throw asGitGraphError(error);
  }
  const [refName, type, objectHash = "", peeledHash = "", taggerName = "", taggerEmail = "", taggedAt = "", message = ""] = output.split(FIELD);
  // 이름에 `*`가 들어갈 수는 없지만, 상위 이름을 주면 그 아래 태그들이 함께 나온다.
  if (refName !== `refs/tags/${name}`) throw new GitGraphError(`태그를 찾을 수 없습니다: ${name}`);
  if (type !== "tag") return { name, hash: objectHash, taggerName: null, taggerEmail: null, taggedAt: null, message: null };
  return { name, hash: peeledHash, taggerName, taggerEmail, taggedAt, message: message.trimEnd() };
}
