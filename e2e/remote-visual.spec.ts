import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { startAgentSession } from "./workspace-header-helpers";

/**
 * 원격 PC 창(데스크 앱)을 1440×900으로 한 장 찍고, 촘촘한 줄 높이(칸 머리줄·목록 행 24px)를 확인한다.
 * 캡처는 테스트 출력 폴더에 남는다 — `MCW_VISUAL_DIR=<폴더>`를 주면 그 폴더에 남긴다.
 */
const SHOT_DIR = process.env.MCW_VISUAL_DIR;
const DESK_ROW_PX = 24;
const execFileAsync = promisify(execFile);
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-07-11T12:00:00.000Z";
const SHELL_LABEL = process.platform === "win32" ? "PowerShell" : "Bash";

let tempRoot: string;
let app: ElectronApplication;
let page: Page;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const found = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(found));
    });
  });
}

test.describe.serial("Remote window visuals", () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "multi-cli-work-remote-visual-"));
    const port = await freePort();
    const projectRoot = path.join(tempRoot, "sample-project");
    await fs.mkdir(projectRoot, { recursive: true });
    await fs.mkdir(path.join(tempRoot, "registry"), { recursive: true });
    await fs.mkdir(path.join(tempRoot, "user-data"), { recursive: true });
    if (SHOT_DIR) await fs.mkdir(SHOT_DIR, { recursive: true });
    await execFileAsync("git", ["init", "-b", "main"], { cwd: projectRoot });
    await fs.writeFile(path.join(projectRoot, "readme.md"), "sample\n", "utf8");
    await execFileAsync("git", ["add", "."], { cwd: projectRoot });
    await execFileAsync("git", ["-c", "user.email=e2e@example.com", "-c", "user.name=E2E", "commit", "-m", "init"], { cwd: projectRoot });
    await execFileAsync("git", ["-C", projectRoot, "worktree", "add", "-b", "feat/remote", path.join(tempRoot, "remote-worktree")]);
    await fs.writeFile(
      path.join(tempRoot, "registry", "projects.json"),
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: NOW,
        projects: {
          [PROJECT_ID]: {
            id: PROJECT_ID, rootPath: projectRoot, displayName: "Sample Project", sources: ["manual"],
            providerRefs: { claude: [], codex: [] }, status: "진행중", memo: "", tracks: [], hidden: false, order: 0,
            createdAt: NOW, updatedAt: NOW,
          },
        },
      }),
      "utf8",
    );
    await fs.writeFile(path.join(tempRoot, "user-data", "settings.json"), JSON.stringify({ remote: { enabled: true, port } }), "utf8");
    const registry = (name: string) => path.join(tempRoot, "registry", name);
    app = await electron.launch({
      args: [path.resolve("out/main/index.js")],
      env: {
        ...process.env,
        ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        MULTI_CLI_WORK_USER_DATA: path.join(tempRoot, "user-data"),
        MULTI_CLI_WORK_REGISTRY_PATH: registry("projects.json"),
        MULTI_CLI_WORK_CODEX_SESSIONS_DIR: path.join(tempRoot, "codex-sessions"),
        MULTI_CLI_WORK_AGENTS_PATH: registry("agents.json"),
        MULTI_CLI_WORK_WORK_PROJECTS_PATH: registry("work-projects.json"),
        MULTI_CLI_WORK_WORKTREES_PATH: registry("worktrees.json"),
        MULTI_CLI_WORK_WORKTREE_SCRIPTS_PATH: registry("worktree-scripts.json"),
        MULTI_CLI_WORK_CLAUDE_CONFIG_DIR: path.join(tempRoot, "claude-config"),
        MULTI_CLI_WORK_PR_REVIEWS_PATH: registry("pr-reviews.json"),
        MULTI_CLI_WORK_WORKSPACE_PATH: registry("workspace.json"),
        MULTI_CLI_WORK_PROJECT_TAGS_PATH: registry("project-tags.json"),
        MULTI_CLI_WORK_REMOTE_BIND: "127.0.0.1",
      },
    });
    page = await app.firstWindow();
    await app.evaluate(({ safeStorage }) => {
      (safeStorage as unknown as { setUsePlainTextEncryption?: (use: boolean) => void }).setUsePlainTextEncryption?.(true);
    });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.unmaximize();
      window?.setContentSize(1440, 900);
    });
    void port;
  });

  test.afterAll(async () => {
    await app?.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }).catch(() => undefined);
    await app?.close().catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  });

  test("captures the desk app at 1440×900 with 24px pane header and list rows", async () => {
    await expect(page.getByRole("heading", { name: "멀티 터미널 작업기" })).toBeVisible();
    await page.getByRole("button", { name: "Sample Project 폴더 선택" }).click();
    // 목록에 여러 줄이 보이게 세션을 셋 띄운다.
    await startAgentSession(page, SHELL_LABEL);
    await startAgentSession(page, SHELL_LABEL);
    await startAgentSession(page, SHELL_LABEL);
    await expect(page.locator(".grid-pane")).toHaveCount(3);
    await expect.poll(() => page.evaluate(() => window.multiCliWork.remote.status().then((status) => status.state))).toBe("listening");
    const settings = JSON.parse(await fs.readFile(path.join(tempRoot, "user-data", "settings.json"), "utf8"));
    const pairing = await page.evaluate(() => window.multiCliWork.remote.issuePairingCode());
    const added = await page.evaluate(
      (input) => window.multiCliWork.remoteHosts.add(input),
      { address: `127.0.0.1:${settings.remote.port}`, code: pairing.code },
    );
    const remotePromise = app.waitForEvent("window");
    await page.getByRole("region", { name: "원격 PC" }).getByRole("button", { name: added.name }).click();
    const remote = await remotePromise;
    await remote.setViewportSize({ width: 1440, height: 900 });
    await expect(remote.locator(".d-app")).toBeVisible();

    const rows = remote.getByRole("list", { name: "세션 목록" }).locator(".sl-row");
    await expect(rows).toHaveCount(3);
    await rows.first().click();
    const terminalRows = remote.locator(".d-terminal .xterm-rows");
    await expect(terminalRows).toBeVisible();
    await remote.keyboard.type(process.platform === "win32" ? "Write-Output MCW_DESK_SHOT" : "echo MCW_DESK_SHOT");
    await remote.keyboard.press("Enter");
    await expect(terminalRows).toContainText("MCW_DESK_SHOT");

    // 촘촘한 한 줄: 칸 머리줄과 목록 행은 24px이다.
    const paneHead = await remote.locator(".d-pane-head").boundingBox();
    expect(paneHead?.height).toBe(DESK_ROW_PX);
    const rowHeights = await rows.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
    expect(rowHeights).toEqual([DESK_ROW_PX, DESK_ROW_PX, DESK_ROW_PX]);

    const shotPath = SHOT_DIR ? path.join(SHOT_DIR, "desk-1440x900.png") : test.info().outputPath("desk-1440x900.png");
    await remote.screenshot({ path: shotPath });
    await test.info().attach("desk-1440x900", { path: shotPath, contentType: "image/png" });
  });
});
