import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Git Graph 테스트가 쓰는 진짜 임시 저장소. */
export class TestRepo {
  private constructor(readonly root: string) {}

  static async create(): Promise<TestRepo> {
    const repo = new TestRepo(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mcw-git-graph-"))));
    await repo.git("init", "-b", "main");
    await repo.git("config", "user.name", "테스터");
    await repo.git("config", "user.email", "test@example.com");
    await repo.git("config", "core.autocrlf", "false");
    await repo.git("config", "commit.gpgsign", "false");
    return repo;
  }

  async git(...args: string[]): Promise<string> {
    return (await exec("git", args, { cwd: this.root })).stdout.trim();
  }

  async write(name: string, content: string | Buffer): Promise<void> {
    await fs.mkdir(path.dirname(path.join(this.root, name)), { recursive: true });
    await fs.writeFile(path.join(this.root, name), content);
  }

  read(name: string): Promise<string> {
    return fs.readFile(path.join(this.root, name), "utf8");
  }

  async commit(name: string, content: string | Buffer, message: string): Promise<string> {
    await this.write(name, content);
    await this.git("add", ".");
    await this.git("commit", "-m", message);
    return this.head();
  }

  head(): Promise<string> {
    return this.git("rev-parse", "HEAD");
  }

  async remove(): Promise<void> {
    await fs.rm(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
