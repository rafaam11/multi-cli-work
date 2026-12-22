import {
  CLOUD_CLAUDE_EMAIL,
  DUET_RECENT_MS,
  DUET_TRAILER_KEY,
  DUET_TRAILER_VALUE,
  type DuetCommit,
  type DuetCommitSource,
  type DuetRepoState,
} from "../../shared/duet-types";
import { classifyGitFailure, FETCH_TIMEOUT_MS, QUERY_TIMEOUT_MS, runGit, type GitRunner } from "../repo-sync/engine/git";

/**
 * Duet 커밋 수신의 git 쪽. 쓰는 명령은 `fetch --prune` 하나뿐이고 나머지는 읽기다 — merge·reset·checkout은 없다.
 * 반영은 레포 최신화(repo-sync, 계약 docs/contracts/repo-sync.md)와 사용자 몫이다. 실행기는 repo-sync 엔진의 것을 써서
 * 인증 창이 뜨지 않게 한다.
 */

/** 커밋 하나에서 보이는 파일 수. 겹침 판정은 잘리기 전 목록으로 한다. */
export const DUET_FILES_SHOWN = 20;
/** 한 번에 읽는 커밋 수 상한. */
const LOG_LIMIT = 100;

const RS = "\x1e";
const US = "\x1f";
const LOG_FORMAT = `--format=${RS}%H${US}%h${US}%an${US}%ae${US}%cI${US}%s${US}%(trailers:key=${DUET_TRAILER_KEY},valueonly,separator=%x2C)${US}`;

/** 한글 파일 이름이 `"\355..."`처럼 따옴표로 싸이지 않게 한다 — status `-z`와 같은 모양이어야 겹침을 잰다. */
const LOG_PREFIX = ["-c", "core.quotePath=false"];

export interface RawLogCommit {
  sha: string;
  shortSha: string;
  authorName: string;
  authorEmail: string;
  committedAt: string;
  subject: string;
  /** `Via:` 꼬리말 값들. */
  via: string[];
  files: string[];
}

/** `git log --name-only`를 LOG_FORMAT으로 찍은 출력 판독. */
export function parseLog(output: string): RawLogCommit[] {
  const commits: RawLogCommit[] = [];
  for (const chunk of output.split(RS)) {
    if (!chunk.trim()) continue;
    const fields = chunk.split(US);
    if (fields.length < 8) continue;
    const [sha, shortSha, authorName, authorEmail, committedAt, subject, via, rest] = fields;
    commits.push({
      sha: sha.trim(),
      shortSha: shortSha.trim(),
      authorName,
      authorEmail: authorEmail.trim(),
      committedAt: committedAt.trim(),
      subject,
      via: via
        .split(/[,\n]/)
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
      files: (rest ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    });
  }
  return commits;
}

/** Duet 꼬리말이 먼저, 없으면 작성자 메일. 둘 다 아니면 null(사람의 커밋). */
export function commitSource(commit: Pick<RawLogCommit, "via" | "authorEmail">): DuetCommitSource | null {
  if (commit.via.some((value) => value.toLowerCase() === DUET_TRAILER_VALUE)) return "duet";
  if (commit.authorEmail.toLowerCase() === CLOUD_CLAUDE_EMAIL) return "cloud-claude";
  return null;
}

export interface ParsedWorkingTree {
  branch: string | null;
  upstream: string | null;
  /** 추적 파일 변경·충돌과 untracked 파일(레포 기준 상대 경로). ignored는 뺀다. */
  changed: string[];
}

/** `git status --porcelain=v2 --branch -z --untracked-files=all` 판독. */
export function parseWorkingTree(output: string): ParsedWorkingTree {
  const records = output.split("\0");
  let branch: string | null = null;
  let upstream: string | null = null;
  const changed: string[] = [];
  const pathAfter = (record: string, fieldCount: number): string => {
    let index = 0;
    for (let field = 0; field < fieldCount; field += 1) {
      index = record.indexOf(" ", index) + 1;
      if (index === 0) return "";
    }
    return record.slice(index);
  };
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    if (record.startsWith("# branch.head ")) {
      const name = record.slice("# branch.head ".length);
      branch = name === "(detached)" ? null : name;
    } else if (record.startsWith("# branch.upstream ")) {
      upstream = record.slice("# branch.upstream ".length);
    } else if (record.startsWith("1 ")) {
      changed.push(pathAfter(record, 8));
    } else if (record.startsWith("2 ")) {
      changed.push(pathAfter(record, 9));
      // rename·copy의 원래 경로는 다음 NUL 레코드로 따로 온다. 그 경로도 로컬에서 바뀐 것이다.
      const original = records[index + 1];
      if (original) changed.push(original);
      index += 1;
    } else if (record.startsWith("u ")) {
      changed.push(pathAfter(record, 10));
    } else if (record.startsWith("? ")) {
      changed.push(record.slice(2));
    }
  }
  return { branch, upstream, changed: changed.filter((entry) => entry.length > 0) };
}

/** 받을 Duet 커밋이 바꾼 파일 중 로컬에서도 바뀐 것. Windows는 대소문자를 가리지 않는다. */
export function overlappingFiles(
  incoming: readonly string[],
  local: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string[] {
  const fold = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const localKeys = new Set(local.map(fold));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const file of incoming) {
    const key = fold(file);
    if (!localKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(file);
  }
  return result.sort((left, right) => left.localeCompare(right));
}

export interface InspectOptions {
  git?: GitRunner;
  /** false면 fetch 없이 로컬의 원격 추적 브랜치로만 본다. */
  fetch: boolean;
  /** fetch를 레포 잠금 안에서 돌린다. 잠금을 못 얻으면 false를 돌려주고 fetch는 건너뛴다. */
  withLock?: (repoPath: string, run: () => Promise<void>) => Promise<boolean>;
  now?: () => Date;
  platform?: NodeJS.Platform;
}

export type InspectResult = Omit<DuetRepoState, "label"> | null;

/**
 * 레포 하나를 본다. git 레포가 아니거나 원격 추적 브랜치가 없으면 null — 감시 대상이 아니다.
 * fetch가 실패해도 throw하지 않고 `error`에 담은 채 로컬 상태로 판정한다.
 */
export async function inspectRepo(repoPath: string, options: InspectOptions): Promise<InspectResult> {
  const git = options.git ?? runGit;
  const now = options.now ?? (() => new Date());
  const platform = options.platform ?? process.platform;

  let top: string;
  try {
    top = (await git(repoPath, ["rev-parse", "--show-toplevel"], QUERY_TIMEOUT_MS)).trim();
  } catch {
    return null;
  }
  if (!top) return null;

  const readTree = async () =>
    parseWorkingTree(
      await git(top, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], QUERY_TIMEOUT_MS),
    );
  let tree: ParsedWorkingTree;
  try {
    tree = await readTree();
  } catch {
    return null;
  }
  if (!tree.upstream) return null;

  let error: string | null = null;
  if (options.fetch) {
    const fetch = async () => {
      try {
        await git(top, ["fetch", "--prune"], FETCH_TIMEOUT_MS);
      } catch (cause) {
        error = classifyGitFailure(cause).error;
      }
    };
    const ran = options.withLock ? await options.withLock(top, fetch) : (await fetch(), true);
    if (!ran) error = "레포 최신화가 같은 레포를 쓰는 중이라 이번에는 fetch를 건너뜀";
  }

  let pendingOutput: string;
  let recentOutput: string;
  try {
    const since = new Date(now().getTime() - DUET_RECENT_MS).toISOString();
    [pendingOutput, recentOutput] = await Promise.all([
      git(top, [...LOG_PREFIX, "log", "HEAD..@{u}", "--no-merges", `-n${LOG_LIMIT}`, "--name-only", LOG_FORMAT], QUERY_TIMEOUT_MS),
      git(top, [...LOG_PREFIX, "log", "@{u}", "--no-merges", `-n${LOG_LIMIT}`, `--since=${since}`, "--name-only", LOG_FORMAT], QUERY_TIMEOUT_MS),
    ]);
  } catch (cause) {
    return {
      path: top,
      branch: tree.branch,
      upstream: tree.upstream,
      commits: [],
      overlap: [],
      checkedAt: now().toISOString(),
      error: classifyGitFailure(cause).error,
    };
  }

  const pending = parseLog(pendingOutput);
  const pendingShas = new Set(pending.map((commit) => commit.sha));
  const bySha = new Map<string, { raw: RawLogCommit; source: DuetCommitSource }>();
  for (const raw of [...pending, ...parseLog(recentOutput)]) {
    if (bySha.has(raw.sha)) continue;
    const source = commitSource(raw);
    if (source) bySha.set(raw.sha, { raw, source });
  }

  const incomingFiles = [...bySha.values()].filter(({ raw }) => pendingShas.has(raw.sha)).flatMap(({ raw }) => raw.files);
  // fetch 뒤 작업 트리를 다시 읽는다 — fetch를 기다리는 사이 사용자가 파일을 고쳤을 수 있다.
  const latestTree = options.fetch ? await readTree().catch(() => tree) : tree;
  const commits: DuetCommit[] = [...bySha.values()]
    .map(({ raw, source }) => ({
      sha: raw.sha,
      shortSha: raw.shortSha,
      subject: raw.subject,
      authorName: raw.authorName,
      committedAt: raw.committedAt,
      source,
      pending: pendingShas.has(raw.sha),
      files: raw.files.slice(0, DUET_FILES_SHOWN),
      fileCount: raw.files.length,
    }))
    .sort((left, right) => right.committedAt.localeCompare(left.committedAt) || left.sha.localeCompare(right.sha));

  return {
    path: top,
    branch: latestTree.branch,
    upstream: latestTree.upstream,
    commits,
    overlap: overlappingFiles(incomingFiles, latestTree.changed, platform),
    checkedAt: now().toISOString(),
    error,
  };
}
