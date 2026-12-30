import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const CODEX_APP_PROFILE = "multi-cli-work";

const HOOK_SCRIPT = `"use strict";
const fs = require("node:fs");
const path = require("node:path");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
function extractPending(event) {
  if (event.hook_event_name !== "PermissionRequest") return {};
  const out = {};
  const input = event.tool_input;
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const key of ["command", "file_path", "notebook_path", "path", "url", "query", "pattern", "skill", "description"]) {
      const candidate = input[key];
      if (typeof candidate === "string" && candidate.trim()) {
        const clean = candidate.replace(/[\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029\\p{Cf}]/gu, " ");
        const [summary, truncated] = clipTurn(clean, 500);
        out.pendingSummary = summary;
        if (truncated) out.pendingTruncated = true;
        break;
      }
    }
  }
  return out;
}
function cleanShortField(value) {
  if (typeof value !== "string" || !value.length) return null;
  const clean = value.replace(/[\\x00-\\x1f\\x7f]/g, " ");
  return clean.slice(0, 200);
}
function writeStatus(event) {
  const sessionId = process.env.MULTI_CLI_WORK_SESSION_ID;
  const statusDir = process.env.MULTI_CLI_WORK_STATUS_DIR;
  if (!sessionId || !/^[a-zA-Z0-9-]+$/.test(sessionId) || !statusDir) return;
  if (typeof event.session_id !== "string") return;
  fs.mkdirSync(statusDir, { recursive: true });
  const status = event.hook_event_name === "PermissionRequest"
    ? "awaiting-approval"
    : ["Stop", "Interrupt"].includes(event.hook_event_name)
      ? "awaiting-input"
      : "working";
  const toolName = cleanShortField(event.tool_name);
  const snapshot = JSON.stringify({
    sessionId,
    status,
    event: event.hook_event_name,
    at: new Date().toISOString(),
    providerConversationId: event.session_id,
    provider: "codex",
    ...(typeof event.model === "string" ? { model: event.model } : {}),
    ...(typeof event.permission_mode === "string" ? { permissionMode: event.permission_mode } : {}),
    ...(toolName ? { toolName } : {}),
    ...extractPending(event),
    ...(process.env.MULTI_CLI_WORK_GENERATION ? { generation: process.env.MULTI_CLI_WORK_GENERATION } : {}),
    ...(typeof event.cwd === "string" && event.cwd ? { cwd: event.cwd } : {}),
    ...(typeof event.transcript_path === "string" ? { transcriptPath: event.transcript_path } : {}),
  }) + "\\n";
  function writeSnapshot(target) {
    const temporary = target + "." + process.pid + "." + Date.now() + ".tmp";
    try {
      fs.writeFileSync(temporary, snapshot, "utf8");
      fs.renameSync(temporary, target);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  // Watchers can coalesce startup and the first tool into one change. Preserve ownership first.
  if (event.hook_event_name === "SessionStart") writeSnapshot(path.join(statusDir, sessionId + ".start.json"));
  writeSnapshot(path.join(statusDir, sessionId + ".json"));
  const activityDir = process.env.MULTI_CLI_WORK_ACTIVITY_DIR;
  if (activityDir && process.env.MULTI_CLI_WORK_GENERATION) {
    try {
      fs.mkdirSync(activityDir, { recursive: true });
      const id = require("node:crypto").randomUUID();
      const activity = { ...JSON.parse(snapshot), id,
        ...(typeof event.tool_use_id === "string" ? { toolCallId: event.tool_use_id } : {}) };
      const target = path.join(activityDir, id + ".json");
      fs.writeFileSync(target + ".tmp", JSON.stringify(activity), "utf8");
      fs.renameSync(target + ".tmp", target);
    } catch {}
  }
}
// Turn record: the last prompt and the last reply of this session, one file each, for a later handoff.
// Limits count UTF-16 code units (.length); a cut that would split a surrogate pair backs off one unit.
function clipTurn(text, limit) {
  if (text.length <= limit) return [text, false];
  let cut = limit;
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xD800 && last <= 0xDBFF) cut--;
  return [text.slice(0, cut), true];
}
function writeTurn(event) {
  const sessionId = process.env.MULTI_CLI_WORK_SESSION_ID;
  const turnDir = process.env.MULTI_CLI_WORK_TURN_DIR;
  if (!turnDir || !sessionId || !/^[a-zA-Z0-9-]+$/.test(sessionId)) return;
  const name = event.hook_event_name;
  let body;
  if (name === "UserPromptSubmit") {
    if (typeof event.prompt !== "string") return;
    body = clipTurn(event.prompt, 4000);
  } else if (name === "Stop") {
    body = typeof event.last_assistant_message === "string" ? clipTurn(event.last_assistant_message, 12000) : [null, false];
  } else if (name === "Interrupt") {
    body = [null, false];
  } else return;
  fs.mkdirSync(turnDir, { recursive: true });
  const record = {
    sessionId,
    provider: "codex",
    providerConversationId: typeof event.session_id === "string" && event.session_id ? event.session_id : null,
    generation: process.env.MULTI_CLI_WORK_GENERATION || null,
    turnKey: typeof event.turn_id === "string" && event.turn_id ? event.turn_id : null,
    at: new Date().toISOString(),
  };
  if (name === "UserPromptSubmit") record.prompt = body[0];
  else { record.event = name; record.message = body[0]; }
  record.truncated = body[1];
  const target = path.join(turnDir, sessionId + (name === "UserPromptSubmit" ? ".prompt.json" : ".reply.json"));
  const temporary = target + "." + process.pid + "." + Date.now() + "." + Math.random().toString(16).slice(2) + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(record), "utf8");
    fs.renameSync(temporary, target);
  } finally { fs.rmSync(temporary, { force: true }); }
}
// The work-project brief, in the same SessionStart shape the Claude hook prints. Non-ASCII goes out as
// \\uXXXX so the console code page cannot mangle Korean on the way to Codex.
function readBrief() {
  const briefPath = process.env.MULTI_CLI_WORK_PROJECT_BRIEF;
  if (!briefPath) return null;
  const brief = fs.readFileSync(briefPath, "utf8");
  return brief.trim() ? brief : null;
}
// The peer digest: what the other sessions of the same work project are doing. The app writes
// <dir>/<session>.md only when that changed; taking the file (rename, read, delete) means the next
// turn gets nothing until the app writes a new one.
function takePeerDigest() {
  const dir = process.env.MULTI_CLI_WORK_PEER_DIGEST_DIR;
  const sessionId = process.env.MULTI_CLI_WORK_SESSION_ID;
  if (!dir || !sessionId || !/^[a-zA-Z0-9-]+$/.test(sessionId)) return null;
  const taken = path.join(dir, sessionId + ".md." + process.pid + ".taken");
  try { fs.renameSync(path.join(dir, sessionId + ".md"), taken); } catch { return null; }
  try {
    const digest = fs.readFileSync(taken, "utf8");
    return digest.trim() ? digest : null;
  } finally { fs.rmSync(taken, { force: true }); }
}
function emitContext(eventName) {
  const parts = [];
  if (eventName === "SessionStart") { try { const brief = readBrief(); if (brief) parts.push(brief); } catch {} }
  try { const digest = takePeerDigest(); if (digest) parts.push(digest); } catch {}
  if (parts.length === 0) return;
  const json = JSON.stringify({ hookSpecificOutput: { hookEventName: eventName, additionalContext: parts.join("\\n\\n") } });
  process.stdout.write(json.replace(/[\\u007f-\\uffff]/g, (c) => "\\\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));
}
// No process.exit: it can cut stdout short before Codex has read the brief.
process.stdin.on("end", () => {
  let event;
  try { event = JSON.parse(input); } catch { return; }
  if (!event || !["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse", "Stop", "Interrupt"].includes(event.hook_event_name)) return;
  try { writeStatus(event); } catch {}
  try { writeTurn(event); } catch {}
  if (["SessionStart", "UserPromptSubmit"].includes(event.hook_event_name)) { try { emitContext(event.hook_event_name); } catch {} }
  if (["Stop", "Interrupt"].includes(event.hook_event_name)) process.stdout.write("{}");
});
`;

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function shellLiteral(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function batchQuotedPath(value: string): string {
  return `"${value.replaceAll("%", "%%")}"`;
}

function windowsHookRunner(executablePath: string, hookScriptPath: string): string {
  return [
    "@echo off",
    "setlocal DisableDelayedExpansion",
    'set "ELECTRON_RUN_AS_NODE=1"',
    `${batchQuotedPath(executablePath)} ${batchQuotedPath(hookScriptPath)}`,
    "exit /b %errorlevel%",
    "",
  ].join("\r\n");
}

async function readHookTrustState(profilePath: string): Promise<string> {
  try {
    const current = await fs.readFile(profilePath, "utf8");
    const match = /(?:^|\n)\[hooks\.state(?:\]|\.)/.exec(current);
    return match ? `\n${current.slice(match.index + (match[0].startsWith("\n") ? 1 : 0)).trimStart()}` : "";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

/** The hook script an existing profile runs, read back from its `command` line. Null when there is none. */
async function profileHookScript(profilePath: string): Promise<string | null> {
  try {
    const line = /^command = (".*")\r?$/m.exec(await fs.readFile(profilePath, "utf8"));
    const command: unknown = line ? JSON.parse(line[1]) : null;
    // `ELECTRON_RUN_AS_NODE=1 '<executable>' '<hook script>'`, each quoted by shellLiteral.
    const quoted = typeof command === "string" ? / '((?:[^']|'"'"')*)'$/.exec(command) : null;
    return quoted ? quoted[1].replaceAll(`'"'"'`, "'") : null;
  } catch {
    return null;
  }
}

/** True when another instance, whose hook script still exists, owns the profile. */
async function ownedByLiveInstance(profilePath: string, hookScriptPath: string): Promise<boolean> {
  const owner = await profileHookScript(profilePath);
  if (owner === null || owner === hookScriptPath) return false;
  return fs.access(owner).then(() => true, () => false);
}

export interface CodexIntegrationOptions {
  userData: string;
  codexHome?: string;
  executablePath?: string;
  /** A test or exploration instance (`MULTI_CLI_WORK_USER_DATA`), not the user's installed app. */
  isolated?: boolean;
}

export interface CodexIntegration {
  profileName: string;
  profilePath: string;
  hookScriptPath: string;
}

/**
 * Installs a profile layer so only app-launched Codex sessions run the ownership hook.
 *
 * The profile lives in the user's Codex home, which an isolated instance shares unless it sets CODEX_HOME.
 * Such an instance must not repoint a live app's hooks at its own temporary folder: once that folder is
 * gone, every Codex hook in the installed app fails until the app restarts. Leaving the profile alone is
 * enough, because the hook script takes its target folders from each session's environment.
 */
export async function ensureCodexIntegration(options: CodexIntegrationOptions): Promise<CodexIntegration> {
  const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
  const executablePath = options.executablePath ?? process.execPath;
  const integrationDir = path.join(options.userData, "provider-hooks");
  const hookScriptPath = path.join(integrationDir, "codex-session-start.cjs");
  const windowsHookRunnerPath = path.join(integrationDir, "codex-session-start.cmd");
  const profilePath = path.join(codexHome, `${CODEX_APP_PROFILE}.config.toml`);
  await fs.mkdir(integrationDir, { recursive: true });
  await fs.mkdir(codexHome, { recursive: true });
  await fs.writeFile(hookScriptPath, HOOK_SCRIPT, "utf8");
  await fs.writeFile(windowsHookRunnerPath, windowsHookRunner(executablePath, hookScriptPath), "utf8");

  const integration = { profileName: CODEX_APP_PROFILE, profilePath, hookScriptPath };
  const isolated = options.isolated ?? Boolean(process.env.MULTI_CLI_WORK_USER_DATA);
  if (isolated && (await ownedByLiveInstance(profilePath, hookScriptPath))) return integration;

  const command = `ELECTRON_RUN_AS_NODE=1 ${shellLiteral(executablePath)} ${shellLiteral(hookScriptPath)}`;
  const commandWindows = `cmd.exe /d /s /c ""${windowsHookRunnerPath.replaceAll("%", "%%")}""`;
  const trustState = await readHookTrustState(profilePath);
  const hook = (event: string, matcher = "") => `[[hooks.${event}]]\n${matcher}\n[[hooks.${event}.hooks]]\ntype = "command"\ncommand = ${tomlString(command)}\ncommand_windows = ${tomlString(commandWindows)}\ntimeout = ${event === "Interrupt" ? 3 : 5}\n`;
  const profile = `[features]\nhooks = true\n\n${hook("SessionStart", 'matcher = "^(startup|resume)$"')}\n${hook("UserPromptSubmit")}\n${hook("PreToolUse")}\n${hook("PermissionRequest")}\n${hook("PostToolUse")}\n${hook("Stop")}\n${hook("Interrupt")}\n${trustState}`;
  await fs.writeFile(profilePath, profile, "utf8");
  return integration;
}
