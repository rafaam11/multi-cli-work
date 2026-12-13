// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { devRepoRoot, JINMIN_GITHUB_SOURCE, jinminDirectory, jinminSource } from "./jinmin-source.js";

let root: string;
let claudeHome: string;

function write(file: string, content: object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(content));
}

/** 마켓플레이스 파일이 있는 폴더. name을 주면 package.json도 쓴다. */
function marketplaceDir(name: string, packageName?: string): string {
  const dir = path.join(root, name);
  write(path.join(dir, ".claude-plugin", "marketplace.json"), { name: "jinmin", plugins: [] });
  if (packageName) write(path.join(dir, "package.json"), { name: packageName });
  return dir;
}

function register(dir: string): void {
  write(path.join(claudeHome, "plugins", "known_marketplaces.json"), { jinmin: { source: { source: "directory", path: dir } } });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hm-jinmin-"));
  claudeHome = path.join(root, ".claude");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("jinmin 마켓플레이스 소스 경로 규칙", () => {
  it("개발 실행의 레포 루트는 out/main 번들 위치에서만 찾는다", () => {
    const repo = path.join(root, "multi-cli-work");
    expect(devRepoRoot(path.join(repo, "out", "main"))).toBe(repo);
    expect(devRepoRoot(path.join(root, "resources", "app.asar", "out", "main"))).toBeNull();
    expect(devRepoRoot(path.join(repo, "src", "main", "harness"))).toBeNull();
  });

  it("HM_JINMIN_DIR → 개발 레포 → 등록된 directory 순서로 고른다", () => {
    const fromEnv = marketplaceDir("from-env");
    const dev = marketplaceDir("dev-repo", "multi-cli-work");
    const registered = marketplaceDir("registered");
    register(registered);
    const devMain = path.join(dev, "out", "main");
    expect(jinminDirectory(claudeHome, { HM_JINMIN_DIR: fromEnv }, devMain)).toBe(fromEnv);
    expect(jinminDirectory(claudeHome, {}, devMain)).toBe(dev);
    expect(jinminDirectory(claudeHome, {}, path.join(root, "app.asar", "out", "main"))).toBe(registered);
  });

  it("마켓플레이스 파일이 없는 후보는 건너뛰고, 남는 것이 없으면 GitHub 소스를 쓴다", () => {
    const registered = marketplaceDir("registered");
    register(registered);
    expect(jinminDirectory(claudeHome, { HM_JINMIN_DIR: path.join(root, "missing") }, root)).toBe(registered);
    fs.rmSync(registered, { recursive: true });
    expect(jinminDirectory(claudeHome, {}, root)).toBeNull();
    expect(jinminSource("directory", claudeHome, {})).toBe(JINMIN_GITHUB_SOURCE);
  });

  it("폐기하는 harness-manager 클론은 마켓플레이스가 있어도 쓰지 않는다", () => {
    register(marketplaceDir("harness-manager", "harness-manager"));
    expect(jinminDirectory(claudeHome, {}, root)).toBeNull();
  });

  it("github 설정이면 directory 후보가 있어도 GitHub 소스다", () => {
    const fromEnv = marketplaceDir("from-env");
    expect(jinminSource("github", claudeHome, { HM_JINMIN_DIR: fromEnv })).toBe(JINMIN_GITHUB_SOURCE);
    expect(jinminSource("directory", claudeHome, { HM_JINMIN_DIR: fromEnv })).toBe(fromEnv);
  });
});
