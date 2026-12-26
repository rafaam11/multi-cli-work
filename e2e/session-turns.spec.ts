import { _electron as electron, expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// This run may itself live inside Multi CLI Work, so drop every inherited MULTI_CLI_WORK_* variable
// before adding the overrides; otherwise the app and the hook would write into the real app's folders.
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_")),
) as Record<string, string>;

test("a hook-recorded prompt shows up on the home", async () => {
  test.setTimeout(90_000);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-turns-"));
  const userData = path.join(root, "user-data");
  const projectId = "22222222-2222-4222-8222-222222222222";
  const id = "turns-e2e-1";
  const now = new Date().toISOString();
  const turnDir = path.join(userData, "session-turns");
  await fs.mkdir(turnDir, { recursive: true });
  await fs.writeFile(path.join(root, "projects.json"), JSON.stringify({
    schemaVersion: 1, updatedAt: now, projects: {
      [projectId]: {
        id: projectId, rootPath: root, displayName: "Turns Test", sources: ["manual"],
        providerRefs: { claude: [], codex: [] }, status: null, memo: "", tracks: [],
        hidden: false, order: 0, createdAt: now, updatedAt: now,
      },
    },
  }));
  const view = { layoutId: "cols:1", slots: [id] };
  // A restored, exited shell session avoids launching any CLI.
  await fs.writeFile(path.join(userData, "state.json"), JSON.stringify({
    schemaVersion: 1, updatedAt: now, selectedProjectId: projectId, selectedSessionId: id,
    folderViews: { [projectId]: view }, workspace: view,
    sessions: {
      [id]: {
        id, projectId, tool: null, title: null, name: "Session 1",
        kind: process.platform === "win32" ? "powershell" : "bash",
        cwd: root, providerConversationId: null, interruptedByShutdown: false, createdAt: now, updatedAt: now,
      },
    },
  }));
  // The home lists only sessions that are mine to pick up, so this one carries the 🔒 mark.
  await fs.writeFile(path.join(userData, "session-marks.json"), JSON.stringify({ schemaVersion: 1, updatedAt: now, marks: { [id]: "continue" } }));
  await fs.writeFile(path.join(turnDir, `${id}.prompt.json`), JSON.stringify({
    sessionId: id, provider: "claude", providerConversationId: null, generation: null,
    turnKey: "p-1", at: new Date(Date.now() - 60_000).toISOString(), prompt: "첫 요청", truncated: false,
  }));
  const app = await electron.launch({
    args: [path.resolve("out/main/index.js")],
    env: {
      ...baseEnv,
      MULTI_CLI_WORK_USER_DATA: userData,
      ...Object.fromEntries([
        ["REGISTRY_PATH", "projects.json"], ["WORKSPACE_PATH", "workspace.json"],
        ["AGENTS_PATH", "agents.json"], ["WORK_PROJECTS_PATH", "work-projects.json"],
        ["WORKTREES_PATH", "worktrees.json"],
        ["PROJECT_TAGS_PATH", "tags.json"], ["PR_REVIEWS_PATH", "reviews.json"],
        ["CLAUDE_CONFIG_DIR", "claude-config"], ["CLAUDE_PROJECTS_DIR", "claude-projects"],
        ["CODEX_SESSIONS_DIR", "codex-sessions"],
      ].map(([key, name]) => [`MULTI_CLI_WORK_${key}`, path.join(root, name)])),
    },
  });
  try {
    const page = await app.firstWindow();
    // Let the restored workspace settle first, or a late selection restore can leave the home view again.
    await expect(page.locator(".grid-pane")).toHaveCount(1);
    await page.getByRole("button", { name: "홈 대시보드 열기" }).click();
    await expect(page.getByRole("region", { name: "홈 대시보드" })).toBeVisible();
    const row = page.getByRole("button", { name: "Session 1 세션으로 이동" });
    // Startup reconciliation picks up the seeded turn file.
    await expect(row.locator(".monitor-last-prompt")).toHaveText("첫 요청");

    // Run the app-generated hook like the CLI would; the hook exists once the first window is up.
    const hookPath = path.join(userData, "hooks", process.platform === "win32" ? "claude-status.ps1" : "claude-status.py");
    const child = execFileAsync(
      process.platform === "win32" ? "powershell.exe" : "python3",
      process.platform === "win32"
        ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", hookPath]
        : [hookPath],
      {
        env: {
          ...baseEnv,
          MULTI_CLI_WORK_SESSION_ID: id,
          MULTI_CLI_WORK_STATUS_DIR: path.join(userData, "provider-status"),
          MULTI_CLI_WORK_TURN_DIR: turnDir,
        },
      },
    );
    child.child.stdin?.end(JSON.stringify({
      hook_event_name: "UserPromptSubmit", session_id: "conv-e2e", prompt_id: "p-2", prompt: "두 번째\n요청 🚀",
    }));
    await child;

    // Watcher picks the file up, the session debounce (2 s) fires, then the renderer is notified.
    await expect(row.locator(".monitor-last-prompt")).toHaveText("두 번째 요청 🚀", { timeout: 10_000 });
    await expect.poll(async () => JSON.parse(await fs.readFile(path.join(userData, "handoff", "local.json"), "utf8")).sessions[0])
      .toMatchObject({ sessionId: id, provider: "claude", lastPrompt: { turnKey: "p-2" }, closedAt: null });
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
