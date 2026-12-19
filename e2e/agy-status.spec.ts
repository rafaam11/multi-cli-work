import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startAgentSession } from "./workspace-header-helpers";

test.skip(process.platform !== "win32", "Windows cmd shim for the fake agy");

/**
 * A fake Antigravity CLI that speaks the OSC 7501 status protocol the real one does (agy 1.6.1), but
 * only when the app turns it on, and prints the real exit footer. Drives the whole path: launch
 * arguments, PTY parsing in the worker, title and status in the renderer, and the conversation link
 * that a later resume uses.
 */
test("Antigravity reports status and title over OSC 7501 and resumes its conversation", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-agy-status-"));
  const userData = path.join(root, "user-data");
  const bin = path.join(root, "bin");
  const projectId = "11111111-1111-4111-8111-111111111111";
  const conversationId = "7329149a-9d3c-4427-9db2-3e20316397e4";
  const now = new Date().toISOString();
  await fs.mkdir(bin);
  await fs.writeFile(path.join(root, "projects.json"), JSON.stringify({ schemaVersion: 1, updatedAt: now, projects: {
    [projectId]: { id: projectId, rootPath: root, displayName: "Agy Status", sources: ["manual"], providerRefs: { claude: [], codex: [] }, status: null, memo: "", tracks: [], hidden: false, order: 0, createdAt: now, updatedAt: now },
  } }));
  await fs.writeFile(path.join(bin, "fake-agy.cjs"), `
const fs = require('node:fs'), path = require('node:path');
fs.appendFileSync(${JSON.stringify(path.join(root, "argv.txt"))}, JSON.stringify(process.argv.slice(2)) + '\\n');
const on = process.env.AGY_CLI_OSC7501 === 'on';
const b64 = (text) => Buffer.from(text).toString('base64');
const report = (fields) => { if (on) process.stdout.write('\\u001b]7501;' + fields + ':app=antigravity\\u0007'); };
report('state=blocked:kind=auth:msg=' + b64('Sign in required'));
report('state=idle');
console.log('AGY_READY');
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  if (!/[\\r\\n]/.test(buffer)) return;
  const line = buffer.trim(); buffer = '';
  if (line === '/exit') {
    console.log('Resume with -c (or command below):');
    console.log('agy --conversation=${conversationId}');
    process.exit(0);
  }
  const title = b64('Probe conversation');
  report('state=working:title=' + title);
  setTimeout(() => { report('state=done:title=' + title + ':msg=' + b64('pong')); report('state=idle:title=' + title); console.log('TURN_DONE'); }, 300);
});
`);
  await fs.writeFile(path.join(bin, "agy.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0fake-agy.cjs" %*\r\n`);
  const entry = path.join(root, "main.cjs");
  await fs.writeFile(entry, `const {BrowserWindow}=require('electron'); BrowserWindow.prototype.show=function(){}; BrowserWindow.prototype.showInactive=function(){}; require(${JSON.stringify(path.resolve("out/main/index.js"))});`);
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH" && key.toUpperCase() !== "LOCALAPPDATA"));
  // A real agy.exe on this PC's PATH would win over the cmd shim, so its directory is left out.
  const pathEntries = (process.env.Path ?? process.env.PATH ?? "").split(";").filter((entry) => !/[\\/]agy[\\/]bin[\\/]?$/i.test(entry));
  const launch = () => electron.launch({ args: [entry], env: {
    ...inherited, Path: [bin, ...pathEntries].join(";"), LOCALAPPDATA: path.join(root, "local-app-data"),
    CODEX_HOME: path.join(root, "codex-home"), HM_HOME: path.join(root, "hm-home"),
    MULTI_CLI_WORK_USER_DATA: userData, MULTI_CLI_WORK_REGISTRY_PATH: path.join(root, "projects.json"),
    MULTI_CLI_WORK_AGENTS_PATH: path.join(root, "agents.json"), MULTI_CLI_WORK_WORK_PROJECTS_PATH: path.join(root, "work-projects.json"),
    MULTI_CLI_WORK_WORKTREES_PATH: path.join(root, "worktrees.json"),
    MULTI_CLI_WORK_CLAUDE_CONFIG_DIR: path.join(root, "claude-config"), MULTI_CLI_WORK_PR_REVIEWS_PATH: path.join(root, "reviews.json"),
    MULTI_CLI_WORK_WORKSPACE_PATH: path.join(root, "workspace.json"), MULTI_CLI_WORK_PROJECT_TAGS_PATH: path.join(root, "tags.json"),
  } });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "Agy Status 폴더 선택" }).click();
    await startAgentSession(page, "Antigravity");
    await expect.poll(() => page.evaluate(async () => (await window.multiCliWork.terminals.list()).length)).toBe(1);
    const session = await page.evaluate(async () => (await window.multiCliWork.terminals.list())[0]);
    expect(session.kind).toBe("agy");
    const status = () => page.evaluate(async (id) => (await window.multiCliWork.terminals.list()).find((item) => item.id === id)?.status, session.id);
    await expect.poll(() => page.evaluate(async (id) => (await window.multiCliWork.terminals.attach(id)).replay, session.id)).toContain("AGY_READY");
    // The sign-in check at start-up is not a question for the user.
    await expect.poll(status).toBe("idle");
    expect(JSON.parse((await fs.readFile(path.join(root, "argv.txt"), "utf8")).trim())).toEqual(["--dangerously-skip-permissions"]);

    await page.evaluate(async (id) => window.multiCliWork.terminals.write(id, "hello\r"), session.id);
    await expect.poll(status).toBe("awaiting-input");
    await expect.poll(() => page.evaluate(async (id) => (await window.multiCliWork.terminals.list()).find((item) => item.id === id)?.title, session.id))
      .toBe("Probe conversation");

    await page.evaluate(async (id) => window.multiCliWork.terminals.write(id, "/exit\r"), session.id);
    await expect.poll(status).toBe("exited");
    await expect.poll(() => page.evaluate(async (id) => (await window.multiCliWork.terminals.list()).find((item) => item.id === id)?.providerConversationId, session.id))
      .toBe(conversationId);

    await page.evaluate(async (id) => window.multiCliWork.terminals.resume({ sessionId: id, cols: 80, rows: 24 }), session.id);
    await expect.poll(async () => (await fs.readFile(path.join(root, "argv.txt"), "utf8")).trim().split("\n").length).toBe(2);
    const resumed = (await fs.readFile(path.join(root, "argv.txt"), "utf8")).trim().split("\n")[1];
    expect(JSON.parse(resumed)).toEqual(["--conversation", conversationId, "--dangerously-skip-permissions"]);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
