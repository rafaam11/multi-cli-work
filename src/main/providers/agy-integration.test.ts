// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AGY_PLUGIN_NAME, ensureAgyIntegration } from "./agy-integration";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });
async function tempRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-agy-integration-"));
  roots.push(root);
  return root;
}

const CONVERSATION = "85ef8fa7-3056-4b81-8939-6b00e4a9436a";

function runHook(script: string, event: Record<string, unknown>, env: Record<string, string>) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_")));
  const result = spawnSync(process.execPath, [script], { input: JSON.stringify(event), env: { ...inherited, ...env }, encoding: "utf8", timeout: 20_000 });
  return { status: result.status, stdout: result.stdout };
}

describe("ensureAgyIntegration", () => {
  it("writes the app's plugin: hooks through a runner, the jk server through the app's executable", async () => {
    const root = await tempRoot();
    const { pluginDir } = await ensureAgyIntegration({ configDir: root, executablePath: "C:\\Apps\\Multi CLI Work.exe", platform: "win32", isolated: false });
    expect(pluginDir).toBe(path.join(root, "plugins", AGY_PLUGIN_NAME));
    const read = async (name: string) => fs.readFile(path.join(pluginDir!, name), "utf8");
    expect(JSON.parse(await read("plugin.json"))).toEqual({ name: AGY_PLUGIN_NAME });
    const hooks = JSON.parse(await read("hooks.json"));
    expect(hooks[AGY_PLUGIN_NAME].SessionStart).toEqual([{ type: "command", command: ".\\agy-hook.cmd", timeout: 10 }]);
    expect(hooks[AGY_PLUGIN_NAME].Stop).toEqual([{ type: "command", command: ".\\agy-hook.cmd", timeout: 10 }]);
    expect(JSON.parse(await read("mcp_config.json"))).toEqual({ mcpServers: { jk: {
      command: "C:\\Apps\\Multi CLI Work.exe", args: [path.join(pluginDir!, "jk-mcp-entry.cjs")], env: { ELECTRON_RUN_AS_NODE: "1" },
    } } });
    const runner = await read("agy-hook.cmd");
    expect(runner).toContain("if not defined MULTI_CLI_WORK_SESSION_ID (");
    expect(runner).toContain('"C:\\Apps\\Multi CLI Work.exe" "%~dp0agy-hook.cjs"');
  });

  it("uses a shell runner off Windows", async () => {
    const root = await tempRoot();
    const { pluginDir } = await ensureAgyIntegration({ configDir: root, executablePath: "/opt/Multi CLI Work/app", platform: "linux", isolated: false });
    expect(JSON.parse(await fs.readFile(path.join(pluginDir!, "hooks.json"), "utf8"))[AGY_PLUGIN_NAME].Stop[0].command).toBe("./agy-hook.sh");
    expect(await fs.readFile(path.join(pluginDir!, "agy-hook.sh"), "utf8")).toContain("ELECTRON_RUN_AS_NODE=1 exec '/opt/Multi CLI Work/app'");
  });

  it("leaves the user's agy alone from an isolated instance unless pointed at a folder", async () => {
    expect(await ensureAgyIntegration({ isolated: true, env: {} })).toEqual({ pluginDir: null });
    const root = await tempRoot();
    const pointed = await ensureAgyIntegration({ isolated: true, env: { MULTI_CLI_WORK_GEMINI_CONFIG_DIR: root }, executablePath: process.execPath });
    expect(pointed.pluginDir).toBe(path.join(root, "plugins", AGY_PLUGIN_NAME));
  });

  it("does not repoint a plugin another live app serves", async () => {
    const root = await tempRoot();
    // The owner's executable exists (this test's node), so an isolated instance must not take over.
    await ensureAgyIntegration({ configDir: root, executablePath: process.execPath, isolated: false });
    const other = await ensureAgyIntegration({ configDir: root, executablePath: path.join(root, "other.exe"), isolated: true });
    expect(other.pluginDir).toBeNull();
    const config = JSON.parse(await fs.readFile(path.join(root, "plugins", AGY_PLUGIN_NAME, "mcp_config.json"), "utf8"));
    expect(config.mcpServers.jk.command).toBe(process.execPath);
  });
});

describe("the agy hook", () => {
  async function setup() {
    const root = await tempRoot();
    const { pluginDir } = await ensureAgyIntegration({ configDir: path.join(root, "config"), executablePath: process.execPath, isolated: false });
    const transcript = path.join(root, "transcript_full.jsonl");
    await fs.writeFile(transcript, [
      { step_index: 0, type: "USER_INPUT", created_at: "2026-12-19T06:29:21Z", content: "<USER_REQUEST>\n이전 질문\n</USER_REQUEST>" },
      { step_index: 1, type: "PLANNER_RESPONSE", content: "이전 답" },
      { step_index: 2, type: "USER_INPUT", created_at: "2026-12-19T06:30:00Z", content: "<USER_REQUEST>\n고쳐 줘\n</USER_REQUEST>" },
      { step_index: 3, type: "PLANNER_RESPONSE", content: "파일을 읽겠습니다." },
      { step_index: 4, type: "RUN_COMMAND", content: "npm test" },
      { step_index: 5, type: "PLANNER_RESPONSE", content: "고쳤습니다. 테스트가 통과합니다." },
    ].map((step) => JSON.stringify(step)).join("\n") + "\n");
    const brief = path.join(root, "brief.md");
    await fs.writeFile(brief, "# 업무 프로젝트\n규칙", "utf8");
    const env = {
      MULTI_CLI_WORK_SESSION_ID: "session-1",
      MULTI_CLI_WORK_GENERATION: "gen-1",
      MULTI_CLI_WORK_AGY_LINK_DIR: path.join(root, "links"),
      MULTI_CLI_WORK_TURN_DIR: path.join(root, "turns"),
      MULTI_CLI_WORK_PROJECT_BRIEF: brief,
    };
    const event = { conversationId: CONVERSATION, transcriptPath: transcript, lastUserInput: "고쳐 줘", cwd: root };
    return { root, script: path.join(pluginDir!, "agy-hook.cjs"), env, event };
  }

  it("adds the peer digest to the brief when a conversation starts, and takes the file", async () => {
    const { root, script, env, event } = await setup();
    const digestDir = path.join(root, "peer-digests");
    await fs.mkdir(digestDir);
    await fs.writeFile(path.join(digestDir, "session-1.md"), "[MCW 동료 현황]\n- 빌더\n", "utf8");
    const result = runHook(script, { ...event, hookEventName: "SessionStart" }, { ...env, MULTI_CLI_WORK_PEER_DIGEST_DIR: digestDir });
    expect(JSON.parse(result.stdout)).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: "# 업무 프로젝트\n규칙\n\n[MCW 동료 현황]\n- 빌더\n" } }],
    });
    expect(result.stdout).not.toMatch(/[^\x00-\x7f]/);
    expect(await fs.readdir(digestDir)).toEqual([]);
  });

  it("links the session and hands agy the brief when a conversation starts", async () => {
    const { root, script, env, event } = await setup();
    const result = runHook(script, { ...event, hookEventName: "SessionStart" }, env);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ injectSteps: [{ systemMessage: { systemMessage: "# 업무 프로젝트\n규칙" } }] });
    // Korean travels escaped, so no code page on the way can mangle it.
    expect(result.stdout).not.toMatch(/[^\x00-\x7f]/);
    expect(JSON.parse(await fs.readFile(path.join(root, "links", "session-1.json"), "utf8"))).toMatchObject({ conversationId: CONVERSATION, generation: "gen-1" });
  });

  it("writes the prompt and agy's last reply as the turn record when a turn stops", async () => {
    const { root, script, env, event } = await setup();
    const result = runHook(script, { ...event, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL" }, env);
    expect(JSON.parse(result.stdout)).toEqual({});
    const prompt = JSON.parse(await fs.readFile(path.join(root, "turns", "session-1.prompt.json"), "utf8"));
    expect(prompt).toEqual({ sessionId: "session-1", provider: "agy", providerConversationId: CONVERSATION, generation: "gen-1", turnKey: null,
      at: "2026-12-19T06:30:00.000Z", prompt: "고쳐 줘", truncated: false });
    const reply = JSON.parse(await fs.readFile(path.join(root, "turns", "session-1.reply.json"), "utf8"));
    expect(reply).toMatchObject({ provider: "agy", event: "Stop", message: "고쳤습니다. 테스트가 통과합니다.", truncated: false });
    expect(Date.parse(reply.at)).toBeGreaterThanOrEqual(Date.parse(prompt.at));
  });

  it("records a canceled turn without a reply", async () => {
    const { root, script, env, event } = await setup();
    runHook(script, { ...event, hookEventName: "Stop", terminationReason: "USER_CANCELED" }, env);
    expect(JSON.parse(await fs.readFile(path.join(root, "turns", "session-1.reply.json"), "utf8"))).toMatchObject({ event: "Interrupt", message: null });
  });

  it("does nothing for an agy the app did not launch", async () => {
    const { root, script, event } = await setup();
    const result = runHook(script, { ...event, hookEventName: "SessionStart" }, {});
    expect(JSON.parse(result.stdout)).toEqual({});
    await expect(fs.readdir(path.join(root, "links"))).rejects.toThrow();
  });

  it("starts the jk server only for a session offered it", async () => {
    const { root, env } = await setup();
    const entry = path.join(root, "config", "plugins", AGY_PLUGIN_NAME, "jk-mcp-entry.cjs");
    const marker = path.join(root, "server.cjs");
    await fs.writeFile(marker, `require("node:fs").writeFileSync(${JSON.stringify(path.join(root, "started"))}, "yes");`);
    expect(runHook(entry, {}, {}).status).toBe(0);
    expect(runHook(entry, {}, { MULTI_CLI_WORK_SESSION_ID: "session-1" }).status).toBe(0);
    await expect(fs.access(path.join(root, "started"))).rejects.toThrow();
    runHook(entry, {}, { ...env, MULTI_CLI_WORK_JK_MCP_SCRIPT: marker });
    expect(await fs.readFile(path.join(root, "started"), "utf8")).toBe("yes");
  });
});
