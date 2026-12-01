import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGitContext, stripUrlCredentials } from "./git-context";

const execute = promisify(execFile);
const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

let root: string;

async function git(cwd: string, ...args: string[]): Promise<void> {
  await execute("git", ["-C", cwd, ...args], { windowsHide: true });
}

async function commitAll(cwd: string, message: string): Promise<void> {
  await git(cwd, "add", "-A");
  await git(cwd, ...IDENTITY, "commit", "-m", message);
}

async function initRepo(name: string): Promise<string> {
  const repo = join(root, name);
  await mkdir(repo, { recursive: true });
  await git(repo, "init", "-b", "main");
  return repo;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "git-context-"));
  vi.stubEnv("GIT_CEILING_DIRECTORIES", root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("readGitContext", () => {
  it("reads branch, head and changed files with Korean names unquoted", async () => {
    const repo = await initRepo("repo");
    await writeFile(join(repo, "a.txt"), "one\n");
    await commitAll(repo, "init");
    await writeFile(join(repo, "a.txt"), "two\n");
    await writeFile(join(repo, "한글.txt"), "x\n");

    const ctx = await readGitContext(repo);

    expect(ctx).not.toBeNull();
    expect(ctx!.branch).toBe("main");
    expect(ctx!.head).toMatch(/^[0-9a-f]{40}$/);
    expect(ctx!.changedFiles).toEqual(
      expect.arrayContaining([
        { status: " M", path: "a.txt" },
        { status: "??", path: "한글.txt" },
      ]),
    );
    expect(ctx!.changedCount).toBe(2);
    expect(ctx!.ahead).toBeNull();
    expect(ctx!.behind).toBeNull();
    expect(ctx!.remote).toBeNull();
  });

  it("caps changed files at 50 and keeps the full count", async () => {
    const repo = await initRepo("repo");
    await writeFile(join(repo, "seed.txt"), "s\n");
    await commitAll(repo, "init");
    for (let i = 0; i < 55; i++) await writeFile(join(repo, `f${i}.txt`), "x\n");

    const ctx = await readGitContext(repo);

    expect(ctx!.changedFiles).toHaveLength(50);
    expect(ctx!.changedCount).toBe(55);
  });

  it("counts ahead and behind against the upstream", async () => {
    const origin = join(root, "origin.git");
    await mkdir(origin);
    await git(origin, "init", "--bare", "-b", "main");
    const repo = await initRepo("repo");
    await writeFile(join(repo, "a.txt"), "one\n");
    await commitAll(repo, "init");
    await git(repo, "remote", "add", "origin", origin);
    await git(repo, "push", "-u", "origin", "main");
    await writeFile(join(repo, "b.txt"), "two\n");
    await commitAll(repo, "local");

    const ctx = await readGitContext(repo);

    expect(ctx!.ahead).toBe(1);
    expect(ctx!.behind).toBe(0);
    expect(ctx!.remote).not.toBeNull();
    expect(ctx!.remote!.replace(/\\/g, "/")).toBe(origin.replace(/\\/g, "/"));
  });

  it("returns null for a folder that is not a repository or no longer exists", async () => {
    const empty = join(root, "empty");
    await mkdir(empty);

    await expect(readGitContext(empty)).resolves.toBeNull();
    await expect(readGitContext(join(root, "missing"))).resolves.toBeNull();
  });
});

describe("stripUrlCredentials", () => {
  it("strips user info from remote URLs", () => {
    expect(stripUrlCredentials("https://user:tok@github.com/o/r.git")).toBe("https://github.com/o/r.git");
    expect(stripUrlCredentials("git@github.com:o/r.git")).toBe("git@github.com:o/r.git");
    expect(stripUrlCredentials("https://github.com/o/r.git")).toBe("https://github.com/o/r.git");
  });
});
