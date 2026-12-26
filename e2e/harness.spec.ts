import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// 실제 앱의 폴더와 Drive를 건드리지 않게 물려받은 재정의 변수를 모두 버린다.
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(MULTI_CLI_WORK_|HM_|CODEX_HOME$|CLAUDE_CONFIG_DIR$)/.test(key)),
) as Record<string, string>;

const HOST = "fake-harness-host";

test("compares with another PC and fixes only the chosen setting", async () => {
  test.setTimeout(120_000);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-harness-e2e-"));
  const home = path.join(root, "home");
  const drive = path.join(root, "drive");
  const settingsFile = path.join(home, ".claude", "settings.json");
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  await fs.mkdir(path.join(home, ".claude"), { recursive: true });
  await fs.mkdir(path.join(home, ".codex"), { recursive: true });
  await fs.mkdir(path.join(drive, "harness"), { recursive: true });
  await fs.writeFile(settingsFile, json({ model: "haiku", theme: "dark", mine: "keep-me" }));
  await fs.writeFile(path.join(home, ".codex", "config.toml"), 'model = "local"\n');
  await fs.writeFile(path.join(home, ".claude.json"), json({ mcpServers: { "only-here": { type: "http", url: "https://example.com/mine" } } }));
  await fs.writeFile(path.join(drive, "harness", `${HOST}.json`), json({
    format: "multi-cli-work-harness", version: 1, hostId: HOST, pcName: "다른-PC", appVersion: "0.0.0-e2e", writtenAt: new Date().toISOString(),
    skipped: [{ section: "mcp", name: "local-search", reason: "로컬 서비스" }],
    files: {
      "manifest/packages.json": json({ schemaVersion: 1, packages: [] }),
      "manifest/tools.json": json({ schemaVersion: 1, tools: [] }),
      "manifest/plugins.json": json({ schemaVersion: 1, marketplaces: [], claude: { enabled: [] }, codex: { enabled: [] } }),
      "manifest/mcp.json": json({ schemaVersion: 1, servers: [{ name: "docs", url: "https://example.com/mcp", targets: ["claude"], profiles: ["full"] }] }),
      "manifest/skills.json": json({ schemaVersion: 1, external: [] }),
      "home/claude/settings.managed.json": json({ model: "opus" }),
    },
  }));

  const app = await electron.launch({
    args: [path.resolve("out/main/index.js")],
    env: {
      ...baseEnv,
      HM_HOME: home,
      HM_CLAUDE_HOME: path.join(home, ".claude"),
      HM_CODEX_HOME: path.join(home, ".codex"),
      CODEX_HOME: path.join(home, ".codex"),
      GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
      MULTI_CLI_WORK_USER_DATA: path.join(root, "user-data"),
      MULTI_CLI_WORK_HANDOFF_DIR: drive,
      MULTI_CLI_WORK_QMD_DIR: path.join(root, "qmd-kb"),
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
  try {
    const page = await app.firstWindow();
    await page.getByRole("menuitem", { name: "설정" }).click();
    await page.getByRole("button", { name: "PC · 프로필" }).click();
    const pcClass = page.getByRole("radiogroup", { name: "이 PC의 구분" });
    await expect(pcClass.getByRole("radio", { name: "정하지 않음" })).toBeChecked();
    await pcClass.getByRole("radio", { name: "회사" }).click();
    await expect(pcClass.getByRole("radio", { name: "회사" })).toBeChecked();
    await page.getByRole("button", { name: "하네스 열기" }).click();

    const dialog = page.getByRole("dialog", { name: "하네스" });
    // 버튼을 거치지 않고 불러도 회사 PC에서는 main이 거절한다.
    await dialog.getByText("내 문서 검색 (qmd)").click();
    if (process.platform === "win32") {
      await expect(dialog.getByText("회사 PC에는 개인 자료 검색을 설치하지 않습니다.")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "설치", exact: true })).toBeDisabled();
    }
    const refused = await page.evaluate(() => window.multiCliWork.harness.qmd.install(null).then(() => "설치됨", (error: Error) => error.message));
    expect(refused).toMatch(process.platform === "win32" ? /회사 PC/ : /Windows에서만/);
    await expect(fs.access(path.join(root, "qmd-kb"))).rejects.toThrow();
    if (process.env.QMD_SHOT) await page.screenshot({ path: process.env.QMD_SHOT });
    await dialog.getByText("내 문서 검색 (qmd)").click();
    await expect(dialog.getByText(/^차이 \d+개/)).toBeVisible({ timeout: 40_000 });
    await expect(dialog.getByRole("combobox")).toHaveValue(HOST);
    await expect(dialog.getByRole("row", { name: /docs \(Claude\)/ })).toContainText("없음");
    await dialog.getByText(/^이 PC에만 있는 항목/).click();
    await expect(dialog.getByText("only-here (Claude)")).toBeVisible();
    if (process.env.HARNESS_SHOT) await page.screenshot({ path: process.env.HARNESS_SHOT });

    await expect(dialog.getByText(`Drive 위치: ${drive}`)).toBeVisible();

    // 앱 기본 목록에는 만든 사람의 설정이 없다. 설정이 다른 이 PC에서도 고칠 것으로 나오지 않는다.
    await dialog.getByRole("combobox").selectOption("builtin");
    await expect(dialog.getByRole("row", { name: /docs \(Claude\)/ })).toHaveCount(0, { timeout: 40_000 });
    await dialog.getByLabel("차이만 보기").uncheck();
    await expect(dialog.getByRole("row", { name: /Codex CLI/ })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /설정|CLAUDE\.md|AGENTS\.md|git / })).toHaveCount(0);
    await dialog.getByLabel("차이만 보기").check();
    await dialog.getByRole("combobox").selectOption(HOST);

    const setting = dialog.getByRole("row", { name: /Claude 설정|settings\.json/ });
    await expect(setting).toContainText("다름");
    await setting.getByRole("checkbox").check();
    await dialog.getByRole("button", { name: "고른 1개 적용" }).click();
    await page.getByRole("dialog", { name: /적용할까요/ }).getByRole("button", { name: "적용", exact: true }).click();
    await expect(dialog.getByRole("region", { name: "적용 결과" })).toContainText("완료", { timeout: 40_000 });

    expect(JSON.parse(await fs.readFile(settingsFile, "utf8"))).toEqual({ model: "opus", theme: "dark", mine: "keep-me" });
    // 고르지 않은 것은 그대로이고, 올리기를 켜지 않았으므로 이 PC의 파일은 Drive에 없다.
    expect(await fs.readFile(path.join(home, ".codex", "config.toml"), "utf8")).toBe('model = "local"\n');
    expect(JSON.parse(await fs.readFile(path.join(home, ".claude.json"), "utf8")).mcpServers).not.toHaveProperty("docs");
    expect(await fs.readdir(path.join(drive, "harness"))).toEqual([`${HOST}.json`]);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
