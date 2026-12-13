import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  commitSource,
  DUET_FILES_SHOWN,
  inspectRepo,
  overlappingFiles,
  parseLog,
  parseWorkingTree,
} from "./duet-git";

// 테스트마다 git 저장소 셋을 만들고 push·fetch를 여러 번 한다. 전체 스위트를 병렬로 돌리면 기본 5초를
// 넘기므로 하네스 테스트들과 같은 한도를 쓴다.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const execute = promisify(execFile);
const HUMAN = ["-c", "user.name=사람", "-c", "user.email=me@example.invalid"];
const CLOUD = ["-c", "user.name=Claude", "-c", "user.email=noreply@anthropic.com"];

let root: string;

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await execute("git", ["-C", cwd, ...args], { windowsHide: true })).stdout;
}

/** 원격(bare) 하나와 그것을 받은 로컬·클라우드 클론 둘. */
async function setupRepos(): Promise<{ remote: string; local: string; cloud: string }> {
  const remote = join(root, "remote.git");
  await mkdir(remote);
  await git(remote, "init", "--bare", "-b", "main");
  const seed = join(root, "seed");
  await mkdir(seed);
  await git(seed, "init", "-b", "main");
  await writeFile(join(seed, "a.txt"), "one\n");
  await writeFile(join(seed, "b.txt"), "one\n");
  await git(seed, "add", "-A");
  await git(seed, ...HUMAN, "commit", "-m", "init");
  await git(seed, "remote", "add", "origin", remote);
  await git(seed, "push", "-u", "origin", "main");
  const local = join(root, "local");
  const cloud = join(root, "cloud");
  await execute("git", ["clone", remote, local]);
  await execute("git", ["clone", remote, cloud]);
  return { remote, local, cloud };
}

async function cloudCommit(cloud: string, file: string, message: string, identity = HUMAN): Promise<void> {
  await writeFile(join(cloud, file), `${message}\n`);
  await git(cloud, "add", "-A");
  await git(cloud, ...identity, "commit", "-m", message);
  await git(cloud, "push", "origin", "main");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "duet-git-"));
  vi.stubEnv("GIT_CEILING_DIRECTORIES", root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  // Windows에서는 방금 끝난 git 프로세스가 파일을 잠깐 쥐고 있어 EBUSY가 날 수 있다.
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("parseLog", () => {
  it("reads fields, Via trailers and changed files", () => {
    const output =
      "\x1eaaa\x1fa1\x1fClaude\x1fnoreply@anthropic.com\x1f2026-12-12T10:00:00+09:00\x1f고침\x1fduet\x1f\n\nsrc/x.ts\nsrc/한글.ts\n" +
      "\x1ebbb\x1fb1\x1f사람\x1fme@example.invalid\x1f2026-12-12T09:00:00+09:00\x1fwip\x1f\x1f\n\nREADME.md\n";
    const commits = parseLog(output);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({ sha: "aaa", shortSha: "a1", via: ["duet"], files: ["src/x.ts", "src/한글.ts"] });
    expect(commits[1]).toMatchObject({ sha: "bbb", via: [], files: ["README.md"], subject: "wip" });
  });

  it("ignores empty or broken chunks", () => {
    expect(parseLog("")).toEqual([]);
    expect(parseLog("\x1eonly\x1ftwo")).toEqual([]);
  });
});

describe("commitSource", () => {
  it("prefers the Via trailer, then the cloud author", () => {
    expect(commitSource({ via: ["Duet"], authorEmail: "me@example.invalid" })).toBe("duet");
    expect(commitSource({ via: [], authorEmail: "NoReply@Anthropic.com" })).toBe("cloud-claude");
    expect(commitSource({ via: ["other"], authorEmail: "me@example.invalid" })).toBeNull();
  });
});

describe("parseWorkingTree", () => {
  it("reads branch, upstream and every changed path", () => {
    const output = [
      "# branch.oid abc",
      "# branch.head main",
      "# branch.upstream origin/main",
      "# branch.ab +0 -2",
      "1 .M N... 100644 100644 100644 h1 h2 src/a b.ts",
      "2 R. N... 100644 100644 100644 h1 h2 R100 new.ts",
      "old.ts",
      "u UU N... 100644 100644 100644 100644 h1 h2 h3 conflict.ts",
      "? 새파일.md",
      "! ignored.log",
      "",
    ].join("\0");
    expect(parseWorkingTree(output)).toEqual({
      branch: "main",
      upstream: "origin/main",
      changed: ["src/a b.ts", "new.ts", "old.ts", "conflict.ts", "새파일.md"],
    });
  });

  it("treats a detached head as no branch and no upstream", () => {
    expect(parseWorkingTree("# branch.oid abc\0# branch.head (detached)\0")).toEqual({
      branch: null,
      upstream: null,
      changed: [],
    });
  });
});

describe("overlappingFiles", () => {
  it("returns sorted, deduped intersections", () => {
    expect(overlappingFiles(["b.ts", "a.ts", "b.ts", "c.ts"], ["a.ts", "b.ts"], "linux")).toEqual(["a.ts", "b.ts"]);
  });

  it("folds case on Windows only", () => {
    expect(overlappingFiles(["Src/A.ts"], ["src/a.ts"], "win32")).toEqual(["Src/A.ts"]);
    expect(overlappingFiles(["Src/A.ts"], ["src/a.ts"], "linux")).toEqual([]);
  });
});

describe("inspectRepo", () => {
  it("returns null outside a git repo or without an upstream", async () => {
    const plain = join(root, "plain");
    await mkdir(plain);
    expect(await inspectRepo(plain, { fetch: false })).toBeNull();
    await git(plain, "init", "-b", "main");
    await writeFile(join(plain, "a.txt"), "x\n");
    await git(plain, "add", "-A");
    await git(plain, ...HUMAN, "commit", "-m", "init");
    expect(await inspectRepo(plain, { fetch: false })).toBeNull();
  });

  it("fetches Duet and cloud commits without merging, and flags overlaps", async () => {
    const { local, cloud } = await setupRepos();
    const headBefore = (await git(local, "rev-parse", "HEAD")).trim();
    await cloudCommit(cloud, "a.txt", "Duet 수정\n\nVia: duet");
    await cloudCommit(cloud, "b.txt", "클라우드 수정", CLOUD);
    await cloudCommit(cloud, "c.txt", "사람 수정");
    await writeFile(join(local, "a.txt"), "local edit\n");

    const result = await inspectRepo(local, { fetch: true });

    expect(result).not.toBeNull();
    expect(result!.branch).toBe("main");
    expect(result!.upstream).toBe("origin/main");
    expect(result!.error).toBeNull();
    expect(result!.commits.map((commit) => [commit.subject, commit.source, commit.pending])).toEqual(
      expect.arrayContaining([
        ["Duet 수정", "duet", true],
        ["클라우드 수정", "cloud-claude", true],
      ]),
    );
    expect(result!.commits).toHaveLength(2);
    expect(result!.overlap).toEqual(["a.txt"]);
    // fetch만 했다 — 로컬 브랜치는 그대로다.
    expect((await git(local, "rev-parse", "HEAD")).trim()).toBe(headBefore);
  });

  it("keeps recent Duet commits after they are merged, but no longer pending", async () => {
    const { local, cloud } = await setupRepos();
    await cloudCommit(cloud, "a.txt", "Duet 수정\n\nVia: duet");
    await git(local, "pull", "--ff-only");

    const result = await inspectRepo(local, { fetch: false });

    expect(result!.commits).toHaveLength(1);
    expect(result!.commits[0]).toMatchObject({ source: "duet", pending: false });
    expect(result!.overlap).toEqual([]);
  });

  it("reads Korean file names unquoted so overlaps still match", async () => {
    const { local, cloud } = await setupRepos();
    await cloudCommit(cloud, "한글.md", "Duet 문서\n\nVia: duet");
    await writeFile(join(local, "한글.md"), "local\n");

    const result = await inspectRepo(local, { fetch: true });

    expect(result!.commits[0].files).toEqual(["한글.md"]);
    expect(result!.overlap).toEqual(["한글.md"]);
  });

  it("caps the files shown per commit", async () => {
    const { local, cloud } = await setupRepos();
    for (let index = 0; index < DUET_FILES_SHOWN + 3; index += 1) {
      await writeFile(join(cloud, `f${index}.txt`), "x\n");
    }
    await git(cloud, "add", "-A");
    await git(cloud, ...HUMAN, "commit", "-m", "많이\n\nVia: duet");
    await git(cloud, "push", "origin", "main");

    const result = await inspectRepo(local, { fetch: true });

    expect(result!.commits[0].files).toHaveLength(DUET_FILES_SHOWN);
    expect(result!.commits[0].fileCount).toBe(DUET_FILES_SHOWN + 3);
  });

  it("skips the fetch when the repo lock is busy, and says so", async () => {
    const { local, cloud } = await setupRepos();
    await cloudCommit(cloud, "a.txt", "Duet 수정\n\nVia: duet");

    const result = await inspectRepo(local, { fetch: true, withLock: async () => false });

    expect(result!.commits).toEqual([]);
    expect(result!.error).toContain("fetch를 건너뜀");
  });

  it("records a failed fetch and still answers from the local tracking branch", async () => {
    const { local, remote } = await setupRepos();
    await rm(remote, { recursive: true, force: true });

    const result = await inspectRepo(local, { fetch: true });

    expect(result).not.toBeNull();
    expect(result!.error).toBeTruthy();
    expect(result!.commits).toEqual([]);
  });
});
