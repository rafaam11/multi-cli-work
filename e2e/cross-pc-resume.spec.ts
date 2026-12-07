import { _electron as electron, expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
test.skip(process.platform !== "win32", "Windows .cmd launcher");

const FAKE_HOST = "fake-host";
const PC_NAME = "다른-PC";
const SESSION_ID = "sess-resume-1";
const CLI_NAMES = ["claude.exe", "claude.cmd", "claude.bat", "claude.ps1", "claude"];

/**
 * The app picks a `.exe` over a `.cmd` anywhere on PATH, so a real Claude install would win over the
 * fake one. Every PATH entry that holds a `claude` is dropped; git and the rest stay.
 */
async function pathWithFakeClaude(bin: string): Promise<string> {
  const entries = (process.env.Path ?? process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const kept: string[] = [];
  for (const entry of entries) {
    const found = await Promise.all(
      CLI_NAMES.map((name) => fs.access(path.join(entry, name)).then(() => true, () => false)),
    );
    if (!found.some(Boolean)) kept.push(entry);
  }
  return [bin, ...kept].join(path.delimiter);
}

test("resumes another PC's session here with its handoff as the first prompt", async () => {
  test.setTimeout(120_000);
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mcw-cross-pc-resume-")));
  const userData = path.join(root, "user-data");
  const handoffDir = path.join(root, "drive");
  const pcsDir = path.join(handoffDir, "pcs");
  const hostDir = path.join(pcsDir, FAKE_HOST);
  const pcJson = path.join(hostDir, "pc.json");
  const handoffJson = path.join(hostDir, "handoffs", `${SESSION_ID}.json`);
  const repo = path.join(root, "repo");
  const bin = path.join(root, "bin");
  const inputLog = path.join(root, "claude-input.txt");
  const now = new Date().toISOString();

  // The other PC worked in a repo that exists here at the same absolute path, on the same branch.
  await fs.mkdir(repo, { recursive: true });
  await exec("git", ["init", "-b", "main"], { cwd: repo });
  await exec("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init"], { cwd: repo });

  // Only the model is simulated: it records whatever is typed into it.
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "fake.cjs"), `
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('claude test'); process.exit(0); }
const log = ${JSON.stringify(inputLog)};
fs.writeFileSync(log, '');
console.log('FAKE_CLAUDE_READY');
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (chunk) => fs.appendFileSync(log, chunk));
process.stdin.resume();
`);
  await fs.writeFile(path.join(bin, "claude.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0fake.cjs" %*\r\n`);

  const session = {
    sessionId: SESSION_ID,
    kind: "claude",
    provider: "claude",
    label: "Claude 1",
    status: "idle",
    lastActivityAt: now,
    closedAt: null,
    project: { name: "샘플", path: repo, pathKind: "absolute" },
    workProject: null,
    git: { branch: "main", head: "abcdef0123456789", remote: null, changedCount: 0, ahead: 0, behind: 0 },
    lastPrompt: { text: "로그인 화면을 고쳐 줘", at: now },
    lastReplyAt: now,
  };
  await fs.mkdir(path.join(hostDir, "handoffs"), { recursive: true });
  await fs.writeFile(pcJson, JSON.stringify({
    format: "multi-cli-work-pc", version: 1, hostId: FAKE_HOST, pcName: PC_NAME, appVersion: "0.0.0-e2e",
    online: false, writtenAt: now, sessions: [session],
  }));
  await fs.writeFile(handoffJson, JSON.stringify({
    format: "multi-cli-work-handoff", version: 1, hostId: FAKE_HOST, pcName: PC_NAME, writtenAt: now, session,
    lastPrompt: { text: "로그인 화면을 고쳐 줘", at: now, turnKey: "p-1", truncated: false },
    lastReply: { text: "로그인 버튼 위치를 고쳤습니다.", at: now, event: "Stop", turnKey: "p-1", truncated: false },
    replyMatchesPrompt: true,
    git: { branch: "main", head: "abcdef0123456789", changedFiles: [], changedCount: 0, ahead: 0, behind: 0, remote: null },
    authored: null,
  }));
  const seededMtimes = {
    pc: (await fs.stat(pcJson)).mtimeMs,
    handoff: (await fs.stat(handoffJson)).mtimeMs,
  };

  // Drop every inherited MULTI_CLI_WORK_* variable (this run may live inside Multi CLI Work) and PATH.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_") && key.toUpperCase() !== "PATH"),
  ) as Record<string, string>;
  const app = await electron.launch({
    args: [path.resolve("out/main/index.js")],
    env: {
      ...inherited,
      Path: await pathWithFakeClaude(bin),
      MULTI_CLI_WORK_USER_DATA: userData,
      MULTI_CLI_WORK_HANDOFF_DIR: handoffDir,
      ...Object.fromEntries([
        ["REGISTRY_PATH", "projects.json"], ["WORKSPACE_PATH", "workspace.json"],
        ["AGENTS_PATH", "agents.json"], ["WORK_PROJECTS_PATH", "work-projects.json"],
        ["WORKTREES_PATH", "worktrees.json"], ["WORKTREE_SCRIPTS_PATH", "scripts.json"],
        ["PROJECT_TAGS_PATH", "tags.json"], ["PR_REVIEWS_PATH", "reviews.json"],
        ["CLAUDE_CONFIG_DIR", "claude-config"], ["CLAUDE_PROJECTS_DIR", "claude-projects"],
        ["CODEX_SESSIONS_DIR", "codex-sessions"],
      ].map(([key, name]) => [`MULTI_CLI_WORK_${key}`, path.join(root, name)])),
    },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "홈 대시보드 열기" }).click();
    const card = page.getByRole("region", { name: "다른 PC에서 하던 일" });
    const row = card.locator("button.cross-pc-row");
    await expect(row).toHaveCount(1);

    // Click one: the row. Click two: the button.
    await row.click();
    const dialog = page.getByRole("dialog", { name: "다른 PC에서 하던 일" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(`열 위치: ${repo} (프로젝트 루트)`);
    await expect(dialog).toContainText("브랜치: main");
    await expect(dialog).not.toContainText("브랜치 다름");
    await expect(dialog.getByRole("combobox", { name: "에이전트" })).toHaveValue("claude");
    await dialog.getByRole("button", { name: "이 PC에서 이어받기" }).click();

    // The window closes and a Claude session opens in the repo.
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    const opened = await expect
      .poll(async () => {
        const list = await page.evaluate(() => window.multiCliWork.terminals.list());
        return list.find((entry) => entry.kind === "claude")?.cwd ?? null;
      }, { timeout: 15_000 })
      .not.toBeNull()
      .then(async () =>
        (await page.evaluate(() => window.multiCliWork.terminals.list())).find((entry) => entry.kind === "claude")!,
      );
    expect(await fs.realpath(opened.cwd)).toBe(repo);

    // The handoff reaches the CLI as its first prompt, with this PC's state at the end.
    await expect
      .poll(() => fs.readFile(inputLog, "utf8").catch(() => ""), { timeout: 30_000 })
      .toContain(`${PC_NAME}에서 하던 작업을 이어받는다. 먼저 \`git status\`로 아래 상태와 같은지 확인한다.`);
    await expect.poll(() => fs.readFile(inputLog, "utf8").catch(() => "")).toContain("## 이 PC 상태");

    // The claim lands in this PC's own folder, ids and times only.
    const claims = await expect
      .poll(async () => {
        for (const name of (await fs.readdir(pcsDir)).filter((entry) => entry !== FAKE_HOST)) {
          try {
            const file = JSON.parse(await fs.readFile(path.join(pcsDir, name, "claims.json"), "utf8")) as Record<string, unknown>;
            if (file.format === "multi-cli-work-claims" && file.hostId === name) return file;
          } catch {
            // not written yet
          }
        }
        return null;
      }, { timeout: 15_000 })
      .not.toBeNull()
      .then(async () => {
        for (const name of (await fs.readdir(pcsDir)).filter((entry) => entry !== FAKE_HOST)) {
          const file = path.join(pcsDir, name, "claims.json");
          if (await fs.access(file).then(() => true, () => false)) {
            return JSON.parse(await fs.readFile(file, "utf8")) as { claims: Array<Record<string, unknown>> };
          }
        }
        throw new Error("claims.json disappeared");
      });
    expect(claims.claims).toHaveLength(1);
    expect(Object.keys(claims.claims[0]).sort()).toEqual(["claimedAt", "sourceHostId", "sourceLastActivityAt", "sourceSessionId"]);
    expect(claims.claims[0]).toMatchObject({ sourceHostId: FAKE_HOST, sourceSessionId: SESSION_ID, sourceLastActivityAt: now });

    // Back home, the row carries the resume badge.
    await page.getByRole("button", { name: "홈 대시보드 열기" }).click();
    await expect(card.locator(".cross-pc-claim")).toContainText("이어받음", { timeout: 15_000 });

    // Resuming must never rewrite the other PC's files.
    expect((await fs.stat(pcJson)).mtimeMs).toBe(seededMtimes.pc);
    expect((await fs.stat(handoffJson)).mtimeMs).toBe(seededMtimes.handoff);
  } finally {
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); }).catch(() => undefined);
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
  }
});
