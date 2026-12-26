import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// This run may itself live inside Multi CLI Work, so drop every inherited MULTI_CLI_WORK_* variable
// before adding the overrides; otherwise the app would touch the real app's folders (and Drive).
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_")),
) as Record<string, string>;

const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
const mailText = (status: string, title: string, parent = "null") =>
  `---\ntask_id: 1\nstatus: ${status}\npriority: normal\ncreated: ${today}\nparent_task: ${parent}\n---\n# ${title}\n\n## 요청 사항\n1. 가짜 우편함의 시험 일감\n`;

/** 빌드된 앱을 임시 폴더로만 띄운다. */
const launch = (root: string, overrides: Record<string, string>) =>
  electron.launch({
    args: [path.resolve("out/main/index.js")],
    env: {
      ...baseEnv,
      CODEX_HOME: path.join(root, "codex-home"),
      HM_HOME: path.join(root, "hm-home"),
      MULTI_CLI_WORK_USER_DATA: path.join(root, "user-data"),
      ...overrides,
      ...Object.fromEntries([
        ["REGISTRY_PATH", "projects.json"], ["WORKSPACE_PATH", "workspace.json"],
        ["AGENTS_PATH", "agents.json"], ["WORK_PROJECTS_PATH", "work-projects.json"],
        ["WORKTREES_PATH", "worktrees.json"],
        ["PROJECT_TAGS_PATH", "tags.json"], ["PR_REVIEWS_PATH", "reviews.json"],
        ["CLAUDE_CONFIG_DIR", "claude-config"], ["CLAUDE_PROJECTS_DIR", "claude-projects"],
        ["CODEX_SESSIONS_DIR", "codex-sessions"],
      ].map(([key, name]) => [`MULTI_CLI_WORK_${key}`, path.join(root, name)])),
    },
  });

test("a prompt left for this PC is copied from the home exactly as it was written", async () => {
  test.setTimeout(120_000);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-pc-jobs-"));
  const mailbox = path.join(root, "mailbox");
  await fs.mkdir(path.join(mailbox, "아카이브"), { recursive: true });
  // 스냅샷의 문단은 8,000자에서 잘린다. 그보다 길고, 안에 코드 블록과 `#` 줄이 있다.
  const prompt = `먼저 돌려 봐\n\n\`\`\`bash\n# 승인 필요 없는 주석\nnpm test\n\`\`\`\n\n${"긴 설명 한 줄\n".repeat(2_000)}  <b>마지막</b> 줄`;
  const file = `${today}-duet-to-mcw-홈-할-일.md`;
  const text = `---\nstatus: pending\npriority: high\ncreated: ${today}\nrepo: rafaam11/multi-cli-work\n---\n\n# 업무 목적\n시험\n\n# 실행 프롬프트\n~~~~\n${prompt}\n~~~~\n`;
  await fs.writeFile(path.join(mailbox, file), text);
  await fs.writeFile(path.join(mailbox, `${today}-muse-to-mcw-블록-없음.md`), "---\nstatus: pending\n---\n# 실행 프롬프트\n글만 있다\n");
  await fs.writeFile(path.join(mailbox, `${today}-muse-to-pickle-남의-일.md`), text);
  const app = await launch(root, { MULTI_CLI_WORK_ASSISTANT_MAILBOX: mailbox, MULTI_CLI_WORK_SYSTEM_MAP: path.join(root, "systems") });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // 진짜 클립보드는 건드리지 않는다.
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = (copied) => void ((globalThis as unknown as { copied: string }).copied = copied);
    });
    await page.getByRole("button", { name: "홈 대시보드 열기" }).click();
    const jobs = page.getByRole("region", { name: "PC에서 할 일" });
    await expect(jobs.getByRole("listitem")).toHaveCount(2);
    await expect(jobs.getByRole("listitem").first()).toContainText("rafaam11/multi-cli-work");
    await expect(jobs.getByRole("button", { name: "블록 없음 복사" })).toBeDisabled();

    await jobs.getByRole("button", { name: "홈 할 일 복사" }).click();
    await expect(jobs.getByRole("status").first()).toContainText("복사했습니다");
    expect(await app.evaluate(() => (globalThis as unknown as { copied: string }).copied)).toBe(prompt);
    await jobs.getByRole("button", { name: /급함.*홈 할 일/ }).click();
    expect(await jobs.locator("pre").textContent()).toBe(prompt);

    // 할 일이 아닌 우편과 목록에 없는 이름은 내주지 않는다.
    const ask = (name: string) => page.evaluate((one) => window.multiCliWork.assistants.prompt(one), name);
    await expect(ask(`${today}-muse-to-pickle-남의-일.md`)).rejects.toThrow(/PC에서 할 일이 아닌/);
    await expect(ask("../user-data/settings.json")).rejects.toThrow(/우편함에 없는 파일/);

    expect(await fs.readFile(path.join(mailbox, file), "utf8")).toBe(text);
    expect(await fs.readdir(mailbox)).toHaveLength(4);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
