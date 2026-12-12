// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scanV3Candidates, type CleanupScanContext } from "./cleanup-targets.js";

// git과 임시 파일을 많이 쓴다(HM vitest 설정의 testTimeout과 같다).
vi.setConfig({ testTimeout: 20_000 });

let home: string;
let repo: string;

function write(file: string, content: string | object): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

/** 대상이 지워진 디렉터리 링크. junction은 관리자 권한 없이 만들 수 있다. */
function brokenLink(link: string): void {
  const target = path.join(home, "gone", path.basename(link));
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, "junction");
  fs.rmSync(target, { recursive: true });
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "hm-cleanup-"));
  repo = path.join(home, "repo");

  write(path.join(repo, "plugins", "jinmin-skills", "skills", "agents-md-sync", "SKILL.md"), "x");
  write(path.join(home, ".claude", "settings.json"), { enabledPlugins: { "jinmin-skills@jinmin": true } });
  write(path.join(home, ".claude", "skills", "agents-md-sync", "SKILL.md"), "old copy");
  write(path.join(home, ".claude", "skills", "keep-me", "SKILL.md"), "loose skill that no plugin provides");
  brokenLink(path.join(home, ".claude", "skills", "broken"));
  brokenLink(path.join(home, ".agents", "skills", "also-broken"));
  write(path.join(home, ".claude", "plugins", "cache", "claude-hud", "0.1.0", "x.js"), "x");
  write(path.join(home, ".harness-manager", "board.json"), "{}");
  const oldLog = path.join(home, ".codex", "log", "codex-tui.log");
  write(oldLog, "log");
  const old = new Date(Date.now() - 40 * 86_400_000);
  fs.utimesSync(oldLog, old, old);
  write(path.join(home, ".codex", "log", "fresh.log"), "log");
  write(path.join(home, ".codex", "sessions", "2026", "s.jsonl"), "session");
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** HM `scan.ts`가 config 상수로 만들던 컨텍스트. 임시 홈만 본다. */
function scanContext(repoRoot: string | null): CleanupScanContext {
  return {
    home,
    claudeHome: path.join(home, ".claude"),
    codexHome: path.join(home, ".codex"),
    agentsSkillsDir: path.join(home, ".agents", "skills"),
    appStateDir: path.join(home, ".harness-manager"),
    repoRoot,
    staleDays: 30,
    now: Date.now(),
  };
}

describe("v3 정리 후보 검출", () => {
  it("깨진 링크·중복 스킬·남은 흔적·오래된 Codex 로그를 후보로 내고, 세션 기록과 남의 스킬은 건드리지 않는다", async () => {
    const candidates = await scanV3Candidates(scanContext(repo));
    const byCategory = (category: string) => candidates.filter((candidate) => candidate.category === category).map((candidate) => path.relative(home, candidate.path));
    expect(byCategory("broken-links").sort()).toEqual([path.join(".agents", "skills", "also-broken"), path.join(".claude", "skills", "broken")].sort());
    expect(byCategory("duplicate-skills")).toEqual([path.join(".claude", "skills", "agents-md-sync")]);
    expect(byCategory("leftovers").sort()).toEqual([path.join(".claude", "plugins", "cache", "claude-hud"), path.join(".harness-manager", "board.json")].sort());
    expect(byCategory("codex-logs")).toEqual([path.join(".codex", "log", "codex-tui.log")]);
    expect(candidates.some((candidate) => candidate.path.includes("keep-me") || candidate.path.includes("sessions"))).toBe(false);
  });

  it("레포를 모르거나 플러그인이 꺼져 있으면 중복 스킬을 후보로 내지 않는다", async () => {
    expect((await scanV3Candidates(scanContext(null))).some((candidate) => candidate.category === "duplicate-skills")).toBe(false);
    write(path.join(home, ".claude", "settings.json"), { enabledPlugins: { "jinmin-skills@jinmin": false } });
    expect((await scanV3Candidates(scanContext(repo))).some((candidate) => candidate.category === "duplicate-skills")).toBe(false);
  });
});

