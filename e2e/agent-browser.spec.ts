import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startAgentSession } from "./workspace-header-helpers";

const WINDOWS = process.platform === "win32";

const PAGE = `<!doctype html><html><head><title>Dev page</title></head>
<body style="margin:0;font:16px sans-serif">
<h1>Orders</h1>
<p>Three orders are waiting.</p>
<button id="load" style="margin:24px;padding:12px">Load orders</button>
<form id="f"><label>Search <input id="q" name="q" placeholder="order id"></label></form>
<a href="/second">Second page</a>
<p id="out">idle</p>
<script>
  document.getElementById("load").addEventListener("click", (event) => {
    document.getElementById("out").textContent = "loaded:" + event.isTrusted;
    console.error("orders failed to load");
    fetch("/api/orders");
  });
  document.getElementById("f").addEventListener("submit", (event) => {
    event.preventDefault();
    document.getElementById("out").textContent = "searched:" + document.getElementById("q").value;
  });
</script></body></html>`;

function serve(host: string): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((request, response) => {
    if (request.url === "/" || request.url === "/second") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(request.url === "/" ? PAGE : "<title>Second</title><h1>Second page</h1>");
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("missing");
  });
  return new Promise((resolve) => server.listen(0, host, () => resolve({ server, port: (server.address() as { port: number }).port })));
}

/**
 * A stand-in for an agent: it starts the app's real MCP server the way a CLI would (stdio, the
 * session's own environment) and calls whatever tool the test drops into `steps/`.
 */
const DRIVER = `
const cp = require("node:child_process"), fs = require("node:fs"), path = require("node:path"), readline = require("node:readline");
const [script, dir] = process.argv.slice(2);
const server = cp.spawn(process.execPath, [script], { env: process.env, stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map();
readline.createInterface({ input: server.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  const resolve = waiting.get(message.id);
  if (resolve) { waiting.delete(message.id); resolve(message); }
});
let nextId = 1;
const rpc = (method, params) => new Promise((resolve) => {
  const id = nextId++;
  waiting.set(id, resolve);
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
});
(async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
  const tools = await rpc("tools/list", {});
  fs.writeFileSync(path.join(dir, "ready.json"), JSON.stringify({ instructions: init.result.instructions, tools: tools.result.tools.map((tool) => tool.name) }));
  console.log("DRIVER_READY");
  for (let step = 1; ; step += 1) {
    const file = path.join(dir, "step-" + step + ".json");
    while (!fs.existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 50));
    const call = JSON.parse(fs.readFileSync(file, "utf8"));
    if (call.name === "exit") break;
    const answer = await rpc("tools/call", call);
    const temp = path.join(dir, "result-" + step + ".tmp");
    fs.writeFileSync(temp, JSON.stringify(answer.result ?? { protocolError: answer.error }));
    fs.renameSync(temp, path.join(dir, "result-" + step + ".json"));
  }
  server.stdin.end();
})();
`;

test("a session drives its own browser through the MCP tools, and the user can watch and approve", async ({}, testInfo) => {
  test.setTimeout(150_000);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-agent-browser-"));
  const userData = path.join(root, "user-data");
  const steps = path.join(root, "steps");
  const projectId = "11111111-1111-4111-8111-111111111111";
  const now = new Date().toISOString();
  await fs.mkdir(userData);
  await fs.mkdir(steps);
  await fs.writeFile(path.join(root, "driver.cjs"), DRIVER);
  await fs.writeFile(path.join(root, "local.html"), "<title>Local file</title><h1>From the folder</h1>");
  await fs.writeFile(path.join(root, "projects.json"), JSON.stringify({
    schemaVersion: 1, updatedAt: now, projects: {
      [projectId]: {
        id: projectId, rootPath: root, displayName: "Browser Test", sources: ["manual"],
        providerRefs: { claude: [], codex: [] }, status: null, memo: "", tracks: [],
        hidden: false, order: 0, createdAt: now, updatedAt: now,
      },
    },
  }));
  await fs.writeFile(path.join(userData, "state.json"), JSON.stringify({
    schemaVersion: 1, updatedAt: now, selectedProjectId: projectId, selectedSessionId: null, sessions: {},
  }));
  const local = await serve("127.0.0.1");
  // Loopback, but not one of the addresses that are free: it stands in for "some other site".
  const outside = await serve("127.0.0.2");
  const localUrl = `http://127.0.0.1:${local.port}/`;
  const outsideUrl = `http://127.0.0.2:${outside.port}/`;

  const app = await electron.launch({
    args: [path.resolve("out/main/index.js")],
    env: {
      ...process.env,
      ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
      MULTI_CLI_WORK_USER_DATA: userData,
      ...Object.fromEntries([
        ["REGISTRY_PATH", "projects.json"],
        ["AGENTS_PATH", "agents.json"], ["WORK_PROJECTS_PATH", "work-projects.json"],
        ["WORKTREES_PATH", "worktrees.json"],
        ["PROJECT_TAGS_PATH", "tags.json"], ["PR_REVIEWS_PATH", "reviews.json"],
        ["CLAUDE_CONFIG_DIR", "claude-config"], ["CLAUDE_PROJECTS_DIR", "claude-projects"],
        ["CODEX_SESSIONS_DIR", "codex-sessions"],
      ].map(([key, name]) => [`MULTI_CLI_WORK_${key}`, path.join(root, name)])),
    },
  });

  let step = 0;
  /** Calls one tool as the session and returns its parsed answer, or its error text. */
  const tool = async (name: string, args: Record<string, unknown> = {}, wait = true) => {
    step += 1;
    const mine = step;
    await fs.writeFile(path.join(steps, `step-${mine}.json`), JSON.stringify({ name, arguments: args }));
    const read = async () => {
      const file = path.join(steps, `result-${mine}.json`);
      await expect.poll(() => fs.access(file).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
      const result = JSON.parse(await fs.readFile(file, "utf8")) as { content: Array<{ text: string }>; isError?: boolean };
      if (result.isError) return { error: result.content[0].text } as Record<string, any>;
      return JSON.parse(result.content[0].text) as Record<string, any>;
    };
    return wait ? read() : { read };
  };

  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 820 });
    await startAgentSession(page, WINDOWS ? "PowerShell" : "Bash");
    const terminal = page.locator(".terminal-surface").first();
    await expect(terminal).toBeVisible();
    await terminal.click();
    const mcpScript = path.join(userData, "bin", "jk-mcp.js");
    const quote = (value: string) => (WINDOWS ? `'${value}'` : `"${value}"`);
    await page.keyboard.type(`${WINDOWS ? "& " : ""}${quote(process.execPath)} ${quote(path.join(root, "driver.cjs"))} ${quote(mcpScript)} ${quote(steps)}`);
    await page.keyboard.press("Enter");
    await expect(page.locator(".xterm-rows")).toContainText("DRIVER_READY", { timeout: 30_000 });

    const ready = JSON.parse(await fs.readFile(path.join(steps, "ready.json"), "utf8")) as { instructions: string; tools: string[] };
    expect(ready.tools).toEqual(expect.arrayContaining(["jk_list", "browser_open", "browser_snapshot", "browser_logs"]));
    expect(ready.instructions).toContain("browser_open");

    // No browser yet: nothing to see on the header, and the other tools say what to do first.
    const pane = page.locator(".grid-pane").first();
    await expect(pane.getByRole("button", { name: "이 세션의 브라우저 보기" })).toHaveCount(0);
    expect((await tool("browser_snapshot")).error).toContain("browser_open");

    // Light: a session that has not browsed costs no process, one that has costs exactly one.
    const pageProcesses = () => app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().filter((metric) => metric.type === "Tab").length);
    const idleProcesses = await pageProcesses();

    // A local dev server opens without asking, hidden.
    const opened = await tool("browser_open", { url: `127.0.0.1:${local.port}` });
    expect(opened).toMatchObject({ url: localUrl, title: "Dev page", status: 200, consoleErrors: 0 });
    const globe = pane.getByRole("button", { name: "이 세션의 브라우저 보기" });
    await expect(globe).toBeVisible();
    expect(await pageProcesses()).toBe(idleProcesses + 1);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length)).toBe(1);

    const snapshot = await tool("browser_snapshot");
    expect(snapshot).toMatchObject({ url: localUrl, title: "Dev page", truncated: false });
    const outline = snapshot.outline as string;
    expect(outline).toContain("# Orders");
    expect(outline).toContain("Three orders are waiting.");
    const refOf = (pattern: RegExp) => Number(pattern.exec(outline)?.[1]);
    const button = refOf(/\[(\d+)\] button "Load orders"/);
    const input = refOf(/\[(\d+)\] input\(text\) "Search" name=q placeholder="order id"/);
    const link = refOf(/\[(\d+)\] link "Second page" → \/second/);
    expect([button, input, link].every(Number.isInteger)).toBe(true);

    // A real (trusted) click, and what it broke shows up in the logs.
    expect(await tool("browser_click", { ref: button })).toMatchObject({ clicked: "button" });
    expect((await tool("browser_eval", { expression: "document.getElementById('out').textContent" })).result).toBe('"loaded:true"');
    await expect.poll(async () => JSON.stringify((await tool("browser_logs")).entries)).toContain("404 GET");
    const logs = (await tool("browser_logs", { clear: true })).entries as Array<{ kind: string; level: string; text: string }>;
    expect(logs).toContainEqual({ kind: "console", level: "error", text: "orders failed to load" });
    expect(logs.some((entry) => entry.kind === "request" && entry.text === `404 GET ${localUrl}api/orders`)).toBe(true);
    expect((await tool("browser_logs")).entries).toEqual([]);

    // Typing replaces what was there, Korean included, and Enter submits the form.
    await tool("browser_type", { ref: input, text: "old" });
    expect(await tool("browser_type", { ref: input, text: "주문 42", submit: true })).toMatchObject({ submitted: true });
    expect((await tool("browser_eval", { expression: "document.getElementById('out').textContent" })).result).toBe('"searched:주문 42"');
    expect((await tool("browser_eval", { expression: "nope.nothing" })).error).toContain("ReferenceError");

    const shot = await tool("browser_screenshot");
    expect((await fs.stat(shot.path)).size).toBeGreaterThan(2_000);
    expect(shot.path.startsWith(path.join(userData, "browser-shots"))).toBe(true);

    // Following a link on the same site, then a file in the session's folder; not one outside it.
    expect(await tool("browser_click", { ref: link })).toMatchObject({ navigatedTo: `${localUrl}second` });
    expect((await tool("browser_click", { ref: link })).error).toContain("browser_snapshot");
    expect(await tool("browser_open", { url: `file:///${path.join(root, "local.html").replaceAll("\\", "/").replace(/^\//, "")}` })).toMatchObject({ title: "Local file" });
    expect((await tool("browser_open", { url: `file:///${os.homedir().replaceAll("\\", "/").replace(/^\//, "")}/.gitconfig` })).error).toContain("세션 폴더 밖");
    expect((await tool("browser_open", { url: "chrome://settings" })).error).toContain("열 수 없는 주소");

    // Another site waits for the user: the header asks, a refusal reaches the tool as an error.
    const refused = (await tool("browser_open", { url: outsideUrl }, false)) as { read(): Promise<Record<string, any>> };
    const strip = pane.locator(".browser-approval");
    await expect(strip).toContainText("127.0.0.2");
    await expect(pane.locator("[data-testid=pane-chip]", { hasText: "사이트 승인 대기" })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("approval.png") });
    await strip.getByRole("button", { name: "거절" }).click();
    expect((await refused.read()).error).toContain("허용하지 않았습니다");
    await expect(strip).toHaveCount(0);
    await expect(pane.locator("[data-testid=pane-chip]", { hasText: "사이트 승인 대기" })).toHaveCount(0);

    // Allowed, it is saved, and the next visit does not ask.
    const allowed = (await tool("browser_open", { url: outsideUrl }, false)) as { read(): Promise<Record<string, any>> };
    await strip.getByRole("button", { name: "허용", exact: true }).click();
    expect(await allowed.read()).toMatchObject({ url: outsideUrl, title: "Dev page", status: 200 });
    expect((await page.evaluate(() => window.multiCliWork.settings.get())).browser.allowedSites).toEqual(["127.0.0.2"]);
    expect(await tool("browser_open", { url: `${outsideUrl}second` })).toMatchObject({ title: "Second" });
    await expect(strip).toHaveCount(0);

    // The agent asks the user to look; the globe opens the very page the agent is on.
    expect(await tool("browser_show", { reason: "로그인 필요" })).toMatchObject({ shown: false });
    await expect(pane.locator("[data-testid=pane-chip]", { hasText: "브라우저 확인: 로그인 필요" })).toBeVisible();
    await globe.click();
    const browserPane = page.getByRole("region", { name: "세션 브라우저" });
    await expect(browserPane).toBeVisible();
    await expect(browserPane.getByRole("textbox", { name: "주소" })).toHaveValue(`${outsideUrl}second`);
    await expect(pane.locator("[data-testid=pane-chip]", { hasText: "브라우저 확인" })).toHaveCount(0);
    const hole = await browserPane.locator(".html-preview-hole").boundingBox();
    await expect
      .poll(() => app.evaluate(({ BrowserWindow, WebContentsView }) =>
        BrowserWindow.getAllWindows()[0].contentView.children
          .filter((view): view is Electron.WebContentsView => view instanceof WebContentsView && view.webContents.getURL().includes("127.0.0.2"))
          .map((view) => view.getBounds())))
      .toEqual([{ x: Math.round(hole!.x), y: Math.round(hole!.y), width: Math.round(hole!.width), height: Math.round(hole!.height) }]);

    await page.screenshot({ path: testInfo.outputPath("browser-pane.png") });

    // The user drives it from the address bar; the agent sees where it went.
    await browserPane.getByRole("textbox", { name: "주소" }).fill(localUrl);
    await browserPane.getByRole("textbox", { name: "주소" }).press("Enter");
    await expect.poll(async () => (await tool("browser_eval", { expression: "location.href" })).result).toBe(JSON.stringify(localUrl));
    await expect(browserPane.getByRole("button", { name: "뒤로" })).toBeEnabled();
    // On screen the page is as wide as the pane, not the hidden viewport.
    expect(Number((await tool("browser_eval", { expression: "innerWidth" })).result)).toBe(Math.round(hole!.width));

    // Closing the pane hides the page without stopping it.
    await browserPane.getByRole("button", { name: "브라우저 패널 닫기" }).click();
    await expect(browserPane).toHaveCount(0);
    expect(Number((await tool("browser_eval", { expression: "innerWidth" })).result)).toBe(1280);
    expect((await tool("browser_snapshot")).outline).toContain("# Orders");

    // Closed by the agent: the button goes, and the tools say there is no page.
    expect(await tool("browser_close")).toEqual({ closed: true });
    await expect(globe).toHaveCount(0);
    await expect.poll(pageProcesses).toBe(idleProcesses);
    expect((await tool("browser_logs")).error).toContain("browser_open");

    // Turned off in settings, a session is refused.
    await page.evaluate(() => window.multiCliWork.settings.update({ browser: { enabled: false } }));
    expect((await tool("browser_open", { url: localUrl })).error).toContain("꺼져 있습니다");
    await tool("exit", {}, false);
  } catch (error) {
    // What the hidden page looked like when a step failed: is it alive, did the click land?
    const state = await app.evaluate(async ({ BaseWindow, WebContentsView }) => {
      const views = BaseWindow.getAllWindows().flatMap((window) =>
        window.contentView.children
          .filter((view): view is Electron.WebContentsView => view instanceof WebContentsView)
          .map((view) => ({ window, view })));
      return Promise.all(views.map(async ({ window, view }) => {
        const contents = view.webContents;
        const probe = (code: string) => Promise.race([
          contents.executeJavaScript(code).then((value) => String(value), (reason) => `threw ${String(reason)}`),
          new Promise<string>((resolve) => setTimeout(() => resolve("no answer in 3s"), 3_000)),
        ]);
        return {
          url: contents.getURL(), windowVisible: window.isVisible(), bounds: view.getBounds(), crashed: contents.isCrashed(),
          loading: contents.isLoading(), debuggerAttached: contents.debugger.isAttached(), focused: contents.isFocused(),
          out: await probe("document.getElementById('out') ? document.getElementById('out').textContent : 'no #out'"),
          visibility: await probe("document.visibilityState + ' ' + innerWidth + 'x' + innerHeight + ' focus=' + document.hasFocus()"),
        };
      }));
    }).catch((reason) => `could not inspect: ${String(reason)}`);
    console.log("AGENT_BROWSER_STATE " + JSON.stringify(state));
    throw error;
  } finally {
    // The shell session is still alive: teardown must not wait on the quit confirmation.
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }).catch(() => undefined);
    await app.close().catch(() => undefined);
    local.server.close();
    outside.server.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
