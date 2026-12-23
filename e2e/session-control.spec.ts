import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { startAgentSession } from "./workspace-header-helpers";

const execFileAsync = promisify(execFile);

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-07-11T12:00:00.000Z";
const WINDOWS = process.platform === "win32";
const SHELL_ID = WINDOWS ? "powershell" : "bash";
const SHELL_LABEL = WINDOWS ? "PowerShell" : "Bash";
const echo = (text: string) => (WINDOWS ? `Write-Output ${text}` : `echo ${text}`);

let tempRoot: string;
let app: ElectronApplication;
let page: Page;
let port: number;
let hostName: string;
let deviceName: string;
let sockets = 0;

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

async function openRemote(): Promise<Page> {
  const opened = app.waitForEvent("window", {
    predicate: (candidate) => {
      candidate.on("websocket", () => {
        sockets += 1;
      });
      return true;
    },
  });
  await page.getByRole("region", { name: "원격 PC" }).getByRole("button", { name: hostName }).click();
  const remote = await opened;
  await expect(remote.locator(".d-app")).toBeVisible();
  return remote;
}

/** 터미널에 명령을 친다. 실제로 들어가는지는 부르는 쪽이 출력으로 확인한다. */
async function typeCommand(owner: Page, terminal: Locator, command: string): Promise<void> {
  await terminal.locator(".xterm-helper-textarea").focus();
  await owner.keyboard.type(command);
  await owner.keyboard.press("Enter");
}

/** 명령이 끝나 그 글자만 있는 출력 줄이 나왔다(친 명령 줄은 앞에 프롬프트가 있어 맞지 않는다). */
async function expectOutput(terminal: Locator, text: string): Promise<void> {
  await expect(terminal.locator(".xterm-rows > div").filter({ hasText: new RegExp(`^${text}$`) })).not.toHaveCount(0);
}

/** 앱 하나가 호스트이자 원격 PC 창이다(remote-size.spec.ts와 같은 구성). */
test.describe.serial("Session control", () => {
  test.setTimeout(90_000);

  test.beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "multi-cli-work-session-control-"));
    port = await freePort();
    const projectRoot = path.join(tempRoot, "sample-project");
    await Promise.all(
      [projectRoot, ...["registry", "codex-sessions", "user-data"].map((name) => path.join(tempRoot, name))].map((dir) =>
        fs.mkdir(dir, { recursive: true }),
      ),
    );
    await execFileAsync("git", ["init", "-b", "main"], { cwd: projectRoot });
    await fs.writeFile(
      path.join(tempRoot, "registry", "projects.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        updatedAt: NOW,
        projects: {
          [PROJECT_ID]: {
            id: PROJECT_ID,
            rootPath: projectRoot,
            displayName: "Sample Project",
            sources: ["manual"],
            providerRefs: { claude: [], codex: [] },
            status: "진행중",
            memo: "",
            tracks: [],
            hidden: false,
            order: 0,
            createdAt: NOW,
            updatedAt: NOW,
          },
        },
      })}\n`,
      "utf8",
    );
    await fs.writeFile(
      path.join(tempRoot, "user-data", "settings.json"),
      `${JSON.stringify({ remote: { enabled: true, port } })}\n`,
      "utf8",
    );
    app = await electron.launch({
      args: [path.resolve("out/main/index.js")],
      env: {
        ...process.env,
        ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        MULTI_CLI_WORK_USER_DATA: path.join(tempRoot, "user-data"),
        MULTI_CLI_WORK_REGISTRY_PATH: path.join(tempRoot, "registry", "projects.json"),
        MULTI_CLI_WORK_CODEX_SESSIONS_DIR: path.join(tempRoot, "codex-sessions"),
        MULTI_CLI_WORK_AGENTS_PATH: path.join(tempRoot, "registry", "agents.json"),
        MULTI_CLI_WORK_WORK_PROJECTS_PATH: path.join(tempRoot, "registry", "work-projects.json"),
        MULTI_CLI_WORK_WORKTREES_PATH: path.join(tempRoot, "registry", "worktrees.json"),
        MULTI_CLI_WORK_CLAUDE_CONFIG_DIR: path.join(tempRoot, "claude-config"),
        MULTI_CLI_WORK_PR_REVIEWS_PATH: path.join(tempRoot, "registry", "pr-reviews.json"),
        MULTI_CLI_WORK_WORKSPACE_PATH: path.join(tempRoot, "registry", "workspace.json"),
        MULTI_CLI_WORK_PROJECT_TAGS_PATH: path.join(tempRoot, "registry", "project-tags.json"),
        MULTI_CLI_WORK_REMOTE_BIND: "127.0.0.1",
      },
    });
    page = await app.firstWindow();
    // remote-window.spec.ts와 같은 이유: Linux CI에는 OS 키링이 없다.
    await app.evaluate(({ safeStorage }) => {
      (safeStorage as unknown as { setUsePlainTextEncryption?: (use: boolean) => void }).setUsePlainTextEncryption?.(true);
    });
    await expect(page.getByRole("heading", { name: "멀티 터미널 작업기" })).toBeVisible();
    await page.getByRole("button", { name: "Sample Project 폴더 선택" }).click();
    await startAgentSession(page, SHELL_LABEL);
    await expect(page.getByRole("region", { name: `${SHELL_ID} 터미널` })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.multiCliWork.remote.status().then((status) => status.state)))
      .toBe("listening");
    const pairing = await page.evaluate(() => window.multiCliWork.remote.issuePairingCode());
    const added = await page.evaluate((input) => window.multiCliWork.remoteHosts.add(input), {
      address: `127.0.0.1:${port}`,
      code: pairing.code,
    });
    hostName = added.name;
    deviceName = (await page.evaluate(() => window.multiCliWork.remote.listDevices()))[0]!.name;
  });

  test.afterAll(async () => {
    await app?.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }).catch(() => undefined);
    await app?.close().catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  });

  test("one side types at a time, the other takes control back, and a view-only device only watches @smoke", async () => {
    const local = page.getByRole("region", { name: `${SHELL_ID} 터미널` });
    const localBand = page.locator(".control-band");
    const remotePage = await openRemote();
    await remotePage.getByRole("list", { name: "세션 목록" }).locator(".sl-row").click();
    const remote = remotePage.locator(".d-terminal");
    const remoteBand = remotePage.locator(".control-band");
    await expect(remote.locator(".xterm-rows")).toBeVisible();
    await expect(localBand).toHaveCount(0);
    await expect(remoteBand).toHaveCount(0);

    // 1. 원격에서 먼저 쳤다 — 원격이 제어한다.
    await typeCommand(remotePage, remote, echo("REMOTE_ONE"));
    await expectOutput(remote, "REMOTE_ONE");
    await expect(localBand).toContainText(`원격(${deviceName})이 제어 중`);
    await expect(remoteBand).toHaveCount(0);

    // 2. PC에서 친 글자는 들어가지 않는다(아래 LOCAL_TWO가 나온 뒤 함께 확인한다).
    await typeCommand(page, local, echo("LOCAL_BLOCKED"));

    // 3. PC가 가져온다.
    await localBand.getByRole("button", { name: "가져오기" }).click();
    await expect(localBand).toHaveCount(0);
    await expect(remoteBand).toContainText("PC에서 제어 중");
    await typeCommand(page, local, echo("LOCAL_TWO"));
    await expectOutput(local, "LOCAL_TWO");
    await expect(local.locator(".xterm-rows")).not.toContainText("LOCAL_BLOCKED");

    // 4. 연결된 채 보기 전용으로 바꾼다.
    await page.getByRole("menuitem", { name: "설정" }).click();
    const settings = page.getByRole("dialog", { name: "설정", exact: true });
    await settings.getByRole("button", { name: "원격", exact: true }).click();
    await settings.getByLabel(`${deviceName} 권한`).selectOption("view");
    await expect(remoteBand).toContainText("보기 전용");
    await expect(remoteBand.getByRole("button")).toHaveCount(0);
    await expect(remotePage.getByRole("button", { name: "새 세션" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();

    await typeCommand(remotePage, remote, echo("VIEW_BLOCKED"));
    await typeCommand(page, local, echo("LOCAL_THREE"));
    await expectOutput(local, "LOCAL_THREE");
    await expect(local.locator(".xterm-rows")).not.toContainText("VIEW_BLOCKED");
    // 보기는 계속 된다. 연결도 처음 그대로다.
    await expect(remote.locator(".xterm-rows")).toContainText("LOCAL_THREE");
    expect(sockets).toBe(1);
  });
});
