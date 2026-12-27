// @vitest-environment node

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildClaudeSettings,
  CLAUDE_STATUS_HOOK,
  CLAUDE_STATUS_HOOK_PYTHON,
  ensureClaudeIntegration,
  LINEAR_RECORD_REMINDER,
  writeClaudeSettings,
} from "./claude-integration";
import { LINEAR_RECORD_MARKER } from "../linear/linear-brief";

const execFileAsync = promisify(execFile);

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("Claude app-owned integration", () => {
  it("records child activity without changing its parent's status", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-claude-activity-")); roots.push(root);
    const integration = await ensureClaudeIntegration(root, process.platform);
    const activityDir = path.join(root, "events");
    const child = execFileAsync(process.platform === "win32" ? "powershell.exe" : "python3",
      process.platform === "win32" ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", integration.hookPath] : [integration.hookPath],
      { env: { ...process.env, MULTI_CLI_WORK_SESSION_ID: "parent", MULTI_CLI_WORK_STATUS_DIR: integration.statusDir, MULTI_CLI_WORK_ACTIVITY_DIR: activityDir, MULTI_CLI_WORK_GENERATION: "generation" } });
    child.child.stdin?.end(JSON.stringify({ hook_event_name: "SubagentStop", agent_id: "child", agent_type: "Explore", session_id: "parent-conversation", tool_input: { secret: "never store" } }));
    await child;
    const files = await fs.readdir(activityDir); expect(files).toHaveLength(1);
    const activity = await fs.readFile(path.join(activityDir, files[0]), "utf8");
    expect(JSON.parse(activity)).toMatchObject({ sessionId: "parent", agentId: "child", agentType: "Explore", event: "SubagentStop" });
    expect(activity).not.toContain("never store");
    await expect(fs.stat(path.join(integration.statusDir, "parent.json"))).rejects.toThrow();
  });
  it("registers state hooks without changing user settings", () => {
    const settings = buildClaudeSettings("C:\\App Data\\hooks\\claude-status.ps1", "win32");

    expect(Object.keys(settings.hooks)).toEqual([
      "SessionStart",
      "SessionEnd",
      "UserPromptSubmit",
      "PreToolUse",
      "PermissionRequest",
      "PostToolUse",
      "PostToolUseFailure",
      "Notification",
      "Stop",
      "StopFailure",
      "SubagentStart", "SubagentStop", "PreCompact", "PostCompact", "PostModelSwitch", "TaskCreated", "TaskCompleted",
    ]);
    expect(settings.hooks.PermissionRequest[0].hooks[0]).toEqual({
      type: "command",
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        "C:\\App Data\\hooks\\claude-status.ps1",
      ],
      timeout: 10,
    });
  });

  it("maps elicitation dialogs to awaiting-input", () => {
    expect(CLAUDE_STATUS_HOOK).toContain("elicitation_dialog");
  });

  it("uses the Python 3 hook on Linux", () => {
    const settings = buildClaudeSettings("/tmp/claude-status.py", "linux");
    expect(settings.hooks.Stop[0].hooks[0]).toEqual({
      type: "command",
      command: "python3",
      args: ["/tmp/claude-status.py"],
      timeout: 10,
    });
    expect(CLAUDE_STATUS_HOOK_PYTHON).toContain("os.replace(temporary, target)");
  });

  it("writes the settings overlay and hook script beneath app userData", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-claude-"));
    roots.push(root);

    const integration = await ensureClaudeIntegration(root, "win32");

    expect(integration.settingsPath).toBe(path.join(root, "claude-settings.json"));
    expect(JSON.parse(await fs.readFile(integration.settingsPath, "utf8"))).toEqual(
      buildClaudeSettings(integration.hookPath, "win32"),
    );
    expect(await fs.readFile(integration.hookPath, "utf8")).toContain("MULTI_CLI_WORK_SESSION_ID");
  });

  it("carries Claude Code's theme only when the app follows its own theme", async () => {
    expect(buildClaudeSettings("/tmp/claude-status.py", "linux")).not.toHaveProperty("theme");
    expect(buildClaudeSettings("/tmp/claude-status.py", "linux", "light-daltonized")).toMatchObject({ theme: "light-daltonized" });

    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-claude-theme-"));
    roots.push(root);
    const integration = await ensureClaudeIntegration(root, "win32");
    await writeClaudeSettings(integration, "win32", "light");
    expect(JSON.parse(await fs.readFile(integration.settingsPath, "utf8"))).toEqual(
      buildClaudeSettings(integration.hookPath, "win32", "light"),
    );
    await writeClaudeSettings(integration, "win32", null);
    expect(JSON.parse(await fs.readFile(integration.settingsPath, "utf8"))).not.toHaveProperty("theme");
  });

  it("treats a failed turn as waiting for input instead of a terminal process error", () => {
    expect(CLAUDE_STATUS_HOOK).toContain('"StopFailure" { "awaiting-input"; break }');
    expect(CLAUDE_STATUS_HOOK).not.toContain('"StopFailure" { "error"; break }');
  });

  it("hands the work-project brief to Claude on SessionStart in both hook scripts", () => {
    for (const script of [CLAUDE_STATUS_HOOK, CLAUDE_STATUS_HOOK_PYTHON]) {
      expect(script).toContain("MULTI_CLI_WORK_PROJECT_BRIEF");
      expect(script).toContain("additionalContext");
      expect(script).toContain("SessionStart");
    }
  });

  it("emits additionalContext JSON on stdout when the hook runs a SessionStart with a brief", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-claude-hook-"));
    roots.push(root);
    const integration = await ensureClaudeIntegration(root, process.platform);
    const briefPath = path.join(root, "brief.md");
    await fs.writeFile(briefPath, "# 업무 프로젝트: 테스트\n- 구분: 연구개발\n", "utf8");
    const statusDir = path.join(root, "status");

    const command = process.platform === "win32" ? "powershell.exe" : "python3";
    const args =
      process.platform === "win32"
        ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", integration.hookPath]
        : [integration.hookPath];
    const child = execFileAsync(command, args, {
      env: {
        ...process.env,
        MULTI_CLI_WORK_SESSION_ID: "session-brief-test",
        MULTI_CLI_WORK_STATUS_DIR: statusDir,
        MULTI_CLI_WORK_PROJECT_BRIEF: briefPath,
        MULTI_CLI_WORK_GENERATION: "generation-1",
      },
    });
    child.child.stdin?.end(JSON.stringify({ hook_event_name: "SessionStart", session_id: "claude-1", cwd: root, transcript_path: path.join(root, "claude.jsonl") }));
    const { stdout } = await child;

    const output = JSON.parse(stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(output.hookSpecificOutput.additionalContext).toContain("업무 프로젝트: 테스트");
    // The status file write must keep working alongside the context output.
    const status = JSON.parse(await fs.readFile(path.join(statusDir, "session-brief-test.json"), "utf8"));
    expect(status).toMatchObject({ sessionId: "session-brief-test", status: "idle", event: "SessionStart" });
    expect(status).toMatchObject({ provider: "claude", generation: "generation-1", cwd: root, providerConversationId: "claude-1", transcriptPath: path.join(root, "claude.jsonl") });
  }, 20_000);

  it("leaves no temp file behind when many hooks race for the same status file", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-claude-race-"));
    roots.push(root);
    const integration = await ensureClaudeIntegration(root, process.platform);
    const statusDir = path.join(root, "status");
    const command = process.platform === "win32" ? "powershell.exe" : "python3";
    const args =
      process.platform === "win32"
        ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", integration.hookPath]
        : [integration.hookPath];
    const runHook = () => {
      const child = execFileAsync(command, args, {
        env: { ...process.env, MULTI_CLI_WORK_SESSION_ID: "session-race", MULTI_CLI_WORK_STATUS_DIR: statusDir },
      });
      child.child.stdin?.end(JSON.stringify({ hook_event_name: "PreToolUse", session_id: "claude-race", cwd: root }));
      return child;
    };
    // Claude fires PreToolUse/PostToolUse for parallel tool calls at once — the same target, raced.
    for (let round = 0; round < 3; round += 1) await Promise.all(Array.from({ length: 8 }, runHook));

    const entries = await fs.readdir(statusDir);
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(entries).toContain("session-race.json");
  }, 120_000);

  it("writes an executable Python hook on Linux", async () => {
    const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-claude-linux-"));
    roots.push(root);
    const integration = await ensureClaudeIntegration(root, "linux");
    expect(integration.hookPath).toMatch(/claude-status\.py$/);
    if (process.platform !== "win32") expect((await fs.stat(integration.hookPath)).mode & 0o111).not.toBe(0);
  });

  describe("Linear record reminder at Stop", () => {
    const hookCommand = () => (process.platform === "win32" ? "powershell.exe" : "python3");
    const hookArgs = (hookPath: string) =>
      process.platform === "win32" ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", hookPath] : [hookPath];
    const git = (cwd: string, ...args: string[]) =>
      execFileAsync("git", ["-c", "user.email=test@example.com", "-c", "user.name=test", ...args], { cwd });

    async function fixture(options: { marker?: boolean; gitRepo?: boolean } = {}) {
      // os.tmpdir(), not $TEMP: Linux runners leave TEMP unset, which would put the fixture inside the checkout.
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-claude-linear-"));
      roots.push(root);
      const integration = await ensureClaudeIntegration(root, process.platform);
      const repo = path.join(root, "repo");
      await fs.mkdir(repo);
      if (options.gitRepo !== false) {
        await git(repo, "init", "-q");
        await git(repo, "commit", "--allow-empty", "-q", "-m", "one");
      }
      const briefPath = path.join(root, "brief.md");
      await fs.writeFile(briefPath, `## Linear 맥락 (PRJ-0017 x)
${options.marker === false ? "" : LINEAR_RECORD_MARKER}
`, "utf8");
      const stateDir = path.join(root, "session-linear");
      const run = async (input: Record<string, unknown>, extraEnv: Record<string, string> = {}) => {
        const child = execFileAsync(hookCommand(), hookArgs(integration.hookPath), {
          env: {
            ...process.env,
            MULTI_CLI_WORK_SESSION_ID: "session-linear",
            MULTI_CLI_WORK_STATUS_DIR: path.join(root, "status"),
            MULTI_CLI_WORK_PROJECT_BRIEF: briefPath,
            MULTI_CLI_WORK_LINEAR_STATE_DIR: stateDir,
            // Never let git climb out of the fixture into whatever repository holds the temp folder.
            GIT_CEILING_DIRECTORIES: root,
            ...extraEnv,
          },
        });
        child.child.stdin?.end(JSON.stringify({ session_id: "claude-1", cwd: repo, ...input }));
        return (await child).stdout;
      };
      return { repo, stateDir, run };
    }

    /** One shell tool call as Claude reports it: PreToolUse, the command itself, PostToolUse. */
    async function shellTool(
      run: (input: Record<string, unknown>) => Promise<string>,
      options: { tool?: string; command?: string; between?: () => Promise<unknown> } = {},
    ) {
      const call = { tool_name: options.tool ?? "Bash", tool_input: { command: options.command ?? "git add -A && git commit -m two" } };
      await run({ hook_event_name: "PreToolUse", ...call });
      await options.between?.();
      await run({ hook_event_name: "PostToolUse", ...call });
    }

    it("stays silent at Stop when this session committed nothing", async () => {
      const { run } = await fixture();
      await run({ hook_event_name: "SessionStart" });
      await expect(run({ hook_event_name: "Stop" })).resolves.toBe("");
    }, 30_000);

    it("reminds once after this session commits through a shell tool", async () => {
      const { repo, run } = await fixture();
      await run({ hook_event_name: "SessionStart" });
      await shellTool(run, { between: () => git(repo, "commit", "--allow-empty", "-q", "-m", "two") });
      expect(JSON.parse(await run({ hook_event_name: "Stop" }))).toEqual({ decision: "block", reason: LINEAR_RECORD_REMINDER });
      await expect(run({ hook_event_name: "Stop" })).resolves.toBe("");
      // The PowerShell tool counts the same as Bash.
      await shellTool(run, { tool: "PowerShell", command: "git commit -q -m three", between: () => git(repo, "commit", "--allow-empty", "-q", "-m", "three") });
      expect(JSON.parse(await run({ hook_event_name: "Stop" }))).toMatchObject({ decision: "block" });
    }, 40_000);

    it("does not remind when HEAD moved without this session committing", async () => {
      // Another session sharing the working tree, a pull or a checkout moves HEAD too.
      const { repo, run } = await fixture();
      await run({ hook_event_name: "SessionStart" });
      await git(repo, "commit", "--allow-empty", "-q", "-m", "someone else");
      await shellTool(run, { command: "git status" });
      await expect(run({ hook_event_name: "Stop" })).resolves.toBe("");
    }, 30_000);

    it("ignores a commit command that did not move HEAD, even after someone else committed", async () => {
      const { repo, run } = await fixture();
      await run({ hook_event_name: "SessionStart" });
      await git(repo, "commit", "--allow-empty", "-q", "-m", "someone else");
      await shellTool(run, { command: "git commit -m nothing-staged" });
      await expect(run({ hook_event_name: "Stop" })).resolves.toBe("");
    }, 30_000);

    it("respects stop_hook_active and keeps the reminder for the next Stop", async () => {
      const { repo, run } = await fixture();
      await run({ hook_event_name: "SessionStart" });
      await shellTool(run, { between: () => git(repo, "commit", "--allow-empty", "-q", "-m", "two") });
      await expect(run({ hook_event_name: "Stop", stop_hook_active: true })).resolves.toBe("");
      expect(JSON.parse(await run({ hook_event_name: "Stop" }))).toMatchObject({ decision: "block" });
    }, 30_000);

    it("ignores sessions whose brief has no marker", async () => {
      const { repo, stateDir, run } = await fixture({ marker: false });
      await run({ hook_event_name: "SessionStart" });
      await shellTool(run, { between: () => git(repo, "commit", "--allow-empty", "-q", "-m", "two") });
      await expect(run({ hook_event_name: "Stop" })).resolves.toBe("");
      await expect(fs.readdir(stateDir)).rejects.toThrow();
    }, 30_000);

    it("stays silent outside a git repository", async () => {
      const { stateDir, run } = await fixture({ gitRepo: false });
      await run({ hook_event_name: "SessionStart" });
      await shellTool(run);
      await expect(run({ hook_event_name: "Stop" })).resolves.toBe("");
      await expect(fs.readdir(stateDir)).rejects.toThrow();
    }, 30_000);

    it("keeps the Linear Stop block output identical with turn records on", async () => {
      const stops: string[] = [];
      const replyFiles: string[][] = [];
      for (const withTurnDir of [false, true]) {
        const { repo, run } = await fixture();
        const turnDir = path.join(path.dirname(repo), "turns");
        const extraEnv: Record<string, string> = withTurnDir ? { MULTI_CLI_WORK_TURN_DIR: turnDir } : { MULTI_CLI_WORK_TURN_DIR: "" };
        await run({ hook_event_name: "SessionStart" }, extraEnv);
        await shellTool((input) => run(input, extraEnv), { between: () => git(repo, "commit", "--allow-empty", "-q", "-m", "two") });
        stops.push(await run({ hook_event_name: "Stop", last_assistant_message: "done" }, extraEnv));
        replyFiles.push(await fs.readdir(turnDir).catch(() => []));
      }
      expect(JSON.parse(stops[0])).toEqual({ decision: "block", reason: LINEAR_RECORD_REMINDER });
      expect(stops[1]).toBe(stops[0]);
      expect(replyFiles).toEqual([[], ["session-linear.reply.json"]]);
    }, 60_000);

    it("keeps the PowerShell hook pure ASCII", () => {
      expect(CLAUDE_STATUS_HOOK).not.toMatch(/[^\x00-\x7F]/);
    });
  });

  describe("permission request summary", () => {
    async function statusOf(payload: Record<string, unknown>) {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-claude-pending-"));
      roots.push(root);
      const integration = await ensureClaudeIntegration(root, process.platform);
      const env: Record<string, string | undefined> = {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_"))),
        MULTI_CLI_WORK_SESSION_ID: "s-1",
        MULTI_CLI_WORK_STATUS_DIR: integration.statusDir,
      };
      const child = execFileAsync(process.platform === "win32" ? "powershell.exe" : "python3",
        process.platform === "win32" ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", integration.hookPath] : [integration.hookPath], { env });
      child.child.stdin?.end(JSON.stringify(payload));
      await child;
      return JSON.parse(await fs.readFile(path.join(integration.statusDir, "s-1.json"), "utf8"));
    }

    it("records the tool and a one-line summary of what it asks to run", async () => {
      const status = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "echo 한글 😀\nsecond", description: "say hi" } });
      expect(status).toMatchObject({ status: "awaiting-approval", toolName: "Bash", pendingSummary: "echo 한글 😀 second" });
    }, 20_000);

    it("falls back through file_path and leaves the summary out when the input has none", async () => {
      expect(await statusOf({ hook_event_name: "PermissionRequest", tool_name: "Write", tool_input: { file_path: "C:\\x\\made.txt", content: "secret" } }))
        .toMatchObject({ toolName: "Write", pendingSummary: "C:\\x\\made.txt" });
      const bare = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "AskUserQuestion", tool_input: { questions: [] } });
      expect(bare.toolName).toBe("AskUserQuestion");
      expect(bare).not.toHaveProperty("pendingSummary");
    }, 40_000);

    it("cuts the summary at 500 code units without splitting a surrogate pair and says it was cut", async () => {
      const status = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: `${"a".repeat(499)}😀tail` } });
      expect(status.pendingSummary).toBe("a".repeat(499));
      expect(status.pendingTruncated).toBe(true);
      const whole = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "a".repeat(500) } });
      expect(whole).not.toHaveProperty("pendingTruncated");
    }, 40_000);

    it("blanks characters that reorder or hide text", async () => {
      const status = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "echo a\u202erm\u2028b\u0085c\u200bd" } });
      expect(status.pendingSummary).toBe("echo a rm b c d");
    }, 20_000);

    it("summarises notebook, search and skill requests", async () => {
      expect((await statusOf({ hook_event_name: "PermissionRequest", tool_name: "NotebookEdit", tool_input: { notebook_path: "a.ipynb", new_source: "x" } })).pendingSummary).toBe("a.ipynb");
      expect((await statusOf({ hook_event_name: "PermissionRequest", tool_name: "WebSearch", tool_input: { query: "claude hooks" } })).pendingSummary).toBe("claude hooks");
      expect((await statusOf({ hook_event_name: "PermissionRequest", tool_name: "Skill", tool_input: { skill: "pdf" } })).pendingSummary).toBe("pdf");
    }, 60_000);

    it("records a question dialog with its arrays intact", async () => {
      const questions = [{ question: "Pick a color", header: "Color", multiSelect: false, options: [{ label: "red", description: "r" }, { label: "blue", description: "b" }] }];
      const status = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "AskUserQuestion", tool_input: { questions } });
      expect(status.pendingQuestions).toEqual(questions);
      expect(status).not.toHaveProperty("pendingTruncated");
    }, 20_000);

    it("keeps four questions, cuts long labels and says when it dropped some", async () => {
      const question = (i: number) => ({ question: `Q${i}`, header: "H", multiSelect: true, options: [{ label: "x".repeat(310), description: "d" }, { label: "y", description: "" }] });
      const status = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "AskUserQuestion", tool_input: { questions: [1, 2, 3, 4, 5].map(question) } });
      expect(status.pendingQuestions).toHaveLength(4);
      expect(status.pendingQuestions[0].options[0].label).toBe("x".repeat(300));
      expect(status.pendingQuestions[0].multiSelect).toBe(true);
      expect(status.pendingTruncated).toBe(true);
    }, 20_000);

    it("keeps a long question whole, and says so when even that is cut", async () => {
      const ask = (question: string, description = "") => ({ hook_event_name: "PermissionRequest", tool_name: "AskUserQuestion", tool_input: { questions: [{ question, header: "H", multiSelect: false, options: [{ label: "a", description }] }] } });
      const whole = await statusOf(ask("가".repeat(2000), "나".repeat(1000)));
      expect(whole.pendingQuestions[0].question).toBe("가".repeat(2000));
      expect(whole.pendingQuestions[0].options[0].description).toBe("나".repeat(1000));
      expect(whole).not.toHaveProperty("pendingTruncated");
      const cut = await statusOf(ask("가".repeat(2001)));
      expect(cut.pendingQuestions[0].question).toHaveLength(2000);
      expect(cut.pendingTruncated).toBe(true);
    }, 40_000);

    it("leaves out a question dialog whose input is broken", async () => {
      const status = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "AskUserQuestion", tool_input: { questions: "nope" } });
      expect(status).not.toHaveProperty("pendingQuestions");
    }, 20_000);

    it("records the plan with its line breaks, and says when it was cut", async () => {
      const plan = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "ExitPlanMode", tool_input: { plan: "# 제목\r\n\n본문\u202e\t끝", planFilePath: "C:/x.md" } });
      expect(plan.pendingPlan).toBe("# 제목\n\n본문 \t끝");
      const long = await statusOf({ hook_event_name: "PermissionRequest", tool_name: "ExitPlanMode", tool_input: { plan: "a".repeat(12001) } });
      expect(long.pendingPlan).toHaveLength(12000);
      expect(long.pendingTruncated).toBe(true);
    }, 40_000);

    it("records the notification type", async () => {
      const status = await statusOf({ hook_event_name: "Notification", notification_type: "elicitation_dialog", message: "form" });
      expect(status).toMatchObject({ status: "awaiting-input", notificationType: "elicitation_dialog" });
    }, 20_000);

    it("adds nothing for other events", async () => {
      const status = await statusOf({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } });
      expect(status).not.toHaveProperty("pendingSummary");
      expect(status).not.toHaveProperty("toolName");
    }, 20_000);
  });

  describe("turn records", () => {
    const hookCommand = () => (process.platform === "win32" ? "powershell.exe" : "python3");
    const hookArgs = (hookPath: string) =>
      process.platform === "win32" ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", hookPath] : [hookPath];

    async function turnFixture(options: { turnDir?: string | null } = {}) {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-claude-turn-"));
      roots.push(root);
      const integration = await ensureClaudeIntegration(root, process.platform);
      const statusDir = path.join(root, "status");
      const turnDir = options.turnDir === undefined ? path.join(root, "turns") : options.turnDir;
      const run = async (payload: Record<string, unknown>) => {
        // Drop the live app's MULTI_CLI_WORK_* variables so the hook cannot write into its real directories.
        const env: Record<string, string | undefined> = {
          ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_"))),
          MULTI_CLI_WORK_SESSION_ID: "s-1",
          MULTI_CLI_WORK_GENERATION: "g-1",
          MULTI_CLI_WORK_STATUS_DIR: statusDir,
        };
        if (turnDir !== null) env.MULTI_CLI_WORK_TURN_DIR = turnDir;
        else delete env.MULTI_CLI_WORK_TURN_DIR;
        const child = execFileAsync(hookCommand(), hookArgs(integration.hookPath), { env });
        child.child.stdin?.end(JSON.stringify(payload));
        return { stdout: (await child).stdout };
      };
      return { root, turnDir: turnDir ?? path.join(root, "turns"), statusDir, run };
    }

    it("records the prompt with its turn key and conversation id, keeping Korean and emoji", async () => {
      const { turnDir, run } = await turnFixture();
      await run({ hook_event_name: "UserPromptSubmit", session_id: "conv-1", prompt_id: "p-1", prompt: "한글 요청 🚀\n둘째 줄" });
      expect(JSON.parse(await fs.readFile(path.join(turnDir, "s-1.prompt.json"), "utf8"))).toEqual({
        sessionId: "s-1", provider: "claude", providerConversationId: "conv-1", generation: "g-1",
        turnKey: "p-1", at: expect.stringMatching(/Z$/), prompt: "한글 요청 🚀\n둘째 줄", truncated: false,
      });
      expect(await fs.readdir(turnDir)).toEqual(["s-1.prompt.json"]);
    }, 20_000);

    it("truncates at 4,000 / 12,000 code units without splitting a surrogate pair", async () => {
      const { turnDir, run } = await turnFixture();
      await run({ hook_event_name: "UserPromptSubmit", session_id: "conv-1", prompt_id: "p-1", prompt: `${"a".repeat(3999)}😀tail` });
      const prompt = JSON.parse(await fs.readFile(path.join(turnDir, "s-1.prompt.json"), "utf8"));
      expect(prompt.prompt).toBe("a".repeat(3999));
      expect(prompt.truncated).toBe(true);

      await run({ hook_event_name: "Stop", session_id: "conv-1", prompt_id: "p-1", last_assistant_message: "b".repeat(12001) });
      const reply = JSON.parse(await fs.readFile(path.join(turnDir, "s-1.reply.json"), "utf8"));
      expect(reply.message).toHaveLength(12000);
      expect(reply).toMatchObject({ truncated: true, event: "Stop", turnKey: "p-1" });
    }, 40_000);

    it("writes message null for a Stop without an assistant message and StopFailure as its own event", async () => {
      const { turnDir, run } = await turnFixture();
      const replyPath = path.join(turnDir, "s-1.reply.json");
      await run({ hook_event_name: "Stop" });
      expect(JSON.parse(await fs.readFile(replyPath, "utf8"))).toEqual({
        sessionId: "s-1", provider: "claude", providerConversationId: null, generation: "g-1",
        turnKey: null, at: expect.stringMatching(/Z$/), event: "Stop", message: null, truncated: false,
      });
      await run({ hook_event_name: "StopFailure", last_assistant_message: "x" });
      expect(JSON.parse(await fs.readFile(replyPath, "utf8"))).toMatchObject({ event: "StopFailure", message: "x" });
    }, 40_000);

    it("writes no turn file for subagent events, SessionEnd, or an unset turn directory", async () => {
      const { turnDir, run } = await turnFixture();
      await run({ hook_event_name: "UserPromptSubmit", agent_id: "child", prompt: "sub" });
      await expect(fs.readdir(turnDir)).rejects.toThrow();

      await run({ hook_event_name: "Stop", last_assistant_message: "final" });
      const replyPath = path.join(turnDir, "s-1.reply.json");
      const before = await fs.readFile(replyPath);
      await run({ hook_event_name: "SessionEnd" });
      expect((await fs.readFile(replyPath)).equals(before)).toBe(true);
      expect(await fs.readdir(turnDir)).toEqual(["s-1.reply.json"]);

      const unset = await turnFixture({ turnDir: null });
      await unset.run({ hook_event_name: "Stop", last_assistant_message: "final" });
      await expect(fs.readdir(unset.turnDir)).rejects.toThrow();
      expect(await fs.readdir(unset.root)).not.toContain("turns");
    }, 60_000);

    it("keeps the status file and exit code when the turn directory cannot be written", async () => {
      const blocker = await turnFixture();
      const filePath = path.join(blocker.root, "not-a-directory");
      await fs.writeFile(filePath, "x", "utf8");
      const { statusDir, run } = await turnFixture({ turnDir: filePath });
      await run({ hook_event_name: "UserPromptSubmit", session_id: "conv-1", prompt: "hello" });
      expect(JSON.parse(await fs.readFile(path.join(statusDir, "s-1.json"), "utf8"))).toMatchObject({
        sessionId: "s-1", status: "working", event: "UserPromptSubmit",
      });
    }, 40_000);
  });
});
