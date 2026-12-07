import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { BrowserWindow } from "electron";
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
/**
 * 셸이 터미널에 장치 속성(DA1)을 묻는다. Linux에서는 호스트·원격 xterm이 저절로 답한다. Windows의 내장 ConPTY는
 * 이 질의를 스스로 답해 그 답을 셸 입력에 넣는다. 어느 쪽이든 답은 셸 입력으로 돌아오므로, 다음 명령 앞에 붙지
 * 않게 같은 줄에서 읽어 비운다. Linux는 두 xterm의 답(각각 `c`로 끝난다)을 하나씩 끝까지 받는다 — 가려진 창의
 * xterm은 타이머가 느려져 1초 넘게 늦게 답하기도 하고, 그 답이 다음 테스트의 명령 앞에 붙었다(CI ubuntu-22.04).
 */
const DEVICE_ATTRIBUTES_QUERY = WINDOWS
  ? "[Console]::Write([char]27 + '[c'); while ([Console]::KeyAvailable) { $null = [Console]::ReadKey($true) }; Write-Output ('MCW_DA_DRAINED_' + (40+2))"
  : "printf '\\033[c'; read -rs -d c -t 5; read -rs -d c -t 5; echo MCW_DA_DRAINED_$((40+2))";
/** 위 명령이 답을 다 읽고 끝났다는 출력 줄. 명령 글자에는 없는 값이라 명령 줄이 접혀도 헷갈리지 않는다. */
const DEVICE_ATTRIBUTES_DRAINED = /^MCW_DA_DRAINED_42$/;
/** 원격 xterm(FitAddon)이 스크롤바 자리로 빼는 폭 — 데스크 화면은 overviewRuler를 쓰지 않는다. */
const SCROLLBAR_WIDTH = 14;

interface Grid {
  cols: number;
  rows: number;
}

let tempRoot: string;
let app: ElectronApplication;
let page: Page;
let port: number;
let hostName: string;
let sessionId: string;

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

interface SentMessage {
  type?: string;
  sessionId?: string;
  data?: string;
}
/** 지금 원격 창이 연 웹소켓 수와, 그 창이 호스트에 보낸 메시지들(보낸 순서). 창을 새로 열면 비운다. */
let sockets = 0;
let sent: SentMessage[] = [];

/** 사이드바의 호스트 버튼으로 원격 창을 연다. 페이지가 연결을 열기 전에 보내는 메시지를 지켜보기 시작한다. */
async function openRemote(): Promise<Page> {
  sockets = 0;
  sent = [];
  const opened = app.waitForEvent("window", {
    predicate: (candidate) => {
      candidate.on("websocket", (socket) => {
        sockets += 1;
        socket.on("framesent", (frame) => {
          const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
          try {
            sent.push(JSON.parse(text) as SentMessage);
          } catch {
            /* JSON이 아닌 프레임은 적지 않는다. */
          }
        });
      });
      return true;
    },
  });
  await page.getByRole("region", { name: "원격 PC" }).getByRole("button", { name: hostName }).click();
  const remote = await opened;
  await expect(remote.locator(".d-app")).toBeVisible();
  await expect.poll(() => sockets).toBe(1);
  return remote;
}

/** xterm이 포커스를 얻고 잃을 때 저절로 보내는 보고. 사람이 친 글자가 아니다. */
const isFocusReport = (data: string | undefined) => data === "\u001b[I" || data === "\u001b[O";

function sessionRow(remote: Page) {
  return remote.getByRole("list", { name: "세션 목록" }).locator(".sl-row");
}

/** 그 페이지를 띄운 BrowserWindow(main 프로세스 쪽 핸들). */
function browserWindow(target: Page) {
  return app.browserWindow(target);
}

/** 호스트 화면 기준으로 이 세션의 크기를 기기가 쥐고 있는지. */
function deviceOwnsSize(): Promise<boolean> {
  return page.evaluate(
    (id) => window.multiCliWork.terminals.sizeOwners().then((owners) => owners.some((owner) => owner.sessionId === id)),
    sessionId,
  );
}

/**
 * 원격 칸의 xterm이 지금 그린 격자와, 그 자리에 FitAddon이 제안할 격자. FitAddon.proposeDimensions와 같은
 * 셈이다: 부모(.t-host) 크기에서 padding·스크롤바를 빼고 칸 크기로 나눈다. 칸 크기는 DOM 렌더러가 줄마다
 * 적어 둔 값이다 — 줄 높이가 칸 높이, 줄 너비(열 × 칸 너비)를 xterm과 같은 방식으로 잰 글자 폭으로 나누면 열이다.
 */
function remoteFit(remote: Page): Promise<{ drawn: Grid; proposed: Grid } | null> {
  return remote.evaluate((scrollbar) => {
    const host = document.querySelector<HTMLElement>(".d-terminal .t-host");
    const element = host?.querySelector<HTMLElement>(".xterm");
    const rowContainer = element?.querySelector<HTMLElement>(".xterm-rows");
    const firstRow = rowContainer?.firstElementChild as HTMLElement | null | undefined;
    if (!host || !element || !rowContainer || !firstRow) return null;
    const font = getComputedStyle(rowContainer);
    const context = new OffscreenCanvas(1, 1).getContext("2d");
    if (!context) return null;
    context.font = `${font.fontSize} ${font.fontFamily}`;
    const charWidth = context.measureText("W").width;
    const canvasWidth = parseFloat(firstRow.style.width);
    const cellHeight = parseFloat(firstRow.style.height);
    if (!(charWidth > 0 && canvasWidth > 0 && cellHeight > 0)) return null;
    const cols = Math.round(canvasWidth / charWidth);
    const cellWidth = canvasWidth / cols;
    const parent = getComputedStyle(host);
    const own = getComputedStyle(element);
    const width =
      Math.max(0, parseInt(parent.width)) - parseInt(own.paddingLeft) - parseInt(own.paddingRight) - scrollbar;
    const height = parseInt(parent.height) - parseInt(own.paddingTop) - parseInt(own.paddingBottom);
    return {
      drawn: { cols, rows: rowContainer.children.length },
      proposed: { cols: Math.max(2, Math.floor(width / cellWidth)), rows: Math.max(1, Math.floor(height / cellHeight)) },
    };
  }, SCROLLBAR_WIDTH);
}

/** 두 격자가 한 칸 안으로 같다. */
function nearGrid(a: Grid, b: Grid): boolean {
  return Math.abs(a.cols - b.cols) <= 1 && Math.abs(a.rows - b.rows) <= 1;
}

/**
 * 원격 칸이 지금 자리에 맞춰 다시 그린 격자. `previous`와 같으면 아직 맞추기 전이다.
 * 그린 격자와 제안이 한 칸까지 어긋나는 것은 받아들인다 — xterm의 칸 너비는 반올림한 줄 너비를 열 수로
 * 나눈 값이라 지금 열 수에 따라 조금씩 다르다. 그래서 같은 자리라도 103열에서 맞추면 99열, 99열에서 다시
 * 재면 100열을 제안할 수 있다(CI windows-2022의 최대화 해제). 앱은 크기가 바뀔 때 한 번만 맞춘다.
 */
async function settledGrid(remote: Page, previous: Grid | null): Promise<Grid> {
  let grid: Grid | null = null;
  let last: Awaited<ReturnType<typeof remoteFit>> = null;
  try {
    await expect
      .poll(async () => {
        const fit = await remoteFit(remote);
        last = fit;
        if (!fit || !nearGrid(fit.drawn, fit.proposed)) return false;
        if (previous && fit.drawn.cols === previous.cols && fit.drawn.rows === previous.rows) return false;
        grid = fit.drawn;
        return true;
      })
      .toBe(true);
  } catch (error) {
    // 맞추지 못한 것인지(그린 격자 ≠ 제안), 자리가 그대로인 것인지(제안 = 이전) 실패 메시지에서 가린다.
    const notice = await remote.getByRole("button", { name: /크기 사용 중/ }).count().catch(() => -1);
    throw new Error(`remote grid did not settle: ${JSON.stringify({ previous, last, notice })}`, { cause: error });
  }
  return grid!;
}

let ptyQueries = 0;
/** 호스트 PTY가 지금 쓰는 크기 — 셸에게 직접 묻는다(원격 칸에 입력한다). */
async function hostPtySize(remote: Page): Promise<Grid> {
  ptyQueries += 1;
  const marker = `MCW_PTY_${ptyQueries}`;
  await remote.locator(".d-terminal .xterm-helper-textarea").focus();
  await remote.keyboard.type(
    WINDOWS
      ? `Write-Output "${marker}=$([Console]::WindowHeight)x$([Console]::WindowWidth)"`
      : `echo "${marker}=$(stty size | tr ' ' x)"`,
  );
  await remote.keyboard.press("Enter");
  const pattern = new RegExp(`${marker}=(\\d+)x(\\d+)`);
  let size: Grid | null = null;
  await expect
    .poll(async () => {
      const match = pattern.exec(await remote.locator(".d-terminal .xterm-rows").innerText());
      if (!match) return false;
      size = { rows: Number(match[1]), cols: Number(match[2]) };
      return true;
    })
    .toBe(true);
  return size!;
}

/**
 * 원격 PC 창의 크기: 창 크기 변경·최대화·복원을 다시 붙지 않고 따라가는지, 호스트 터미널의 자동 응답이
 * 크기를 빼앗지 않는지, 창 위치를 기억하는지, 호스트 창으로 돌아가면 크기를 돌려받는지. 앱 하나가 호스트이자
 * 클라이언트다(remote-window.spec.ts와 같은 구성).
 */
test.describe.serial("Remote PC window sizing", () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "multi-cli-work-remote-size-"));
    port = await freePort();
    const projectRoot = path.join(tempRoot, "sample-project");
    await Promise.all([
      fs.mkdir(projectRoot, { recursive: true }),
      fs.mkdir(path.join(tempRoot, "registry"), { recursive: true }),
      fs.mkdir(path.join(tempRoot, "codex-sessions"), { recursive: true }),
      fs.mkdir(path.join(tempRoot, "user-data"), { recursive: true }),
    ]);
    await execFileAsync("git", ["init", "-b", "main"], { cwd: projectRoot });
    await fs.writeFile(path.join(projectRoot, "readme.md"), "sample\n", "utf8");
    await execFileAsync("git", ["add", "."], { cwd: projectRoot });
    await execFileAsync(
      "git",
      ["-c", "user.email=e2e@example.com", "-c", "user.name=E2E", "commit", "-m", "init"],
      { cwd: projectRoot },
    );
    await fs.writeFile(
      path.join(tempRoot, "registry", "projects.json"),
      `${JSON.stringify(
        {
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
        },
        null,
        2,
      )}\n`,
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
        MULTI_CLI_WORK_WORKTREE_SCRIPTS_PATH: path.join(tempRoot, "registry", "worktree-scripts.json"),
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

    // 호스트 화면에 세션 하나를 띄워 둔다 — 그 xterm이 질의에 답하고, 창 포커스가 그 크기를 되찾는다.
    await expect(page.getByRole("heading", { name: "멀티 터미널 작업기" })).toBeVisible();
    await page.getByRole("button", { name: "Sample Project 폴더 선택" }).click();
    await startAgentSession(page, SHELL_LABEL);
    await expect(page.getByRole("region", { name: `${SHELL_ID} 터미널` })).toBeVisible();
    await expect.poll(async () => (await page.evaluate(() => window.multiCliWork.terminals.list())).length).toBe(1);
    sessionId = (await page.evaluate(() => window.multiCliWork.terminals.list()))[0]!.id;
    await expect
      .poll(() => page.evaluate(() => window.multiCliWork.remote.status().then((status) => status.state)))
      .toBe("listening");
    const pairing = await page.evaluate(() => window.multiCliWork.remote.issuePairingCode());
    const added = await page.evaluate((input) => window.multiCliWork.remoteHosts.add(input), {
      address: `127.0.0.1:${port}`,
      code: pairing.code,
    });
    hostName = added.name;
  });

  test.afterAll(async () => {
    await app?.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }).catch(() => undefined);
    await app?.close().catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  });

  let remote: Page;

  test("fits the remote terminal through resize, maximize and restore without re-attaching", async () => {
    // 이 창이 보낸 attach를 센다. 창을 연 직후에는 아직 세션을 열지 않았으므로 첫 attach는 행을 누른 뒤에 간다.
    const attaches = () => sent.filter((message) => message.type === "attach").map((message) => message.sessionId);
    remote = await openRemote();
    expect(attaches()).toEqual([]);
    await sessionRow(remote).click();
    await expect(sessionRow(remote)).toHaveAttribute("aria-current", "true");
    await expect(remote.locator(".d-terminal .xterm-rows")).toBeVisible();
    await expect.poll(attaches).toEqual([sessionId]);
    await expect.poll(deviceOwnsSize).toBe(true);
    /** 원격 칸이 새 자리에 맞춰 다시 그린 뒤, 호스트 PTY가 그 FitAddon 제안과 같고 크기는 여전히 이 기기 것이다. */
    const hostFollows = async (step: string, previous: Grid): Promise<Grid> => {
      const grid = await settledGrid(remote, previous);
      expect(await hostPtySize(remote), step).toEqual(grid);
      expect(await deviceOwnsSize(), step).toBe(true);
      return grid;
    };
    const opened = await settledGrid(remote, null);
    expect(await hostPtySize(remote)).toEqual(opened);

    const window = await browserWindow(remote);
    await window.evaluate((target: BrowserWindow) => target.setContentSize(1000, 650));
    const resized = await hostFollows("content 1000×650", opened);

    await window.evaluate((target: BrowserWindow) => target.maximize());
    let maximizes = true;
    try {
      await expect.poll(() => window.evaluate((target: BrowserWindow) => target.isMaximized()), { timeout: 3_000 }).toBe(true);
    } catch (error) {
      // 창 관리자가 없는 X 서버(CI의 Xvfb)만 최대화 요청을 받아 줄 곳이 없다. 다른 플랫폼에서는 실패다.
      if (process.platform !== "linux") throw error;
      maximizes = false;
    }
    if (maximizes) {
      const maximized = await hostFollows("maximize", resized);
      expect(maximized.cols).toBeGreaterThan(resized.cols);
      // 복원(최대화 해제) — 최대화 전 크기로 돌아간다.
      await window.evaluate((target: BrowserWindow) => target.unmaximize());
      const restored = await hostFollows("restore", maximized);
      expect(nearGrid(restored, resized), JSON.stringify({ restored, resized })).toBe(true);
    } else {
      test.info().annotations.push({ type: "note", description: "이 Linux 환경은 창 최대화를 지원하지 않아 최대화·복원 단계를 건너뛰었다" });
    }
    // 크기만 바뀌었다 — 연결을 다시 열지도, 다시 붙지도 않았다.
    expect(sockets).toBe(1);
    expect(attaches()).toEqual([sessionId]);
  });

  test("keeps the remote size when the host terminal only answers a query", async () => {
    await expect.poll(deviceOwnsSize).toBe(true);
    // 호스트 xterm의 자동 응답은 사람 입력과 같은 terminals:write로 main에 간다 — 그 길을 지켜본다.
    await app.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
      const write = handlers.get("terminals:write")!;
      const writes: Array<{ sessionId: unknown; data: unknown }> = [];
      (globalThis as unknown as { mcwHostWrites: typeof writes }).mcwHostWrites = writes;
      handlers.set("terminals:write", (event, sessionId, data) => {
        writes.push({ sessionId, data });
        return write(event, sessionId, data);
      });
    });
    const hostDeviceAttributeReplies = () =>
      app.evaluate(
        (_electron, id) =>
          (globalThis as unknown as { mcwHostWrites: Array<{ sessionId: unknown; data: unknown }> }).mcwHostWrites.filter(
            (write) => write.sessionId === id && /^\u001b\[\?[\d;]*c$/.test(String(write.data)),
          ).length,
        sessionId,
      );

    await remote.locator(".d-terminal .xterm-helper-textarea").focus();
    await remote.keyboard.type(DEVICE_ATTRIBUTES_QUERY);
    await remote.keyboard.press("Enter");
    if (WINDOWS) {
      // 내장 ConPTY는 DA1을 스스로 답하고 터미널에는 넘기지 않는다(그 답은 셸 입력으로 들어가 위 명령이 비운다).
      // 호스트 xterm이 질의를 받도록, PTY 출력이 호스트 화면에 오는 길(terminal:event)로 같은 바이트를 넘긴다.
      await (await browserWindow(page)).evaluate(
        (target: BrowserWindow, event) => target.webContents.send("terminal:event", event),
        { type: "data", sessionId, data: "\u001b[c", sequence: 0 },
      );
    }
    // 호스트 xterm이 스스로 답했다 — 사람 입력이 아니므로 크기를 되찾지 않아야 한다.
    await expect.poll(hostDeviceAttributeReplies).toBeGreaterThan(0);
    // 2초 동안 크기 주인이 그대로 이 기기다.
    const until = Date.now() + 2_000;
    while (Date.now() < until) {
      expect(await deviceOwnsSize()).toBe(true);
      await page.waitForTimeout(100);
    }
    await expect(remote.getByRole("button", { name: /크기 사용 중/ })).toHaveCount(0);
    // 셸이 답을 다 읽고 끝났다 — 늦게 온 답이 다음 테스트의 명령 앞에 붙지 않는다.
    await expect(
      remote.locator(".d-terminal .xterm-rows > div").filter({ hasText: DEVICE_ATTRIBUTES_DRAINED }),
    ).not.toHaveCount(0, { timeout: 15_000 });
  });

  test("reopens the remote window where it was", async () => {
    // 1024×768 화면(CI의 windows-2022)에도 들어가고 최소 크기(800×500)를 지키는 자리. OS가 실제로 준 자리를
    // 기준으로 삼는다 — 화면이 좁으면 요청한 크기가 줄 수 있다.
    const window = await browserWindow(remote);
    const wanted = await window.evaluate((target) => {
      target.setBounds({ x: 40, y: 30, width: 900, height: 600 });
      return target.getBounds();
    });
    // 기본 크기(1200×800)와 달라야 복원된 것인지 새로 연 것인지 가려진다.
    expect([wanted.width, wanted.height]).not.toEqual([1200, 800]);
    const closed = remote.waitForEvent("close");
    await window.evaluate((target) => target.close());
    await closed;

    remote = await openRemote();
    const reopened = await (await browserWindow(remote)).evaluate((target) => target.getBounds());
    for (const key of ["x", "y", "width", "height"] as const) {
      expect(Math.abs(reopened[key] - wanted[key]), `${key}: ${JSON.stringify({ reopened, wanted })}`).toBeLessThanOrEqual(2);
    }
  });

  test("hands the size back when the host window is focused", async () => {
    await sessionRow(remote).click();
    await expect(remote.locator(".d-terminal .xterm-rows")).toBeVisible();
    await expect.poll(deviceOwnsSize).toBe(true);
    const notice = remote.getByRole("button", { name: "호스트가 크기 사용 중 — 누르면 가져옴" });
    await expect(notice).toHaveCount(0);

    // 사용자가 원격 창에서 호스트 창으로 돌아간다.
    await (await browserWindow(remote)).evaluate((target) => target.focus());
    await (await app.browserWindow(page)).evaluate((target: BrowserWindow) => target.focus());
    await expect.poll(deviceOwnsSize).toBe(false);
    await expect(notice).toBeVisible();
  });

  test("takes the size back when typing into the remote terminal while yielded", async () => {
    const notice = remote.getByRole("button", { name: "호스트가 크기 사용 중 — 누르면 가져옴" });
    await expect(notice).toBeVisible();
    expect(await deviceOwnsSize()).toBe(false);

    // 양보한 동안의 키 입력: xterm의 키 처리 안에서 크기를 먼저 가져오고, 그 글자도 호스트에 간다.
    await remote.locator(".d-terminal .xterm-helper-textarea").focus();
    const from = sent.length;
    await remote.keyboard.type(echo("MCW_TYPED_WHILE_YIELDED"));
    await remote.keyboard.press("Enter");
    // 호스트가 글자를 받아 명령이 온전히 돌았다. 크기를 가져온 첫 글자도 빠지지 않았다 — 빠지면 명령이 틀려
    // 출력 줄이 없다. 출력 줄은 PTY 크기로 그리는 원격 칸에서 본다(호스트 패인은 제 크기로 그려 줄이 섞인다).
    await expect(page.getByRole("region", { name: `${SHELL_ID} 터미널` }).locator(".xterm-rows")).toContainText(
      "MCW_TYPED_WHILE_YIELDED",
    );
    try {
      await expect(
        remote.locator(".d-terminal .xterm-rows > div").filter({ hasText: /^MCW_TYPED_WHILE_YIELDED$/ }),
      ).not.toHaveCount(0);
    } catch (error) {
      // 첫 글자가 빠졌는지(명령이 틀림), 출력은 있는데 줄이 다르게 그려졌는지 실패 메시지에서 가린다.
      const remoteRows = await remote.locator(".d-terminal .xterm-rows > div").allTextContents();
      const hostRows = await page.getByRole("region", { name: `${SHELL_ID} 터미널` }).locator(".xterm-rows > div").allTextContents();
      const nonBlank = (rows: string[]) => rows.map((row) => row.replace(/\u00a0/g, " ").trimEnd()).filter(Boolean);
      throw new Error(
        `typed command output missing: ${JSON.stringify({ remote: nonBlank(remoteRows), host: nonBlank(hostRows), sent: sent.slice(from) })}`,
        { cause: error },
      );
    }
    // 크기가 입력보다 먼저 갔다.
    const typed = sent
      .slice(from)
      .filter((message) => message.type === "resize" || (message.type === "write" && !isFocusReport(message.data)));
    expect(typed[0]?.type).toBe("resize");
    expect(typed.some((message) => message.type === "write")).toBe(true);
    await expect.poll(deviceOwnsSize).toBe(true);
    await expect(notice).toHaveCount(0);
    const grid = await settledGrid(remote, null);
    expect(await hostPtySize(remote)).toEqual(grid);
  });
});
