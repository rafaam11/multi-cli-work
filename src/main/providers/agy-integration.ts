import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * The app's Antigravity plugin. agy takes no per-session MCP config or hook file the way Claude
 * (`--settings`, `--mcp-config`) and Codex (`--profile`, `-c`) do: it loads MCP servers and hooks
 * only from plugins in its customization roots. So the app keeps one plugin of its own in the
 * user's root, `~/.gemini/config/plugins/multi-cli-work/`, the way it keeps a profile in the Codex
 * home, and touches none of the user's own files.
 *
 * agy runs a plugin's hooks and MCP servers with the environment of the agy process that loaded it
 * (checked with two sessions at once), so the plugin acts only for sessions the app launched: the
 * hook runner and the jk server entry stop at once when `MULTI_CLI_WORK_SESSION_ID` is not set.
 * Inside the app, the hooks
 * - link the session to its conversation (SessionStart, Stop) through a file per session,
 * - hand agy the work-project brief (SessionStart),
 * - write the turn record a handoff reads (Stop): the prompt and agy's last reply.
 */

export const AGY_PLUGIN_NAME = "multi-cli-work";
/** Where the hooks write `<sessionId>.json` naming the session's conversation. */
export const AGY_LINK_DIR_ENV = "MULTI_CLI_WORK_AGY_LINK_DIR";
/** The jk MCP server script, set only for sessions offered it. */
export const AGY_JK_MCP_SCRIPT_ENV = "MULTI_CLI_WORK_JK_MCP_SCRIPT";
/** Overrides `~/.gemini/config` — tests and isolated instances. */
export const AGY_CONFIG_DIR_ENV = "MULTI_CLI_WORK_GEMINI_CONFIG_DIR";

const HOOK_SCRIPT = String.raw`"use strict";
const fs = require("node:fs");
const path = require("node:path");

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });

// Limits count UTF-16 code units; a cut that would split a surrogate pair backs off one unit.
function clip(text, limit) {
  if (text.length <= limit) return [text, false];
  let cut = limit;
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xD800 && last <= 0xDBFF) cut--;
  return [text.slice(0, cut), true];
}
function writeAtomic(target, value) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = target + "." + process.pid + "." + Date.now() + "." + Math.random().toString(16).slice(2) + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), "utf8");
    fs.renameSync(temporary, target);
  } finally { fs.rmSync(temporary, { force: true }); }
}
// The transcript is JSONL, one step per line: the last model answer and the last user input's time.
function readTranscript(file) {
  const found = { reply: null, promptAt: null };
  if (typeof file !== "string" || !file) return found;
  let text;
  try {
    const stat = fs.statSync(file);
    const fd = fs.openSync(file, "r");
    try {
      const length = Math.min(stat.size, 4 * 1024 * 1024);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, stat.size - length);
      text = buffer.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return found; }
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    let step;
    try { step = JSON.parse(lines[index]); } catch { continue; }
    if (!step || typeof step !== "object") continue;
    if (found.reply === null && step.type === "PLANNER_RESPONSE" && typeof step.content === "string" && step.content.trim()) found.reply = step.content;
    if (step.type === "USER_INPUT") {
      if (typeof step.created_at === "string" && !Number.isNaN(Date.parse(step.created_at))) found.promptAt = new Date(step.created_at).toISOString();
      break;
    }
  }
  return found;
}
function link(sessionId, event) {
  const dir = process.env.MULTI_CLI_WORK_AGY_LINK_DIR;
  if (!dir) return;
  writeAtomic(path.join(dir, sessionId + ".json"), {
    conversationId: event.conversationId,
    ...(typeof event.transcriptPath === "string" && event.transcriptPath ? { transcriptPath: event.transcriptPath } : {}),
    generation: process.env.MULTI_CLI_WORK_GENERATION || null,
    at: new Date().toISOString(),
  });
}
function writeTurns(sessionId, event) {
  const dir = process.env.MULTI_CLI_WORK_TURN_DIR;
  if (!dir) return;
  const now = new Date().toISOString();
  const transcript = readTranscript(event.transcriptPath);
  const base = {
    sessionId,
    provider: "agy",
    providerConversationId: event.conversationId,
    generation: process.env.MULTI_CLI_WORK_GENERATION || null,
    turnKey: null,
  };
  if (typeof event.lastUserInput === "string" && event.lastUserInput.trim()) {
    const [prompt, truncated] = clip(event.lastUserInput, 4000);
    const at = transcript.promptAt && transcript.promptAt <= now ? transcript.promptAt : now;
    writeAtomic(path.join(dir, sessionId + ".prompt.json"), { ...base, at, prompt, truncated });
  }
  const canceled = event.terminationReason === "USER_CANCELED";
  const [message, truncated] = !canceled && transcript.reply !== null ? clip(transcript.reply, 12000) : [null, false];
  writeAtomic(path.join(dir, sessionId + ".reply.json"), { ...base, at: now, event: canceled ? "Interrupt" : "Stop", message, truncated });
}
function brief() {
  const file = process.env.MULTI_CLI_WORK_PROJECT_BRIEF;
  if (!file) return null;
  const text = fs.readFileSync(file, "utf8");
  return text.trim() ? text : null;
}
// The peer digest: what the other sessions of the same work project are doing. agy has no hook at the
// start of a turn, so this is read once, when the session starts. Taking the file (rename, read,
// delete) keeps a resumed session from reading a stale one.
function takePeerDigest(sessionId) {
  const dir = process.env.MULTI_CLI_WORK_PEER_DIGEST_DIR;
  if (!dir) return null;
  const taken = path.join(dir, sessionId + ".md." + process.pid + ".taken");
  try { fs.renameSync(path.join(dir, sessionId + ".md"), taken); } catch { return null; }
  try {
    const text = fs.readFileSync(taken, "utf8");
    return text.trim() ? text : null;
  } finally { fs.rmSync(taken, { force: true }); }
}
// Non-ASCII goes out as \uXXXX, so no code page on the way can mangle it.
function answer(value) {
  process.stdout.write(JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));
}

process.stdin.on("end", () => {
  const output = {};
  try {
    const event = JSON.parse(input);
    const sessionId = process.env.MULTI_CLI_WORK_SESSION_ID;
    if (event && typeof event === "object" && sessionId && /^[a-zA-Z0-9-]+$/.test(sessionId) &&
      typeof event.conversationId === "string" && /^[0-9a-fA-F-]{36}$/.test(event.conversationId)) {
      try { link(sessionId, event); } catch {}
      if (event.hookEventName === "Stop") { try { writeTurns(sessionId, event); } catch {} }
      if (event.hookEventName === "SessionStart") {
        const parts = [];
        try { const text = brief(); if (text) parts.push(text); } catch {}
        try { const digest = takePeerDigest(sessionId); if (digest) parts.push(digest); } catch {}
        if (parts.length > 0) output.injectSteps = [{ systemMessage: { systemMessage: parts.join("\n\n") } }];
      }
    }
  } catch {}
  answer(output);
});
`;

const JK_MCP_ENTRY = `"use strict";
// Started by agy for every session that loads the plugin; only one the app launched gets the server.
const script = process.env.${AGY_JK_MCP_SCRIPT_ENV};
if (!process.env.MULTI_CLI_WORK_SESSION_ID || !script) process.exit(0);
require(script);
`;

function batchQuoted(value: string): string {
  return `"${value.replaceAll("%", "%%")}"`;
}

function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** Runs the hook with the app's executable in node mode — inside the app only. */
function hookRunner(platform: NodeJS.Platform, executablePath: string): { name: string; content: string; command: string } {
  if (platform === "win32") {
    return {
      name: "agy-hook.cmd",
      // agy runs hooks in the plugin folder, but cmd skips that folder when looking a bare name up
      // if `NoDefaultCurrentDirectoryInExePath` is set (it is in some shells the app starts from).
      command: ".\\agy-hook.cmd",
      content: [
        "@echo off",
        "setlocal DisableDelayedExpansion",
        "if not defined MULTI_CLI_WORK_SESSION_ID (",
        "  findstr \"^\" >nul 2>nul",
        "  echo {}",
        "  exit /b 0",
        ")",
        'set "ELECTRON_RUN_AS_NODE=1"',
        `${batchQuoted(executablePath)} "%~dp0agy-hook.cjs"`,
        "exit /b %errorlevel%",
        "",
      ].join("\r\n"),
    };
  }
  return {
    name: "agy-hook.sh",
    command: "./agy-hook.sh",
    content: [
      "#!/bin/sh",
      'if [ -z "$MULTI_CLI_WORK_SESSION_ID" ]; then cat >/dev/null; printf "{}"; exit 0; fi',
      `ELECTRON_RUN_AS_NODE=1 exec ${shellQuoted(executablePath)} "$(dirname "$0")/agy-hook.cjs"`,
      "",
    ].join("\n"),
  };
}

export interface AgyIntegrationOptions {
  /** `~/.gemini/config`, agy's user customization root. */
  configDir?: string;
  executablePath?: string;
  platform?: NodeJS.Platform;
  /** A test or exploration instance (`MULTI_CLI_WORK_USER_DATA`), not the user's installed app. */
  isolated?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface AgyIntegration {
  /** Null when this instance left the user's agy configuration alone. */
  pluginDir: string | null;
}

/** The executable an installed plugin runs, read back from its MCP config. Null when there is none. */
async function pluginExecutable(pluginDir: string): Promise<string | null> {
  try {
    const config = JSON.parse(await fs.readFile(path.join(pluginDir, "mcp_config.json"), "utf8")) as { mcpServers?: { jk?: { command?: unknown } } };
    const command = config.mcpServers?.jk?.command;
    return typeof command === "string" ? command : null;
  } catch {
    return null;
  }
}

/**
 * Writes the plugin, replacing what an earlier run wrote. An isolated instance writes only where
 * it was pointed (`MULTI_CLI_WORK_GEMINI_CONFIG_DIR`) and never repoints a plugin another app's
 * executable still serves — the same rule as the Codex profile.
 */
export async function ensureAgyIntegration(options: AgyIntegrationOptions = {}): Promise<AgyIntegration> {
  const env = options.env ?? process.env;
  const isolated = options.isolated ?? Boolean(env.MULTI_CLI_WORK_USER_DATA);
  const configDir = options.configDir ?? env[AGY_CONFIG_DIR_ENV] ?? (isolated ? null : path.join(os.homedir(), ".gemini", "config"));
  if (!configDir) return { pluginDir: null };
  const executablePath = options.executablePath ?? process.execPath;
  const platform = options.platform ?? process.platform;
  const pluginDir = path.join(configDir, "plugins", AGY_PLUGIN_NAME);
  if (isolated) {
    const owner = await pluginExecutable(pluginDir);
    if (owner && owner !== executablePath && (await fs.access(owner).then(() => true, () => false))) return { pluginDir: null };
  }
  const runner = hookRunner(platform, executablePath);
  const hook = (timeout: number) => [{ type: "command", command: runner.command, timeout }];
  await fs.mkdir(pluginDir, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(pluginDir, "plugin.json"), `${JSON.stringify({ name: AGY_PLUGIN_NAME }, null, 2)}\n`, "utf8"),
    fs.writeFile(path.join(pluginDir, "README.md"),
      "Written by Multi CLI Work, which rewrites it on every start. It acts only in agy sessions the app launched.\n", "utf8"),
    fs.writeFile(path.join(pluginDir, "agy-hook.cjs"), HOOK_SCRIPT, "utf8"),
    fs.writeFile(path.join(pluginDir, "jk-mcp-entry.cjs"), JK_MCP_ENTRY, "utf8"),
    fs.writeFile(path.join(pluginDir, runner.name), runner.content, { encoding: "utf8", mode: 0o755 }),
    fs.writeFile(path.join(pluginDir, "hooks.json"), `${JSON.stringify({
      [AGY_PLUGIN_NAME]: { SessionStart: hook(10), Stop: hook(10) },
    }, null, 2)}\n`, "utf8"),
    fs.writeFile(path.join(pluginDir, "mcp_config.json"), `${JSON.stringify({
      mcpServers: { jk: { command: executablePath, args: [path.join(pluginDir, "jk-mcp-entry.cjs")], env: { ELECTRON_RUN_AS_NODE: "1" } } },
    }, null, 2)}\n`, "utf8"),
  ]);
  return { pluginDir };
}
