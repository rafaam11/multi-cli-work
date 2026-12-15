import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import type { BrowserWindow } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { startAgentSession } from "./workspace-header-helpers";

/**
 * 원격 창 터미널의 글이 이 PC의 클립보드에 들어가는지 — 마우스로 끌어 고른 여러 줄을 Ctrl+C로, 마우스를 직접
 * 받는 프로그램에서는 그 프로그램의 복사 요청(OSC 52)으로.
 */
const execFileAsync = promisify(execFile);
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-07-11T12:00:00.000Z";
const SHELL_LABEL = process.platform === "win32" ? "PowerShell" : "Bash";

const PROGRAM_TEXT = "한글 복사\n둘째 줄";
/** Claude Code 전체 화면처럼 마우스를 직접 받는 프로그램. y를 받으면 글을 복사해 달라고 하고 끝난다. */
const COPY_PROGRAM = `
const modes = [1000, 1002, 1003, 1006];
const set = (on) => modes.map((mode) => "\\x1b[?" + mode + (on ? "h" : "l")).join("");
process.stdin.setRawMode(true);
process.stdin.on("data", (data) => {
  if (!data.toString().includes("y")) return;
  const text = Buffer.from(${JSON.stringify(PROGRAM_TEXT)}).toString("base64");
  process.stdout.write("\\x1b]52;c;" + text + "\\x07" + set(false), () => process.exit(0));
});
process.stdout.write(set(true) + "MOUSE_PROGRAM_READY\\r\\n");
`;

let tempRoot: string;
let app: ElectronApplication;
let page: Page;
let remote: Page;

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

test.describe.serial("Remote window copy", () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "multi-cli-work-remote-visual-"));
    const port = await freePort();
    const projectRoot = path.join(tempRoot, "sample-project");
    await fs.mkdir(projectRoot, { recursive: true });
    await fs.mkdir(path.join(tempRoot, "registry"), { recursive: true });
    await fs.mkdir(path.join(tempRoot, "user-data"), { recursive: true });
    await execFileAsync("git", ["init", "-b", "main"], { cwd: projectRoot });
    await fs.writeFile(path.join(projectRoot, "readme.md"), "sample\n", "utf8");
    await execFileAsync("git", ["add", "."], { cwd: projectRoot });
    await execFileAsync("git", ["-c", "user.email=e2e@example.com", "-c", "user.name=E2E", "commit", "-m", "init"], { cwd: projectRoot });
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

  test("copies a multi-line mouse selection with Ctrl+C", async () => {
    await expect(page.getByRole("heading", { name: "멀티 터미널 작업기" })).toBeVisible();
    await page.getByRole("button", { name: "Sample Project 폴더 선택" }).click();
    await startAgentSession(page, SHELL_LABEL);
    await expect.poll(() => page.evaluate(() => window.multiCliWork.remote.status().then((status) => status.state))).toBe("listening");
    const settings = JSON.parse(await fs.readFile(path.join(tempRoot, "user-data", "settings.json"), "utf8"));
    const pairing = await page.evaluate(() => window.multiCliWork.remote.issuePairingCode());
    const added = await page.evaluate(
      (input) => window.multiCliWork.remoteHosts.add(input),
      { address: `127.0.0.1:${settings.remote.port}`, code: pairing.code },
    );
    const remotePromise = app.waitForEvent("window");
    await page.getByRole("region", { name: "원격 PC" }).getByRole("button", { name: added.name }).click();
    remote = await remotePromise;
    await remote.setViewportSize({ width: 1280, height: 800 });

    const copied = async (terminal: Locator) => {
      const rows = terminal.locator(".xterm-rows");
      const from = (await rows.locator("> div", { hasText: /^COPY_ONE/ }).boundingBox())!;
      const to = (await rows.locator("> div", { hasText: /^COPY_THREE/ }).boundingBox())!;
      await remote.mouse.move(from.x + 2, from.y + from.height / 2);
      await remote.mouse.down();
      await remote.mouse.move(to.x + to.width - 2, to.y + to.height / 2, { steps: 12 });
      await remote.mouse.up();
      // 사람처럼 잠깐 뒤에 누른다 — 끌기 뒤에 오는 포커스·크기 변경이 고른 것을 지우는지까지 본다.
      await remote.waitForTimeout(1_000);
      await app.evaluate(({ clipboard }) => clipboard.writeText(""));
      await remote.keyboard.press("Control+c");
      await expect
        .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
        .toMatch(/COPY_ONE\s+COPY_TWO\s+COPY_THREE/);
    };

    // 원격 PC 창은 터미널 하나를 그린다. 목록에서 세션을 열면 그 자리에 붙는다.
    await expect(remote.locator(".d-app")).toBeVisible();
    await remote.getByRole("list", { name: "세션 목록" }).locator(".sl-row").first().click();
    const terminal = remote.locator(".d-terminal").getByRole("region", { name: /터미널$/ });
    await terminal.click();
    const command = process.platform === "win32"
      ? "Write-Output COPY_ONE COPY_TWO COPY_THREE"
      : "printf 'COPY_ONE\\nCOPY_TWO\\nCOPY_THREE\\n'";
    await remote.keyboard.type(command);
    await remote.keyboard.press("Enter");
    await expect(terminal.locator(".xterm-rows")).toContainText("COPY_THREE");

    await copied(terminal);
  });

  test("copies what a program that takes the mouse asks to copy", async () => {
    await fs.writeFile(path.join(tempRoot, "copy-program.cjs"), COPY_PROGRAM, "utf8");
    const terminal = remote.locator(".d-terminal").getByRole("region", { name: /터미널$/ });
    await terminal.click();
    await remote.keyboard.type("node ../copy-program.cjs");
    await remote.keyboard.press("Enter");
    const ready = terminal.locator(".xterm-rows > div", { hasText: /^MOUSE_PROGRAM_READY/ });
    await expect(ready).toBeVisible();

    // 끌기는 프로그램으로 간다 — xterm이 고른 것이 없어서 Ctrl+C로 복사할 글도 없다.
    const box = (await ready.boundingBox())!;
    await remote.mouse.move(box.x + 2, box.y + box.height / 2);
    await remote.mouse.down();
    await remote.mouse.move(box.x + 150, box.y + box.height / 2, { steps: 8 });
    await remote.mouse.up();
    // Windows에서는 보지 않는다: 내장 ConPTY는 옛 Node(CI의 22.12)가 켠 마우스 모드를 xterm에 넘기지 않는다.
    if (process.platform !== "win32") await expect(terminal.locator(".xterm-selection > div")).toHaveCount(0);

    const remoteWindow = await app.browserWindow(remote);
    await remoteWindow.evaluate((target: BrowserWindow) => target.focus());
    await expect.poll(() => remoteWindow.evaluate((target: BrowserWindow) => target.isFocused())).toBe(true);
    await app.evaluate(({ clipboard }) => clipboard.writeText("before"));
    await remote.keyboard.press("y");
    // Windows 클립보드는 줄바꿈을 CRLF로 돌려줄 수 있다.
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()).then((text) => text.replace(/\r\n/g, "\n")))
      .toBe(PROGRAM_TEXT);
  });
});
