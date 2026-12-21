// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendSessionLog,
  emptyAppState,
  parseAppState,
  readAppState,
  readSessionLog,
  updateAppState,
  sweepStaleStateTemps,
} from "./app-state";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(process.env.TEMP ?? process.cwd(), "mcw-state-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("session agent ids", () => {
  function stateWithKind(kind: unknown): unknown {
    return {
      schemaVersion: 1,
      updatedAt: "2026-07-11T00:00:00.000Z",
      selectedProjectId: null,
      selectedSessionId: null,
      sessions: {
        "session-1": {
          id: "session-1",
          projectId: "project-1",
          tool: null,
          title: null,
          name: null,
          kind,
          cwd: "C:\\Work",
          providerConversationId: null,
          createdAt: "2026-07-11T00:00:00.000Z",
          updatedAt: "2026-07-11T00:00:00.000Z",
        },
      },
    };
  }

  /**
   * The agent registry is a file the user edits. If removing an agent from it could invalidate the
   * state file, one edit to `agents.json` would cost them every session they have — so the state
   * file only checks the shape of an id, never whether an agent by that name still exists.
   */
  it("keeps sessions whose agent is no longer installed", () => {
    const parsed = parseAppState(stateWithKind("opencode"));

    expect(parsed.sessions["session-1"].kind).toBe("opencode");
  });

  it("still rejects an id that could never name an agent", () => {
    expect(() => parseAppState(stateWithKind("Claude Code"))).toThrow(/kind is invalid/i);
    expect(() => parseAppState(stateWithKind(42))).toThrow(/kind is invalid/i);
  });

  it("round-trips the shutdown interruption flag and defaults it to false for older files", () => {
    const legacy = parseAppState(stateWithKind("powershell"));
    expect(legacy.sessions["session-1"].interruptedByShutdown).toBe(false);

    const marked = stateWithKind("powershell") as { sessions: Record<string, Record<string, unknown>> };
    marked.sessions["session-1"].interruptedByShutdown = true;
    expect(parseAppState(marked).sessions["session-1"].interruptedByShutdown).toBe(true);

    marked.sessions["session-1"].interruptedByShutdown = "yes";
    expect(() => parseAppState(marked)).toThrow(/interruptedByShutdown/i);
  });

  it("round-trips optional worktree and grid keys, and omits both while unused", () => {
    const plain = parseAppState(stateWithKind("powershell"));
    expect(Object.keys(plain)).not.toContain("visibleSessionIds");
    expect(Object.keys(plain.sessions["session-1"])).not.toContain("worktreeId");

    const enriched = stateWithKind("powershell") as {
      visibleSessionIds?: string[];
      sessions: Record<string, Record<string, unknown>>;
    };
    enriched.visibleSessionIds = ["session-1", "session-2"];
    enriched.sessions["session-1"].worktreeId = "worktree-1";
    const parsed = parseAppState(enriched);
    expect(parsed.visibleSessionIds).toEqual(["session-1", "session-2"]);
    expect(parsed.sessions["session-1"].worktreeId).toBe("worktree-1");
  });

  it("folds a legacy split key into the visible grid sessions", () => {
    const legacy = stateWithKind("powershell") as Record<string, unknown>;
    legacy.selectedSessionId = "session-1";
    legacy.splitSessionId = "session-2";
    const parsed = parseAppState(legacy);
    expect(parsed.visibleSessionIds).toEqual(["session-1", "session-2"]);
    expect(Object.keys(parsed)).not.toContain("splitSessionId");

    const splitOnly = stateWithKind("powershell") as Record<string, unknown>;
    splitOnly.splitSessionId = "session-2";
    expect(parseAppState(splitOnly).visibleSessionIds).toEqual(["session-2"]);
  });

  it("deduplicates and caps the visible grid sessions at twelve panes", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    const rest = Array.from({ length: 12 }, (_, index) => `s${index}`);
    state.visibleSessionIds = ["a", "b", "a", ...rest];
    expect(parseAppState(state).visibleSessionIds).toEqual(["a", "b", ...rest.slice(0, 10)]);

    state.visibleSessionIds = [];
    expect(Object.keys(parseAppState(state))).not.toContain("visibleSessionIds");

    state.visibleSessionIds = [42];
    expect(() => parseAppState(state)).toThrow(/visibleSessionIds/);
  });

  it("round-trips the saved grids and omits every key while unused", () => {
    const plain = parseAppState(stateWithKind("powershell"));
    expect(Object.keys(plain)).not.toContain("folderViews");
    expect(Object.keys(plain)).not.toContain("workspace");
    expect(Object.keys(plain)).not.toContain("hiddenPanes");

    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.folderViews = { "project-1": { layoutId: "3-main-right", slots: ["a", null, "b"] } };
    state.workspace = { layoutId: "6-grid", slots: ["a", "b"] };
    state.hiddenPanes = { layoutId: "solo", slots: ["c"] };
    const parsed = parseAppState(state);
    expect(parsed.folderViews).toEqual({ "project-1": { layoutId: "3-main-right", slots: ["a", null, "b"] } });
    expect(parsed.workspace).toEqual({ layoutId: "6-grid", slots: ["a", "b"] });
    expect(parsed.hiddenPanes).toEqual({ layoutId: "solo", slots: ["c"] });
    expect(parseAppState(parsed)).toEqual(parsed);
  });

  it("drops a shelf that has nothing on it, so an empty grid costs no key", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.workspace = { layoutId: "6-grid", slots: [] };
    state.hiddenPanes = { layoutId: "solo", slots: [] };
    const parsed = parseAppState(state);
    expect(Object.keys(parsed)).not.toContain("workspace");
    expect(Object.keys(parsed)).not.toContain("hiddenPanes");
  });

  it("folds the 작업공간1/2/3 of a file written up to v1.19 into the one workspace", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.workspaces = [
      { layoutId: "6-grid", slots: ["a", null, "b"] },
      { layoutId: "solo", slots: ["b", "c"] },
      { layoutId: "2-col", slots: [] },
    ];
    const parsed = parseAppState(state);
    // Holes go: three grids' worth of deliberately-empty slots say nothing about where the panes
    // belong in the one grid that replaces them. A pane in two of them is still one pane.
    expect(parsed.workspace).toEqual({ layoutId: "6-grid", slots: ["a", "b", "c"] });
    expect(Object.keys(parsed)).not.toContain("hiddenPanes");
    // The legacy key is gone from the parsed state, so the next write drops it from the file.
    expect(Object.keys(parsed)).not.toContain("workspaces");
  });

  it("ignores the legacy key once the file has a workspace of its own", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.workspace = { layoutId: "solo", slots: ["a"] };
    state.workspaces = [{ layoutId: "6-grid", slots: ["b"] }];
    expect(parseAppState(state).workspace).toEqual({ layoutId: "solo", slots: ["a"] });
  });

  it("reads no more legacy workspaces than the sidebar ever offered", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.workspaces = Array.from({ length: 5 }, (_, index) => ({ layoutId: "solo", slots: [`s${index}`] }));
    expect(parseAppState(state).workspace).toEqual({ layoutId: "solo", slots: ["s0", "s1", "s2"] });
  });

  it("keeps a layout id it has never heard of, because the catalog lives in the renderer", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.workspace = { layoutId: "layout-from-a-future-version", slots: ["a"] };
    expect(parseAppState(state).workspace).toEqual({ layoutId: "layout-from-a-future-version", slots: ["a"] });
  });

  it("keeps the holes the user left but drops the ones the layout already implies", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.workspace = { layoutId: "6-grid", slots: [null, "a", null, null] };
    expect(parseAppState(state).workspace).toEqual({ layoutId: "6-grid", slots: [null, "a"] });
  });

  it("lets a session sit in one slot per view, and in more than one view", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.folderViews = { "project-1": { layoutId: "2-col", slots: ["a", "b"] } };
    state.workspace = { layoutId: "2-col", slots: ["a", "a", "b"] };
    const parsed = parseAppState(state);
    expect(parsed.workspace).toEqual({ layoutId: "2-col", slots: ["a", null, "b"] });
    expect(parsed.folderViews?.["project-1"].slots).toEqual(["a", "b"]);
  });

  it("rejects saved grids that are the wrong shape", () => {
    const state = stateWithKind("powershell") as Record<string, unknown>;
    state.workspace = { layoutId: "solo", slots: "a" };
    expect(() => parseAppState(state)).toThrow(/workspace\.slots/i);

    state.workspace = { layoutId: "", slots: [] };
    expect(() => parseAppState(state)).toThrow(/layoutId/i);

    state.workspace = { layoutId: "solo", slots: [], extra: 1 };
    expect(() => parseAppState(state)).toThrow(/unknown fields/i);

    delete state.workspace;
    state.hiddenPanes = { layoutId: "solo", slots: [42] };
    expect(() => parseAppState(state)).toThrow(/hiddenPanes\.slots\[0\]/i);

    delete state.hiddenPanes;
    state.workspaces = { layoutId: "solo", slots: [] };
    expect(() => parseAppState(state)).toThrow(/workspaces must be an array/i);

    delete state.workspaces;
    state.folderViews = { "project-1": { slots: [] } };
    expect(() => parseAppState(state)).toThrow(/layoutId/i);
  });
});

describe("app state", () => {
  it("persists restorable session metadata with atomic updates", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    await updateAppState(
      (state) => ({
        ...state,
        selectedProjectId: "project-1",
        selectedSessionId: "session-1",
        sessions: {
          "session-1": {
            id: "session-1",
            projectId: "project-1",
            tool: null,
            title: "레지스트리 분리",
            name: null,
            kind: "claude",
            cwd: "C:\\Work",
            providerConversationId: "claude-1",
            interruptedByShutdown: false,
            createdAt: "2026-07-11T00:00:00.000Z",
            updatedAt: "2026-07-11T01:00:00.000Z",
          },
        },
      }),
      { statePath },
    );

    const snapshot = await readAppState({ statePath });
    expect(snapshot.writable).toBe(true);
    expect(snapshot.state.sessions["session-1"]).toMatchObject({
      kind: "claude",
      providerConversationId: "claude-1",
      title: "레지스트리 분리",
      name: null,
    });
  });

  it("persists a maintenance session that belongs to no folder", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    await updateAppState(
      (state) => ({
        ...state,
        sessions: {
          "session-tool": {
            id: "session-tool",
            projectId: null,
            tool: "claude-update",
            title: null,
            name: null,
            kind: "powershell",
            cwd: "C:\\Users\\me",
            providerConversationId: null,
            interruptedByShutdown: false,
            createdAt: "2026-07-11T00:00:00.000Z",
            updatedAt: "2026-07-11T00:00:00.000Z",
          },
        },
      }),
      { statePath },
    );

    const snapshot = await readAppState({ statePath });
    expect(snapshot.state.sessions["session-tool"]).toMatchObject({ projectId: null, tool: "claude-update" });
  });

  it("reads state files written before titles, names, and maintenance sessions existed", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    await fs.writeFile(
      statePath,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: "2026-07-11T00:00:00.000Z",
        selectedProjectId: "project-1",
        selectedSessionId: "session-1",
        sessions: {
          "session-1": {
            id: "session-1",
            projectId: "project-1",
            kind: "powershell",
            cwd: "C:\\Work",
            providerConversationId: null,
            createdAt: "2026-07-11T00:00:00.000Z",
            updatedAt: "2026-07-11T00:00:00.000Z",
          },
        },
      }),
      "utf8",
    );

    const snapshot = await readAppState({ statePath });
    expect(snapshot.writable).toBe(true);
    expect(snapshot.state.sessions["session-1"]).toMatchObject({ tool: null, title: null, name: null });
  });

  it("rejects an unknown tool command", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    await fs.writeFile(
      statePath,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: "2026-07-11T00:00:00.000Z",
        selectedProjectId: null,
        selectedSessionId: null,
        sessions: {
          "session-1": {
            id: "session-1",
            projectId: null,
            tool: "rm-rf",
            kind: "powershell",
            cwd: "C:\\Work",
            providerConversationId: null,
            createdAt: "2026-07-11T00:00:00.000Z",
            updatedAt: "2026-07-11T00:00:00.000Z",
          },
        },
      }),
      "utf8",
    );

    await expect(readAppState({ statePath })).rejects.toThrow(/unreadable/);
  });

  it("falls back to a valid backup without making corrupt state writable", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    await fs.writeFile(statePath, "broken", "utf8");
    await fs.writeFile(`${statePath}.bak`, JSON.stringify(emptyAppState()), "utf8");

    const snapshot = await readAppState({ statePath });

    expect(snapshot.source).toBe("backup");
    expect(snapshot.writable).toBe(false);
  });

  it("prefers a valid backup when the primary state file is missing", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    const backup = emptyAppState("2026-07-11T00:00:00.000Z");
    await fs.writeFile(`${statePath}.bak`, JSON.stringify(backup), "utf8");

    const snapshot = await readAppState({ statePath });

    expect(snapshot).toMatchObject({ source: "backup", writable: false, state: backup });
    expect(snapshot.warning).toMatch(/파일이 없어 백업을/);
  });

  it("keeps only the newest bounded terminal output", async () => {
    const root = await tempRoot();
    await appendSessionLog(root, "session-1", "123456", 10);
    await appendSessionLog(root, "session-1", "7890AB", 10);

    const replay = await readSessionLog(root, "session-1", 10);

    expect(replay).toBe("34567890AB");
    expect(Buffer.byteLength(replay)).toBe(10);
  });

  it("compacts overwritten progress lines before discarding conversation history on disk", async () => {
    const root = await tempRoot();
    await appendSessionLog(root, "session-1", "\x1b]7719;40;5\x07KEEP_CONVERSATION\r\n", 1024);
    for (let i = 0; i < 20; i++) {
      await appendSessionLog(root, "session-1", "\r\x1b[2Kworking...".repeat(200) + "\r\x1b[2Klast", 1024);
    }
    const replay = await readSessionLog(root, "session-1", 1024);
    expect(replay).toContain("KEEP_CONVERSATION");
    expect(replay.endsWith("last")).toBe(true);
    expect((await fs.stat(path.join(root, "session-1.log"))).size).toBeLessThanOrEqual(1024);
  });

  it("appends output without replacing a log that remains below its limit", async () => {
    const root = await tempRoot();
    await appendSessionLog(root, "session-1", "first", 100);
    const logPath = path.join(root, "session-1.log");
    const before = await fs.stat(logPath);

    await appendSessionLog(root, "session-1", "-second", 100);

    expect(await fs.readFile(logPath, "utf8")).toBe("first-second");
    expect((await fs.stat(logPath)).ino).toBe(before.ino);
  });

  it("uses bounded trim slack to amortize full log compaction", async () => {
    const root = await tempRoot();
    const logPath = path.join(root, "session-1.log");

    await appendSessionLog(root, "session-1", "123456789012", 10, 5);
    expect((await fs.stat(logPath)).size).toBe(12);
    expect(await readSessionLog(root, "session-1", 10)).toBe("3456789012");

    await appendSessionLog(root, "session-1", "ABCD", 10, 5);
    expect((await fs.stat(logPath)).size).toBe(10);
    expect(await readSessionLog(root, "session-1", 10)).toBe("789012ABCD");
  });

  it("trims multi-byte log content on a UTF-8 character boundary instead of splitting it", async () => {
    const root = await tempRoot();

    await appendSessionLog(root, "session-1", "Hi가나다", 8);
    const replay = await readSessionLog(root, "session-1", 8);

    expect(Buffer.byteLength(replay)).toBeLessThanOrEqual(8);
    expect(replay).not.toContain("�");
    expect(replay).toBe("나다");
  });

  it("keeps the modes of the output a log trim removes", async () => {
    const root = await tempRoot();

    await appendSessionLog(root, "session-1", "\u001b[?1049hzzabcdefghij", 10);

    expect(await fs.readFile(path.join(root, "session-1.log"), "utf8")).toBe("\u001b[?1049habcdefghij");
  });

  it("keeps the modes of the output a bounded read leaves out", async () => {
    const root = await tempRoot();
    await appendSessionLog(root, "session-1", "\u001b[?1049hzzabcdefghij", 100);

    expect(await readSessionLog(root, "session-1", 10)).toBe("\u001b[?1049habcdefghij");
  });

  it("keeps those modes through a read of a log that was already trimmed", async () => {
    const root = await tempRoot();
    await appendSessionLog(root, "session-1", "\u001b[?1049hzzabcdefghij", 10);

    // The trimmed file is over the read limit by exactly its preamble, which a cut would remove.
    expect(await readSessionLog(root, "session-1", 10)).toBe("\u001b[?1049habcdefghij");
  });
});

describe("sweepStaleStateTemps", () => {
  it("removes temps a crashed write left behind and keeps a write in progress", async () => {
    const root = await tempRoot();
    const statePath = path.join(root, "state.json");
    await fs.writeFile(statePath, "{}", "utf8");
    const stale = path.join(root, "state.json.123.aaaa.tmp");
    const fresh = path.join(root, "state.json.456.bbbb.tmp");
    const unrelated = path.join(root, "settings.json.1.tmp");
    for (const file of [stale, fresh, unrelated]) await fs.writeFile(file, "", "utf8");
    const now = Date.now();
    const old = new Date(now - 5 * 60_000);
    await fs.utimes(stale, old, old);
    await fs.utimes(unrelated, old, old);

    await sweepStaleStateTemps(statePath, now);

    expect((await fs.readdir(root)).sort()).toEqual(["settings.json.1.tmp", "state.json", "state.json.456.bbbb.tmp"]);
  });
});
