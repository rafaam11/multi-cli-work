import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { locateBrowser } from "../src/main/browser/chrome-locator";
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
    if (request.url === "/export.csv") {
      response.writeHead(200, { "content-type": "text/csv", "content-disposition": 'attachment; filename="orders.csv"' });
      response.end("id,total\n42,9\n");
      return;
    }
    if (request.url === "/tools") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<title>Tools</title><nav><a href="/">Site menu</a></nav><main><h1>Tools</h1><a href="/export.csv">Export orders</a>
        <label>Attach <input type="file" onchange="document.getElementById('picked').textContent = 'picked:' + this.files[0].name"></label><p id="picked">none</p></main>`);
      return;
    }
    if (request.url === "/" || request.url === "/second") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(request.url === "/" ? PAGE : "<title>Second</title><h1>Second page</h1>");
      return;
    }
    if (request.url?.startsWith("/to-outside")) {
      response.writeHead(302, { location: `http://127.0.0.2:${new URL(request.url, "http://x").searchParams.get("port")}/` });
      response.end();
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

test("a session drives its own Chrome window through the MCP tools, and the user can bring it out and approve", async ({}, testInfo) => {
  // The session's browser is a real Chrome. A machine without one has no browser tools to test.
  test.skip(locateBrowser({ override: "", env: process.env, platform: process.platform, exists: existsSync }) === null, "Chrome is not installed");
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
    // Written whole, then renamed: the driver polls for the file and must never read half of it.
    await fs.writeFile(path.join(steps, `step-${mine}.tmp`), JSON.stringify({ name, arguments: args }));
    await fs.rename(path.join(steps, `step-${mine}.tmp`), path.join(steps, `step-${mine}.json`));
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
    const globe = pane.getByRole("button", { name: "이 세션의 브라우저 창 보기" });
    await expect(globe).toHaveCount(0);
    expect((await tool("browser_snapshot")).error).toContain("browser_open");
    const browserState = () => page.evaluate(() => window.multiCliWork.agentBrowser.state());
    expect(await browserState()).toMatchObject({ pages: [], loginOpen: false, browser: "chrome" });

    // A local dev server opens without asking, in a Chrome window nobody sees.
    const opened = await tool("browser_open", { url: `127.0.0.1:${local.port}` });
    expect(opened).toMatchObject({ url: localUrl, title: "Dev page", status: 200, consoleErrors: 0 });
    await expect(globe).toBeVisible();
    expect((await browserState()).pages).toMatchObject([{ url: localUrl, visible: false, needsGoogleSignIn: false }]);
    // The page is not drawn inside the app: the app opened no window of its own for it. (Not "exactly
    // one visible": on a desk in use the app's window can be hidden for a moment by something else.)
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    // It runs in the profile of its own, under the app's data folder.
    expect(await fs.access(path.join(userData, "agent-chrome-profile", "chrome")).then(() => true, () => false)).toBe(true);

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

    // A redirect from a free address to a host that was never allowed is stopped before it leaves.
    await page.evaluate(() => window.multiCliWork.settings.update({ browser: { allowedSites: [] } }));
    const redirected = (await tool("browser_open", { url: `${localUrl}to-outside?port=${outside.port}` }, false)) as { read(): Promise<Record<string, any>> };
    await expect(strip).toContainText("127.0.0.2");
    await strip.getByRole("button", { name: "이번만" }).click();
    expect(await redirected.read()).toMatchObject({ url: outsideUrl, title: "Dev page" });

    // Only the main region, a download kept in the app's folder by path, and a file sent from the session's folder.
    expect(await tool("browser_open", { url: `${localUrl}tools` })).toMatchObject({ title: "Tools" });
    const toolsOutline = (await tool("browser_snapshot", { main: true })).outline as string;
    expect(toolsOutline).toContain("# Tools");
    expect(toolsOutline).not.toContain("Site menu");
    await tool("browser_click", { ref: Number(/\[(\d+)\] link "Export orders"/.exec(toolsOutline)?.[1]) });
    await expect.poll(async () => ((await tool("browser_downloads")).files as Array<{ state: string }>).map((file) => file.state)).toEqual(["done"]);
    const downloaded = (await tool("browser_downloads")).files[0] as { name: string; path: string; size: number };
    expect(downloaded).toMatchObject({ name: "orders.csv", size: 14 });
    expect(downloaded.path.startsWith(path.join(userData, "browser-downloads"))).toBe(true);
    expect(await fs.readFile(downloaded.path, "utf8")).toBe("id,total\n42,9\n");
    expect(await tool("browser_upload", { ref: Number(/\[(\d+)\] input\(file\)/.exec(toolsOutline)?.[1]), path: "local.html" })).toMatchObject({ uploaded: "local.html" });
    expect((await tool("browser_eval", { expression: "document.getElementById('picked').textContent" })).result).toBe('"picked:local.html"');
    expect((await tool("browser_upload", { ref: 0, path: path.join(os.homedir(), ".gitconfig") })).error).toContain("세션 폴더 밖");

    // The agent asks the user to look; the globe brings the session's Chrome window out, and sends it back.
    expect(await tool("browser_show", { reason: "로그인 필요" })).toMatchObject({ shown: false });
    await expect(pane.locator("[data-testid=pane-chip]", { hasText: "브라우저 확인: 로그인 필요" })).toBeVisible();
    await globe.click();
    await expect.poll(async () => (await browserState()).pages[0]?.visible).toBe(true);
    await expect(pane.locator("[data-testid=pane-chip]", { hasText: "브라우저 확인" })).toHaveCount(0);
    expect(await tool("browser_show", { reason: "다시" })).toMatchObject({ shown: true });
    await page.screenshot({ path: testInfo.outputPath("window-out.png") });
    await pane.getByRole("button", { name: "이 세션의 브라우저 창 숨기기" }).click();
    await expect.poll(async () => (await browserState()).pages[0]?.visible).toBe(false);
    // Hidden again, the page is back on the fixed viewport and still answers.
    expect(Number((await tool("browser_eval", { expression: "innerWidth" })).result)).toBe(1280);

    // Closed by the agent: the button goes, and the tools say there is no page.
    expect(await tool("browser_close")).toEqual({ closed: true });
    await expect(globe).toHaveCount(0);
    expect((await browserState()).pages).toEqual([]);
    expect((await tool("browser_logs")).error).toContain("browser_open");

    // Turned off in settings, a session is refused.
    await page.evaluate(() => window.multiCliWork.settings.update({ browser: { enabled: false } }));
    expect((await tool("browser_open", { url: localUrl })).error).toContain("꺼져 있습니다");
    await tool("exit", {}, false);
  } catch (error) {
    // What the app believed about the session's browser when a step failed.
    const state = await app
      .firstWindow()
      .then((window) => window.evaluate(() => window.multiCliWork.agentBrowser.state()))
      .catch((reason) => `could not inspect: ${String(reason)}`);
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
    // The Chrome the app launched must be gone with it, or the profile folder cannot be removed.
    await fs.rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
  expect(await fs.access(root).then(() => true, () => false)).toBe(false);
});
