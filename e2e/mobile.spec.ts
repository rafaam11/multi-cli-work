import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startAgentSession } from "./workspace-header-helpers";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-07-11T12:00:00.000Z";
const WINDOWS = process.platform === "win32";
const SHELL_ID = WINDOWS ? "powershell" : "bash";
const SHELL_LABEL = WINDOWS ? "PowerShell" : "Bash";
/** 접은 폴드(Samsung 인터넷 실측) — 목록과 세션 화면을 오간다. */
const FOLDED = { width: 475, height: 489 };
/** 편 폴드 — 600px 이상이라 목록이 왼쪽 레일로 늘 옆에 선다. */
const UNFOLDED = { width: 932, height: 492 };
/** 폰 앱의 크롬은 아래 막대 하나다. */
const BAR_HEIGHT = 28;

let tempRoot: string;
let app: ElectronApplication;
let page: Page;
let port: number;
let mouseScript: string;
/** 가짜 비서 우편함. 실제 우편함은 건드리지 않는다. */
let mailbox: string;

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

interface SentFrame {
  type?: string;
  sessionId?: string;
  data?: string;
  cols?: number;
  rows?: number;
}

/**
 * 폰 창을 접은 폴드 크기로 연다. Electron 창은 마우스가 있는 창(pointer: fine)이라 URL의 ?ui=phone이
 * 폰 앱을 고른다. 페이지가 연결을 열기 전부터 폰이 호스트에 보낸 프레임을 `sent`에 보낸 순서대로 적는다.
 */
async function openPhone(url: string, sent: SentFrame[] = []): Promise<Page> {
  const opened = app.waitForEvent("window", {
    predicate: (candidate) => {
      candidate.on("websocket", (socket) => {
        socket.on("framesent", (frame) => {
          const text = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
          try {
            sent.push(JSON.parse(text) as SentFrame);
          } catch {
            /* JSON이 아닌 프레임은 적지 않는다. */
          }
        });
      });
      return true;
    },
  });
  await app.evaluate(({ BrowserWindow }, target) => {
    const phoneWindow = new BrowserWindow({ width: target.width, height: target.height, show: true });
    void phoneWindow.loadURL(target.url);
  }, { url, ...FOLDED });
  const phone = await opened;
  await phone.setViewportSize(FOLDED);
  return phone;
}

/** 크롬은 아래 막대(28px) 하나뿐이고 위 막대는 없다 — 세로는 터미널 몫이다. */
async function expectPhoneChrome(phone: Page): Promise<void> {
  await expect(phone.locator(".p-bar")).toHaveCount(1);
  const bar = await phone.locator(".p-bar").boundingBox();
  expect(bar?.height).toBe(BAR_HEIGHT);
  await expect(phone.locator(".m-topbar")).toHaveCount(0);
}

/** 터미널이 자리 폭에 맞는다 — PC 열 수 그대로 옆으로 넘치지 않는다. */
function terminalFits(phone: Page): Promise<boolean> {
  return phone.evaluate(() => {
    const host = document.querySelector<HTMLElement>(".p-terminal .t-host")!;
    return host.scrollWidth <= host.clientWidth + 1;
  });
}

/**
 * 폰 역할은 같은 Electron 안에 띄운 두 번째 창이 맡는다 — 별도 브라우저를 설치하지 않아도 되고,
 * 그 창은 preload 없이 원격 서버가 서빙한 /mobile/ 페이지만 본다. 서버는 Tailscale 대신
 * MULTI_CLI_WORK_REMOTE_BIND=127.0.0.1에 뜬다.
 */
test.describe.serial("Mobile companion", () => {
  test.beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "multi-cli-work-mobile-e2e-"));
    port = await freePort();
    // claude처럼 전체 화면(alternate screen)과 SGR 마우스 추적을 켜고 q가 올 때까지 기다리는 앱.
    mouseScript = path.join(tempRoot, "mouse-echo.js");
    await fs.writeFile(
      mouseScript,
      String.raw`process.stdout.write("\x1b[?1049h\x1b[?1000h\x1b[?1006hMCW_ALT_READY\r\n");
process.stdin.setRawMode(true);
process.stdin.on("data", (data) => {
  const text = data.toString("latin1");
  if (text.includes("q")) { process.stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?1049l"); process.exit(0); }
});
`,
      "utf8",
    );
    const projectRoot = path.join(tempRoot, "sample-project");
    mailbox = path.join(tempRoot, "mailbox");
    await Promise.all([
      fs.mkdir(projectRoot, { recursive: true }),
      fs.mkdir(path.join(tempRoot, "registry"), { recursive: true }),
      fs.mkdir(path.join(tempRoot, "codex-sessions"), { recursive: true }),
      fs.mkdir(path.join(tempRoot, "user-data"), { recursive: true }),
      fs.mkdir(mailbox, { recursive: true }),
    ]);
    // 이 파일이 있는 폴더에만 우편을 넣는다.
    await fs.writeFile(path.join(mailbox, "_릴레이 규칙.md"), "# 릴레이 규칙", "utf8");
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
        MULTI_CLI_WORK_CLAUDE_CONFIG_DIR: path.join(tempRoot, "claude-config"),
        MULTI_CLI_WORK_PR_REVIEWS_PATH: path.join(tempRoot, "registry", "pr-reviews.json"),
        MULTI_CLI_WORK_WORKSPACE_PATH: path.join(tempRoot, "registry", "workspace.json"),
        MULTI_CLI_WORK_PROJECT_TAGS_PATH: path.join(tempRoot, "registry", "project-tags.json"),
        MULTI_CLI_WORK_ASSISTANT_MAILBOX: mailbox,
        MULTI_CLI_WORK_REMOTE_BIND: "127.0.0.1",
      },
    });
    page = await app.firstWindow();
    page.on("pageerror", error => console.error("Mobile E2E renderer error:", error.message));
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus && page && !page.isClosed()) {
      await page.screenshot({ path: testInfo.outputPath("desktop-failure.png") });
      console.error("Desktop at failure:", page.url(), await page.locator("body").innerText());
    }
  });

  test.afterAll(async () => {
    await app?.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }).catch(() => undefined);
    await app?.close().catch(() => undefined);
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  test("pairs a phone, lists the session, and types into it", async () => {
    await expect(page.getByRole("heading", { name: "멀티 터미널 작업기" })).toBeVisible();
    await page.getByRole("button", { name: "Sample Project 폴더 선택" }).click();
    await startAgentSession(page, SHELL_LABEL);
    await expect(page.getByRole("region", { name: `${SHELL_ID} 터미널` })).toBeVisible();

    await expect
      .poll(() => page.evaluate(() => window.multiCliWork.remote.status().then((status) => status.state)))
      .toBe("listening");
    const pairing = await page.evaluate(() => window.multiCliWork.remote.issuePairingCode());
    expect(pairing.url).toBe(`http://127.0.0.1:${port}/mobile/`);

    const sent: SentFrame[] = [];
    const attaches = () => sent.filter((frame) => frame.type === "attach").length;
    const resizes = () => sent.filter((frame) => frame.type === "resize");
    const phone = await openPhone(`${pairing.url}?ui=phone`, sent);
    phone.on("pageerror", error => console.error("Mobile E2E phone error:", error.message));

    await phone.getByLabel("페어링 코드").fill(pairing.code.toLowerCase());
    await phone.getByRole("button", { name: "연결" }).click();
    // 접은 화면의 첫 화면은 세션 목록이다. 폴더 머리줄도 같은 목록의 버튼이라 세션 행은 .sl-row로 고른다.
    const list = phone.getByRole("list", { name: "세션 목록" });
    const sessionButton = list.locator(".sl-row").first();
    await expect(sessionButton).toBeVisible();
    await expect(list.locator(".sl-head", { hasText: "Sample Project" }).first()).toBeVisible();
    await expect(phone.locator(".m-topbar")).toHaveCount(0);

    // 같은 코드는 두 번 못 쓴다.
    const reuse = await phone.evaluate(
      async (code) => (await fetch("/pair", { method: "POST", body: JSON.stringify({ code, deviceName: "x" }) })).status,
      pairing.code,
    );
    expect(reuse).toBe(401);

    await sessionButton.click();
    const terminalRows = phone.locator(".p-terminal .xterm-rows");
    await expect(terminalRows).toBeVisible();
    await expectPhoneChrome(phone);

    // 입력은 막대의 ⌨로 연 패널에서 한다. ⌨의 이름은 title이라 입력창(aria-label "입력")과 겹치지 않는다.
    const keyboardButton = phone.getByRole("button", { name: "입력", exact: true });
    const input = phone.getByLabel("입력");
    const send = async (text: string) => {
      await input.fill(text);
      await phone.getByRole("button", { name: "전송" }).click();
    };
    await keyboardButton.click();
    await expect(input).toBeFocused();
    await send(WINDOWS ? "Write-Output MCW_FROM_PHONE" : "echo MCW_FROM_PHONE");
    await expect(terminalRows).toContainText("MCW_FROM_PHONE");
    await expect(page.locator(".xterm-rows")).toContainText("MCW_FROM_PHONE");

    // 폰은 열자마자 터미널을 이 화면 폭에 맞춘다 — PC 열 수 그대로 옆으로 넘치지 않는다.
    await expect.poll(() => terminalFits(phone)).toBe(true);

    // 맞춘 뒤에도 손가락 드래그로 스크롤백을 거슬러 올라갈 수 있다. 입력 패널을 닫아 터미널이 화면을 다 쓴다.
    await send(
      WINDOWS ? "1..120 | ForEach-Object { 'MCW_TOUCH_' + $_ }" : "i=1; while [ $i -le 120 ]; do echo MCW_TOUCH_$i; i=$((i+1)); done",
    );
    await expect(terminalRows).toContainText("MCW_TOUCH_120");
    await keyboardButton.click();
    await expect(input).toHaveCount(0);
    await expect.poll(() => terminalFits(phone)).toBe(true);
    const firstTouchRow = phone.locator(".p-terminal .xterm-rows > div").filter({ hasText: /^MCW_TOUCH_1$/ });
    await expect(firstTouchRow).toBeHidden();
    const box = await phone.locator(".p-terminal").boundingBox();
    if (!box) throw new Error("phone terminal is not on screen");
    const cdp = await phone.context().newCDPSession(phone);
    const x = box.x + box.width / 2;
    for (let drag = 0; drag < 6; drag += 1) {
      const top = box.y + 20;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: top }] });
      for (let step = 1; step <= 10; step += 1) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: top + step * ((box.height - 40) / 10) }] });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await expect(firstTouchRow).toBeVisible();

    // 전체 화면 앱(claude)에는 스크롤백이 없다 — 드래그가 휠 입력으로 바뀌어 앱에 닿아야 한다.
    // Linux에서만 확인한다: Windows ConPTY는 버전에 따라 전체 화면 전환(ESC[?1049h)을 xterm에 넘기지
    // 않거나(Server 2022 러너), raw 모드 node가 켠 마우스 모드를 넘기지 않는다. claude는 VT 입력을 켜서
    // Windows 11에서도 둘 다 넘어오지만, 이 테스트 앱으로는 러너마다 재현이 달라 판정이 흔들린다.
    if (!WINDOWS) {
      const dragDown = async () => {
        const area = await phone.locator(".p-terminal").boundingBox();
        if (!area) throw new Error("phone terminal is not on screen");
        const startY = area.y + 20;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: startY }] });
        for (let step = 1; step <= 10; step += 1) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: startY + step * ((area.height - 40) / 10) }] });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      await keyboardButton.click();
      await send(`node "${mouseScript}"`);
      await expect(terminalRows).toContainText("MCW_ALT_READY", { timeout: 30_000 });
      // 폰이 PC로 보낸 프레임을 본다 — "앱이 받았는가"가 아니라 "폰이 SGR 휠(ESC[<64;…)을 보냈는가"로 확인한다.
      const wheelInput = /\u001b\[<64;/;
      const from = sent.length;
      await dragDown();
      await expect
        .poll(() => sent.slice(from).some((frame) => frame.type === "write" && wheelInput.test(frame.data ?? "")))
        .toBe(true);
      await send("q");
      await keyboardButton.click();
      await expect(input).toHaveCount(0);
    }

    // 폴드를 펴면 목록이 왼쪽 레일로 서고, 터미널은 다시 붙지 않고 제자리에서 새 폭을 잰다. 접어도 같다.
    const layout = phone.locator(".p-app");
    const terminal = await phone.locator(".p-terminal .xterm").elementHandle();
    const sameTerminal = () => terminal!.evaluate((node) => node === document.querySelector(".p-terminal .xterm"));
    const attachesBeforeRail = attaches();
    expect(attachesBeforeRail).toBe(1);
    const narrowCols = resizes().at(-1)?.cols ?? 0;
    expect(narrowCols).toBeGreaterThan(0);
    const resizesBeforeRail = resizes().length;
    await phone.setViewportSize(UNFOLDED);
    await expect(layout).toHaveAttribute("data-layout", "rail");
    await expect(list).toBeVisible();
    await expect(list.locator(".sl-row[aria-current='true']")).toBeVisible();
    await expect.poll(() => resizes().slice(resizesBeforeRail).at(-1)?.cols ?? 0).toBeGreaterThan(narrowCols);
    await expect.poll(() => terminalFits(phone)).toBe(true);
    await expectPhoneChrome(phone);
    expect(attaches()).toBe(attachesBeforeRail);
    expect(await sameTerminal()).toBe(true);
    const resizesBeforeFold = resizes().length;
    await phone.setViewportSize(FOLDED);
    await expect(layout).toHaveAttribute("data-layout", "narrow");
    await expect(list).toBeHidden();
    await expect.poll(() => resizes().slice(resizesBeforeFold).at(-1)?.cols ?? 0).toBe(narrowCols);
    expect(attaches()).toBe(attachesBeforeRail);
    expect(await sameTerminal()).toBe(true);

    // ☰ 서랍으로 다른 세션에 바로 옮겨 가고, 뒤로가기는 PC 목록이 아니라 세션 목록으로 간다.
    await startAgentSession(page, SHELL_LABEL);
    await phone.getByRole("button", { name: "목록 열기" }).click();
    const drawer = phone.getByRole("dialog", { name: "세션 서랍" });
    const otherSession = drawer.locator(".sl-row:not([aria-current])");
    await expect(otherSession).toHaveCount(1);
    const firstHash = await phone.evaluate(() => window.location.hash);
    await otherSession.click();
    await expect(drawer).toBeHidden();
    await expect.poll(() => phone.evaluate(() => window.location.hash)).not.toBe(firstHash);
    await expect(terminalRows).not.toContainText("MCW_FROM_PHONE");
    await keyboardButton.click();
    await send(WINDOWS ? "Write-Output MCW_IN_TAB_B" : "echo MCW_IN_TAB_B");
    await expect(terminalRows).toContainText("MCW_IN_TAB_B");
    // 뒤로가기는 입력 패널부터 닫고, 그다음 세션 목록으로 간다.
    await phone.goBack();
    await expect(input).toHaveCount(0);
    await expect(terminalRows).toBeVisible();
    await phone.goBack();
    await expect(list.locator(".sl-head", { hasText: "Sample Project" }).first()).toBeVisible();
    await expect(list.locator(".sl-row")).toHaveCount(2);

    // 철회하면 폰은 페어링 화면으로 돌아간다.
    const devices = await page.evaluate(() => window.multiCliWork.remote.listDevices());
    expect(devices).toHaveLength(1);
    await page.evaluate((deviceId) => window.multiCliWork.remote.revokeDevice(deviceId), devices[0]!.deviceId);
    await expect(phone.getByText("이 기기의 연결이 해제되었습니다. 다시 페어링하세요.")).toBeVisible();
  });

  test("embeds one session's terminal for the native app, with no list", async () => {
    const sessionId = await page.evaluate(async () => (await window.multiCliWork.terminals.list())[0]!.id);
    const pairing = await page.evaluate(() => window.multiCliWork.remote.issuePairingCode());
    const sent: SentFrame[] = [];
    // A plain browser window has no native shell, so it pairs with a code like the phone page does.
    const phone = await openPhone(`${pairing.url}?ui=embed#session=${encodeURIComponent(sessionId)}`, sent);
    phone.on("pageerror", error => console.error("Mobile E2E embed error:", error.message));
    await phone.getByLabel("페어링 코드").fill(pairing.code);
    await phone.getByRole("button", { name: "연결" }).click();
    await expect(phone.locator(".p-terminal .xterm-rows")).toBeVisible();
    await expect.poll(() => sent.filter((frame) => frame.type === "attach").map((frame) => frame.sessionId)).toEqual([sessionId]);
    await expect(phone.getByRole("list", { name: "세션 목록" })).toHaveCount(0);
    await expect(phone.getByRole("button", { name: "목록 열기" })).toHaveCount(0);
    await expectPhoneChrome(phone);
    // The next test pairs a fresh phone page; leave no pairing behind for this origin.
    await phone.evaluate(() => window.localStorage.removeItem("mcw.remote.pairing"));
    await phone.close();
  });

  test("sends mail from the phone and shows the answer", async () => {
    const pairing = await page.evaluate(() => window.multiCliWork.remote.issuePairingCode());
    const phone = await openPhone(`${pairing.url}?ui=phone`);
    const errors: string[] = [];
    phone.on("pageerror", (error) => errors.push(error.message));
    await phone.getByLabel("페어링 코드").fill(pairing.code);
    await phone.getByRole("button", { name: "연결" }).click();
    const sessions = phone.getByRole("list", { name: "세션 목록" });
    await expect(sessions).toBeVisible();

    await phone.getByRole("button", { name: "비서", exact: true }).click();
    const assistants = phone.getByRole("dialog", { name: "비서" });
    await expect(assistants).toContainText("아직 보낸 일이 없습니다.");
    await assistants.getByRole("button", { name: "우편 쓰기" }).click();
    await assistants.getByRole("checkbox", { name: /Claude Duet/ }).check();
    await assistants.getByRole("checkbox", { name: /GPT DOTS/ }).check();
    const title = assistants.getByRole("textbox", { name: "제목" });
    const message = assistants.getByRole("textbox", { name: "할 말" });
    await title.fill("폰에서 부탁");
    await message.fill("첫 줄\n둘째 줄");

    // 쓰다가 폴드를 펴고 접어도 쓰던 글이 그대로다.
    for (const size of [UNFOLDED, FOLDED]) {
      await phone.setViewportSize(size);
      await expect(title).toHaveValue("폰에서 부탁");
      await expect(message).toHaveValue("첫 줄\n둘째 줄");
    }

    const added = async () => (await fs.readdir(mailbox)).filter((name) => name !== "_릴레이 규칙.md").sort();
    expect(await added()).toEqual([]);
    await assistants.getByRole("button", { name: "우편 넣기" }).click();

    // 비서 보기로 돌아오면 방금 보낸 일이 펼쳐져 있고 화면 안에 있다.
    const sent = assistants.getByRole("region", { name: "보낸 일" });
    await expect(sent.getByRole("button", { name: /폰에서 부탁/ })).toHaveAttribute("aria-expanded", "true");
    const duet = sent.getByRole("group", { name: "Claude Duet" });
    const dots = sent.getByRole("group", { name: "GPT DOTS" });
    await expect(duet).toContainText("대기");
    await expect(dots).toContainText("대기");
    await expect(sent.getByRole("button", { name: /폰에서 부탁/ })).toBeInViewport({ ratio: 1 });
    const mine = await added();
    expect(mine).toEqual([
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}-jinmin-to-dots-폰에서-부탁\.md$/),
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}-jinmin-to-duet-폰에서-부탁\.md$/),
    ]);
    const [toDots, toDuet] = await Promise.all(mine.map((name) => fs.readFile(path.join(mailbox, name), "utf8")));
    expect(toDots).toMatch(/^from: jinmin$/m);
    expect(toDots).toMatch(/^to: dots$/m);
    expect(toDuet).toMatch(/^from: jinmin$/m);
    expect(toDuet).toMatch(/^to: duet$/m);
    for (const text of [toDots, toDuet]) expect(text).toContain("첫 줄\n둘째 줄");

    // 답이 오면 그 비서의 칸만 바뀌고, 눌러서 본문을 읽는다. 60초 주기를 기다리지 않고 PC가 지금 읽게 한다.
    const task = /^task_id: (.+)$/m.exec(toDuet)![1];
    const day = mine[1].slice(0, 10);
    await fs.writeFile(
      path.join(mailbox, `${day}-duet-to-jinmin-시험-답.md`),
      `---\ntask_id: 1\nstatus: pending\npriority: normal\ncreated: ${day}\nparent_task: ${task}\n---\n# 듀엣의 답\n\n## 결과\n폰으로 읽을 답입니다\n`,
      "utf8",
    );
    await page.evaluate(() => window.multiCliWork.assistants.refresh().then(() => undefined));
    await expect(duet).toContainText("답 옴");
    await expect(duet).toContainText("폰으로 읽을 답입니다");
    await expect(dots).toContainText("대기");
    await duet.getByRole("button", { name: /듀엣의 답/ }).click();
    await expect(assistants.getByRole("heading", { name: "듀엣의 답" })).toBeVisible();
    await expect(assistants).toContainText("폰으로 읽을 답입니다");

    // 편 화면에서 옆으로 넘치지 않는다. 뒤로는 한 번에 한 단계씩, 우편에서 비서 보기를 거쳐 세션 목록으로 간다.
    await phone.setViewportSize(UNFOLDED);
    const overflow = () =>
      phone.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll(".ma-screen, .ma-body")].filter(
          (element) => element.scrollWidth > element.clientWidth,
        ).length,
      );
    expect(await overflow()).toBe(0);
    await phone.goBack();
    await expect(sent).toBeVisible();
    expect(await overflow()).toBe(0);

    // 같은 일이 단톡방에도 있다. 방에서 이어 말하면 한 통이 늘고 방 번호를 단다.
    await assistants.getByRole("region", { name: "단톡방" }).getByRole("button", { name: /폰에서 부탁/ }).click();
    const talk = assistants.getByRole("log", { name: "폰에서 부탁 대화" });
    await expect(talk.getByRole("article", { name: "Claude Duet의 답" })).toContainText("폰으로 읽을 답입니다");
    await assistants.getByRole("checkbox", { name: /GPT DOTS/ }).uncheck();
    await message.fill("폰에서 이어 말하기");
    await assistants.getByRole("button", { name: "우편 넣기" }).click();
    await expect(talk.getByRole("article", { name: "나" })).toHaveCount(2);
    expect(await overflow()).toBe(0);
    const followUps = (await added()).filter((name) => name.includes("-jinmin-to-") && !mine.includes(name));
    expect(followUps).toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2}-jinmin-to-duet-폰에서-부탁.*\.md$/)]);
    const followUp = await fs.readFile(path.join(mailbox, followUps[0]), "utf8");
    expect(followUp).toContain(`\nparent_task: ${task}\n`);
    expect(followUp).toContain("폰에서 이어 말하기");
    await phone.goBack();
    await expect(sent.getByRole("button", { name: /이어 말함/ })).toBeVisible();

    await phone.goBack();
    await expect(assistants).toHaveCount(0);
    await expect(sessions).toBeVisible();
    expect(await added()).toHaveLength(4);
    expect(errors).toEqual([]);
    await phone.close();
  });

  for (const mode of ["normal", "alternate"] as const) {
    test(`reads earlier CLI-owned text in ${mode} buffer and preserves the terminal through the drawer`, async ({}, testInfo) => {
      const phone = await openPhone("about:blank");
      await phone.addInitScript(() => {
        (window as unknown as { McwShell: unknown }).McwShell = {
          bridgeVersion: () => 2,
          pairingJson: () => JSON.stringify({ token: "fixture", deviceId: "phone", hostName: "연구실 PC" }),
          unpaired: () => {}, backToHosts: () => {}, isForeground: () => true, viewingSession: () => {},
        };
      });
      let attaches = 0;
      let resizes = 0;
      let sequence = 1;
      const active = { id: "fixture", projectId: "p1", projectName: "multi-cli-work", kind: mode === "normal" ? "codex" : "claude",
        label: "모바일 화면 개선", status: "awaiting-input", updatedAt: NOW, cwd: "C:\\dev\\multi-cli-work\\feature", projectRootPath: "C:\\dev\\multi-cli-work", attention: { generation: 1, seenThrough: 0 } };
      await phone.routeWebSocket(`ws://127.0.0.1:${port}/ws`, socket => {
        const send = (message: unknown) => socket.send(JSON.stringify(message));
        socket.onMessage(raw => {
          const message = JSON.parse(String(raw));
          if (message.type === "hello") {
            send({ type: "welcome", hostId: "fixture-host", hostName: "연구실 PC", deviceId: "phone", protocolVersion: 1, shellLatest: null, capabilities: ["session-seen-v1"] });
            send({ type: "sessions", sessions: [active,
              { ...active, id: "other-path", cwd: "C:\\dev\\multi-cli-work\\main", label: "회귀 테스트", status: "working" },
              { ...active, id: "other-project", projectId: "p2", projectRootPath: "D:\\archive\\multi-cli-work", cwd: "D:\\archive\\multi-cli-work", label: "승인 대기", status: "awaiting-approval" },
            ] });
          } else if (message.type === "attach") {
            attaches++;
            send({ type: "attached", sessionId: message.sessionId, sequence, cols: 44, rows: 20, sizeOwner: "desktop", scrollback: 10000,
              replay: `${mode === "alternate" ? "\x1b[?1049h" : ""}\x1b[?1000h\x1b[?1006h\x1b[HRECENT_ANSWER\r\nDrag down to read earlier text` });
          } else if (message.type === "resize") resizes++;
          else if (message.type === "write" && /\u001b\[<64;/.test(message.data)) {
            send({ type: "data", sessionId: "fixture", sequence: ++sequence, data: "\x1b[2J\x1b[HEARLIER_ANSWER_001\r\nThis older conversation is now readable." });
          }
        });
      });
      await phone.goto(`http://127.0.0.1:${port}/mobile/?ui=phone#session=fixture`);
      await expect(phone.locator(".p-terminal .xterm-rows")).toContainText("RECENT_ANSWER");
      await expectPhoneChrome(phone);
      const terminal = await phone.locator(".xterm").elementHandle();
      const before = { attaches, resizes };
      await phone.getByRole("button", { name: "목록 열기" }).click();
      const drawer = phone.getByRole("dialog", { name: "세션 서랍" });
      await expect(drawer).toBeVisible();
      await expect(drawer.locator(".sl-group")).toHaveCount(2);
      // 경로가 둘인 프로젝트만 경로 줄을 둔다 — 짧게 보이고 전체 경로는 title에.
      const pathLine = drawer.locator(".sl-head-path").first();
      await expect(pathLine).toHaveText("…/multi-cli-work/feature");
      await expect(pathLine).toHaveAttribute("title", active.cwd);
      await phone.screenshot({ path: testInfo.outputPath(`mobile-${mode}-drawer.png`) });
      await phone.goBack();
      await expect(drawer).toBeHidden();
      expect(await terminal?.evaluate(node => node === document.querySelector(".xterm"))).toBe(true);
      expect({ attaches, resizes }).toEqual(before);
      // 전체 경로는 ⋯ 세션 메뉴 머리에 있다. 뒤로가기는 메뉴만 닫는다.
      await phone.getByRole("button", { name: "세션 메뉴" }).click();
      await expect(phone.getByRole("dialog", { name: "세션 메뉴" })).toContainText(active.cwd);
      await phone.goBack();
      await expect(phone.getByRole("dialog", { name: "세션 메뉴" })).toBeHidden();
      expect(await terminal?.evaluate(node => node === document.querySelector(".xterm"))).toBe(true);
      const box = await phone.locator(".p-terminal").boundingBox();
      if (!box) throw new Error("terminal missing");
      const cdp = await phone.context().newCDPSession(phone);
      const x = box.x + Math.min(box.width / 2, 150);
      const startY = box.y + 20;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: startY }] });
      for (let step = 1; step <= 10; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: startY + step * ((box.height - 40) / 10) }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(phone.locator(".xterm-rows")).toContainText("EARLIER_ANSWER_001");
      await phone.screenshot({ path: testInfo.outputPath(`mobile-${mode}-history.png`) });
      await cdp.detach();
      await phone.close();
    });
  }

  test("embedded flow tab (?ui=flow) renders without close chrome and opens session via McwShell.openSession", async () => {
    const phone = await openPhone("about:blank");
    await phone.addInitScript(() => {
      const opened: string[] = [];
      (window as unknown as { __openedSessions: string[] }).__openedSessions = opened;
      (window as unknown as { McwShell: unknown }).McwShell = {
        bridgeVersion: () => 4,
        pairingJson: () => JSON.stringify({ token: "fixture", deviceId: "phone", hostName: "연구실 PC" }),
        unpaired: () => {},
        backToHosts: () => {},
        isForeground: () => true,
        openSession: (id: string) => {
          opened.push(id);
        },
      };
    });
    await phone.routeWebSocket(`ws://127.0.0.1:${port}/ws`, (socket) => {
      const send = (message: unknown) => socket.send(JSON.stringify(message));
      socket.onMessage((raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === "hello") {
          send({
            type: "welcome",
            hostId: "fixture-host",
            hostName: "연구실 PC",
            deviceId: "phone",
            protocolVersion: 1,
            shellLatest: null,
            capabilities: ["flow-v1"],
          });
          send({ type: "sessions", sessions: [] });
        } else if (message.type === "flow-subscribe") {
          send({
            type: "flow",
            flow: {
              generatedAt: NOW,
              appVersion: "1.84.0",
              sessions: [
                { id: "flow-s1", projectId: "p1", kind: "claude", status: "awaiting-approval", createdAt: NOW, name: null, title: null, tool: null },
              ],
              projects: [{ id: "p1", rootPath: "C:/dev/multi-cli-work", displayName: "multi-cli-work" }],
              workProjects: [],
              projectMembership: {},
              agents: [{ id: "claude", label: "Claude Code" }],
              excludedWorkProjects: [],
              pcs: [],
              hostLinks: {},
              linear: null,
              drive: { state: "ok", lastPublishedAt: NOW, lastError: null },
              records: {},
              latestJk: {},
            },
          });
        }
      });
    });
    await phone.goto(`http://127.0.0.1:${port}/mobile/?ui=flow`);
    await expect(phone.getByRole("region", { name: "실시간 흐름" })).toBeVisible();
    await expect(phone.getByRole("button", { name: "흐름 닫기" })).toHaveCount(0);
    await phone.getByRole("button", { name: /^Claude Code,/ }).click();
    await phone.getByRole("button", { name: "세션 열기" }).click();
    await expect.poll(() => phone.evaluate(() => (window as unknown as { __openedSessions: string[] }).__openedSessions)).toEqual(["flow-s1"]);
    await phone.close();
  });
});
