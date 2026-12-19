import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

// This run may itself live inside Multi CLI Work, so drop every inherited MULTI_CLI_WORK_* variable
// before adding the overrides; otherwise the app would write into the real app's folders.
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("MULTI_CLI_WORK_")),
) as Record<string, string>;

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

/**
 * The phone's view of a session's last turn and the card answer path, over the real socket: a paired
 * device sees the capabilities, a clipped preview on the list, the full text on request, and an answer
 * for a wait that is not there comes back as stale without touching the terminal.
 */
test("a paired device reads the last turn and gets an answer result", async () => {
  test.setTimeout(90_000);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-remote-turns-"));
  const userData = path.join(root, "user-data");
  const projectId = "33333333-3333-4333-8333-333333333333";
  const id = "remote-turns-e2e-1";
  const now = new Date().toISOString();
  const prompt = `${"가".repeat(350)} 끝`;
  const port = await freePort();
  const turnDir = path.join(userData, "session-turns");
  await fs.mkdir(turnDir, { recursive: true });
  await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify({ remote: { enabled: true, port } }));
  await fs.writeFile(path.join(root, "projects.json"), JSON.stringify({
    schemaVersion: 1, updatedAt: now, projects: {
      [projectId]: {
        id: projectId, rootPath: root, displayName: "Remote Turns", sources: ["manual"],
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
  await fs.writeFile(path.join(turnDir, `${id}.prompt.json`), JSON.stringify({
    sessionId: id, provider: "claude", providerConversationId: null, generation: null,
    turnKey: "p-1", at: new Date(Date.now() - 60_000).toISOString(), prompt, truncated: false,
  }));
  const app = await electron.launch({
    args: [path.resolve("out/main/index.js")],
    env: {
      ...baseEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
      MULTI_CLI_WORK_USER_DATA: userData,
      MULTI_CLI_WORK_REMOTE_BIND: "127.0.0.1",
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
  let socket: WebSocket | null = null;
  try {
    const page = await app.firstWindow();
    await expect(page.locator(".grid-pane")).toHaveCount(1);
    const pairing = await page.evaluate(() => window.multiCliWork.remote.issuePairingCode());
    const paired = await fetch(`http://127.0.0.1:${port}/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairing.code, deviceName: "e2e" }),
    });
    expect(paired.status).toBe(200);
    const { token } = (await paired.json()) as { token: string };

    const received: Array<Record<string, any>> = [];
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.onmessage = (event) => received.push(JSON.parse(String(event.data)));
    await new Promise<void>((resolve, reject) => {
      socket!.onopen = () => resolve();
      socket!.onerror = () => reject(new Error("socket failed"));
    });
    socket.send(JSON.stringify({ type: "hello", token, protocolVersion: 1, mode: "ui" }));
    await expect.poll(() => received.find((message) => message.type === "welcome")?.capabilities ?? [])
      .toEqual(expect.arrayContaining(["turns-v1", "pending-v1", "answer-v1"]));

    // Startup reconciliation picks up the seeded turn file; the list is sent again once it has.
    const lastListed = () => received.filter((message) => message.type === "sessions").at(-1)?.sessions
      ?.find((session: { id: string }) => session.id === id);
    await expect.poll(() => lastListed()?.turn?.prompt, { timeout: 15_000 }).toBe(prompt.slice(0, 300));
    expect(lastListed()).not.toHaveProperty("pending");

    socket.send(JSON.stringify({ type: "turn", sessionId: id }));
    await expect.poll(() => received.find((message) => message.type === "turn")?.turn?.prompt?.text).toBe(prompt);

    socket.send(JSON.stringify({ type: "answer", sessionId: id, generation: 0, action: "approve", pendingId: 1, requestId: "e2e-answer-1" }));
    await expect.poll(() => received.find((message) => message.type === "answered"))
      .toEqual({ type: "answered", requestId: "e2e-answer-1", sessionId: id, result: "stale" });
  } finally {
    socket?.close();
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
