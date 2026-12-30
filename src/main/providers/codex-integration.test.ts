// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { CODEX_APP_PROFILE, ensureCodexIntegration } from "./codex-integration";
import { startProviderStatusWatcher, type ProviderStatusEvent } from "./provider-status";

const roots: string[] = [];

describe("ensureCodexIntegration", () => {
  it("preserves SessionStart when the first tool replaces the latest snapshot before observation", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const statusDir = path.join(root, "status");
    const result = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    for (const event of ["SessionStart", "PreToolUse"]) {
      const child = promisify(execFile)(process.execPath, [result.hookScriptPath], { env: {
        ...process.env, MULTI_CLI_WORK_SESSION_ID: "shell-1", MULTI_CLI_WORK_STATUS_DIR: statusDir, MULTI_CLI_WORK_GENERATION: "generation-1", MULTI_CLI_WORK_PROJECT_BRIEF: "",
      } });
      child.child.stdin?.end(JSON.stringify({ hook_event_name: event, session_id: "codex-1", model: "probe", tool_name: "Bash" }));
      await child;
    }
    const events: ProviderStatusEvent[] = [];
    const watcher = await startProviderStatusWatcher(statusDir, (event) => events.push(event));
    try {
      await expect.poll(() => events.map((event) => event.event)).toEqual(["SessionStart", "PreToolUse"]);
    } finally { watcher.close(); }
  });
  afterEach(async () => Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))));

  const runTurnHook = async (hookScriptPath: string, turnDir: string, payload: Record<string, unknown>) => {
    // Drop the live app's MULTI_CLI_WORK_* variables so the hook cannot write into its real directories.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_")));
    const child = promisify(execFile)(process.execPath, [hookScriptPath], { env: {
      ...inherited, MULTI_CLI_WORK_SESSION_ID: "s-1", MULTI_CLI_WORK_GENERATION: "g-1", MULTI_CLI_WORK_TURN_DIR: turnDir,
      MULTI_CLI_WORK_STATUS_DIR: path.join(path.dirname(turnDir), "status"),
    } });
    child.child.stdin?.end(JSON.stringify(payload));
    return (await child).stdout;
  };
  const readTurn = async (turnDir: string, kind: "prompt" | "reply") =>
    JSON.parse(await fs.readFile(path.join(turnDir, `s-1.${kind}.json`), "utf8")) as Record<string, unknown>;

  it("records Codex prompt, reply and interrupt with turn_id and conversation id", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const turnDir = path.join(root, "turns");
    const { hookScriptPath } = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    await runTurnHook(hookScriptPath, turnDir, { hook_event_name: "UserPromptSubmit", session_id: "codex-c1", turn_id: "t-1", prompt: "코덱스 요청" });
    const prompt = await readTurn(turnDir, "prompt");
    expect(prompt).toMatchObject({
      sessionId: "s-1", provider: "codex", providerConversationId: "codex-c1", generation: "g-1", turnKey: "t-1", prompt: "코덱스 요청", truncated: false,
    });
    expect(prompt.at).toMatch(/Z$/);
    await runTurnHook(hookScriptPath, turnDir, { hook_event_name: "Stop", session_id: "codex-c1", turn_id: "t-1", last_assistant_message: "완료" });
    expect(await readTurn(turnDir, "reply")).toMatchObject({ provider: "codex", event: "Stop", message: "완료", turnKey: "t-1", truncated: false });
    await runTurnHook(hookScriptPath, turnDir, { hook_event_name: "Interrupt", session_id: "codex-c1", turn_id: "t-2" });
    expect(await readTurn(turnDir, "reply")).toMatchObject({ event: "Interrupt", message: null, turnKey: "t-2", truncated: false });
  });

  it("writes message null for a null last_assistant_message and still prints {} on Stop", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const turnDir = path.join(root, "turns");
    const { hookScriptPath } = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    const stdout = await runTurnHook(hookScriptPath, turnDir, { hook_event_name: "Stop", session_id: "codex-c1", last_assistant_message: null });
    expect(stdout).toBe("{}");
    expect(await readTurn(turnDir, "reply")).toMatchObject({ event: "Stop", message: null, turnKey: null, truncated: false });
  });

  it("truncates a Codex prompt without splitting a surrogate pair", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const turnDir = path.join(root, "turns");
    const { hookScriptPath } = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    await runTurnHook(hookScriptPath, turnDir, { hook_event_name: "UserPromptSubmit", session_id: "codex-c1", turn_id: "t-1", prompt: "a".repeat(3999) + "😀" });
    expect(await readTurn(turnDir, "prompt")).toMatchObject({ prompt: "a".repeat(3999), truncated: true });
  });

  it("prints {} on Stop and writes no turn file when the turn directory cannot be written", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const blocker = path.join(root, "blocker");
    await fs.writeFile(blocker, "not a directory", "utf8");
    const turnDir = path.join(blocker, "turns");
    const { hookScriptPath } = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    const stdout = await runTurnHook(hookScriptPath, turnDir, { hook_event_name: "Stop", session_id: "codex-c1", turn_id: "t-1", last_assistant_message: "완료" });
    expect(stdout).toBe("{}");
    await expect(fs.stat(turnDir)).rejects.toThrow();
  });

  it("reports the owning terminal generation and Codex working directory from a real hook invocation", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const result = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    const child = promisify(execFile)(process.execPath, [result.hookScriptPath], { env: {
      ...process.env, MULTI_CLI_WORK_SESSION_ID: "shell-1", MULTI_CLI_WORK_STATUS_DIR: root, MULTI_CLI_WORK_GENERATION: "generation-1",
    } });
    child.child.stdin?.end(JSON.stringify({ hook_event_name: "SessionStart", session_id: "codex-1", cwd: root, transcript_path: path.join(root, "rollout.jsonl") }));
    await child;
    expect(JSON.parse(await fs.readFile(path.join(root, "shell-1.json"), "utf8"))).toMatchObject({
      provider: "codex", generation: "generation-1", cwd: root, providerConversationId: "codex-1",
    });
  });

  it("reports prompt and stop events without re-emitting the project brief", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const result = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    const profile = await fs.readFile(result.profilePath, "utf8");
    expect(profile).toContain("[[hooks.UserPromptSubmit]]");
    expect(profile).toContain("[[hooks.PreToolUse]]");
    expect(profile).toContain("[[hooks.PermissionRequest]]");
    expect(profile).toContain("[[hooks.PostToolUse]]");
    expect(profile).toContain("[[hooks.Stop]]");
    for (const [event, status] of [["UserPromptSubmit", "working"], ["Stop", "awaiting-input"]] as const) {
      const child = promisify(execFile)(process.execPath, [result.hookScriptPath], { env: {
        ...process.env, MULTI_CLI_WORK_SESSION_ID: "shell-1", MULTI_CLI_WORK_STATUS_DIR: root, MULTI_CLI_WORK_GENERATION: "generation-1",
      } });
      child.child.stdin?.end(JSON.stringify({ hook_event_name: event, session_id: "codex-1", cwd: root }));
      expect((await child).stdout).toBe(event === "Stop" ? "{}" : "");
      expect(JSON.parse(await fs.readFile(path.join(root, "shell-1.json"), "utf8"))).toMatchObject({ event, status, providerConversationId: "codex-1", generation: "generation-1" });
    }
  });

  it("reports Codex PermissionRequest with awaiting-approval status, sanitized summary, and truncation flag", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const result = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    const run = async (payload: Record<string, unknown>) => {
      const child = promisify(execFile)(process.execPath, [result.hookScriptPath], { env: {
        ...process.env, MULTI_CLI_WORK_SESSION_ID: "shell-1", MULTI_CLI_WORK_STATUS_DIR: root, MULTI_CLI_WORK_GENERATION: "generation-1",
      } });
      child.child.stdin?.end(JSON.stringify(payload));
      expect((await child).stdout).toBe("");
      return JSON.parse(await fs.readFile(path.join(root, "shell-1.json"), "utf8")) as Record<string, unknown>;
    };

    const short = await run({
      hook_event_name: "PermissionRequest",
      session_id: "codex-1",
      cwd: root,
      tool_name: "Bash",
      tool_input: { command: "echo hi\n\u202enext" },
    });
    expect(short).toMatchObject({
      status: "awaiting-approval",
      event: "PermissionRequest",
      provider: "codex",
      toolName: "Bash",
      pendingSummary: "echo hi  next",
    });
    expect(short.pendingTruncated).toBeUndefined();

    const long = await run({
      hook_event_name: "PermissionRequest",
      session_id: "codex-1",
      cwd: root,
      tool_name: "Bash",
      tool_input: { command: "x".repeat(600) },
    });
    expect(long).toMatchObject({
      status: "awaiting-approval",
      pendingSummary: "x".repeat(500),
      pendingTruncated: true,
    });
  });

  it("hands Codex the work-project brief as SessionStart context, ASCII-escaped, and still reports status", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const result = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    const briefPath = path.join(root, "brief.md");
    await fs.writeFile(briefPath, "# 업무 프로젝트: 테스트\n\n## 레포 최신화 (세션 시작 시점)\n\n레포 1개 중 1개 최신화 🚀\n", "utf8");
    const run = async (env: Record<string, string>) => {
      // The test runner may itself live in an mcw session that carries a brief of its own.
      const child = promisify(execFile)(process.execPath, [result.hookScriptPath], {
        env: { ...process.env, MULTI_CLI_WORK_PROJECT_BRIEF: "", ...env },
      });
      child.child.stdin?.end(JSON.stringify({ hook_event_name: "SessionStart", session_id: "codex-1", cwd: root }));
      return (await child).stdout;
    };

    const stdout = await run({ MULTI_CLI_WORK_SESSION_ID: "shell-1", MULTI_CLI_WORK_STATUS_DIR: root, MULTI_CLI_WORK_PROJECT_BRIEF: briefPath });
    expect(stdout).toMatch(/^[\x20-\x7e]*$/);
    const output = JSON.parse(stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(output.hookSpecificOutput.additionalContext).toBe(await fs.readFile(briefPath, "utf8"));
    expect(JSON.parse(await fs.readFile(path.join(root, "shell-1.json"), "utf8"))).toMatchObject({ provider: "codex" });

    // A folder outside any work project gets no brief, and the hook then prints nothing at all.
    expect(await run({ MULTI_CLI_WORK_SESSION_ID: "shell-2", MULTI_CLI_WORK_STATUS_DIR: root })).toBe("");
    await fs.writeFile(briefPath, "  \n", "utf8");
    expect(await run({ MULTI_CLI_WORK_PROJECT_BRIEF: briefPath })).toBe("");
  });

  it("hands Codex the peer digest once when a turn starts, and together with the brief at SessionStart", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const result = await ensureCodexIntegration({ userData: root, codexHome: path.join(root, "codex") });
    const digestDir = path.join(root, "peer-digests");
    await fs.mkdir(digestDir);
    const digestPath = path.join(digestDir, "shell-1.md");
    const briefPath = path.join(root, "brief.md");
    await fs.writeFile(briefPath, "# 업무 프로젝트: 테스트\n", "utf8");
    const run = async (eventName: string, env: Record<string, string> = {}) => {
      const child = promisify(execFile)(process.execPath, [result.hookScriptPath], {
        env: {
          ...process.env,
          MULTI_CLI_WORK_PROJECT_BRIEF: "",
          MULTI_CLI_WORK_TURN_DIR: "",
          MULTI_CLI_WORK_SESSION_ID: "shell-1",
          MULTI_CLI_WORK_STATUS_DIR: root,
          MULTI_CLI_WORK_PEER_DIGEST_DIR: digestDir,
          ...env,
        },
      });
      child.child.stdin?.end(JSON.stringify({ hook_event_name: eventName, session_id: "codex-1", cwd: root, prompt: "안녕" }));
      return (await child).stdout;
    };

    await fs.writeFile(digestPath, "[MCW 동료 현황]\n- 빌더 (claude, 작업 중)\n", "utf8");
    const first = await run("UserPromptSubmit");
    expect(first).toMatch(/^[\x20-\x7e]*$/);
    expect(JSON.parse(first)).toEqual({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "[MCW 동료 현황]\n- 빌더 (claude, 작업 중)\n" },
    });
    // Taken: the next turn hears nothing until the app writes a new digest.
    expect(await fs.readdir(digestDir)).toEqual([]);
    expect(await run("UserPromptSubmit")).toBe("");

    await fs.writeFile(digestPath, "[MCW 동료 현황]\n", "utf8");
    const start = JSON.parse(await run("SessionStart", { MULTI_CLI_WORK_PROJECT_BRIEF: briefPath }));
    expect(start.hookSpecificOutput).toEqual({
      hookEventName: "SessionStart",
      additionalContext: "# 업무 프로젝트: 테스트\n\n\n[MCW 동료 현황]\n",
    });
    // Other events leave the digest for the turn that will read it.
    await fs.writeFile(digestPath, "[MCW 동료 현황]\n", "utf8");
    await run("PreToolUse");
    expect(await fs.readdir(digestDir)).toEqual(["shell-1.md"]);
  });

  it("writes an app-owned SessionStart profile without bypassing hook trust", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const result = await ensureCodexIntegration({
      userData: path.join(root, "user data"),
      codexHome: path.join(root, ".codex"),
      executablePath: "C:\\Program Files\\Multi CLI Work\\Multi CLI Work.exe",
    });

    expect(result.profileName).toBe(CODEX_APP_PROFILE);
    const profile = await fs.readFile(result.profilePath, "utf8");
    expect(profile).toContain("[[hooks.SessionStart]]");
    expect(profile).toContain('matcher = "^(startup|resume)$"');
    expect(profile).toContain("command_windows");
    expect(profile).toContain("cmd.exe /d /s /c");
    expect(profile).not.toContain("bypass-hook-trust");
    const script = await fs.readFile(result.hookScriptPath, "utf8");
    expect(script).toContain("providerConversationId");
    expect(script).toContain("transcriptPath");

    const windowsRunnerPath = path.join(root, "user data", "provider-hooks", "codex-session-start.cmd");
    const windowsRunner = await fs.readFile(windowsRunnerPath, "utf8");
    expect(windowsRunner).toContain("@echo off");
    expect(windowsRunner).toContain('set "ELECTRON_RUN_AS_NODE=1"');
    expect(windowsRunner).toContain('"C:\\Program Files\\Multi CLI Work\\Multi CLI Work.exe"');
    expect(windowsRunner).toContain(`"${result.hookScriptPath}"`);
  });

  it("keeps an isolated instance from taking over the profile of a live installed app", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const codexHome = path.join(root, "codex");
    const installed = await ensureCodexIntegration({ userData: path.join(root, "installed, it's"), codexHome, isolated: false });
    const before = await fs.readFile(installed.profilePath, "utf8");
    const test = await ensureCodexIntegration({ userData: path.join(root, "test"), codexHome, isolated: true });
    expect(await fs.readFile(installed.profilePath, "utf8")).toBe(before);
    // The isolated instance still gets its own hook files and a usable profile name.
    await expect(fs.access(test.hookScriptPath)).resolves.toBeUndefined();
    expect(test.profileName).toBe(CODEX_APP_PROFILE);
  });

  it("lets an isolated instance write the profile when none is live, and the installed app always reclaim it", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const codexHome = path.join(root, "codex");
    const profileOf = async (userData: string, isolated: boolean) =>
      fs.readFile((await ensureCodexIntegration({ userData: path.join(root, userData), codexHome, isolated })).profilePath, "utf8");
    expect(await profileOf("test-1", true)).toContain("test-1");
    expect(await profileOf("test-1", true)).toContain("test-1");
    // A finished test run leaves a profile whose hook script is gone: it is dead, not live.
    await fs.rm(path.join(root, "test-1"), { recursive: true });
    expect(await profileOf("test-2", true)).toContain("test-2");
    const reclaimed = await profileOf("installed", false);
    expect(reclaimed).toContain("installed");
    expect(reclaimed).not.toContain("test-2");
  });

  it("preserves Codex hook trust when refreshing an unchanged profile", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-codex-hook-"));
    roots.push(root);
    const options = {
      userData: path.join(root, "user data"),
      codexHome: path.join(root, ".codex"),
      executablePath: "C:\\Program Files\\Multi CLI Work\\Multi CLI Work.exe",
    };
    const result = await ensureCodexIntegration(options);
    const trustState =
      '\n[hooks.state]\n\n[hooks.state.\'C:\\Users\\PC\\.codex\\multi-cli-work.config.toml:session_start:0:0\']\n' +
      'trusted_hash = "sha256:test"\n';
    await fs.appendFile(result.profilePath, trustState, "utf8");

    await ensureCodexIntegration(options);

    expect(await fs.readFile(result.profilePath, "utf8")).toContain(trustState);
  });
});
