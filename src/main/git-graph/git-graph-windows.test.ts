// @vitest-environment node

import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitGraphSnapshot } from "../../shared/git-graph-types";
import type { SavedWindowBounds } from "../remote-client/remote-window-bounds";
import { rendererTargetNavigationUrl, type RendererTarget } from "../window-security";
import { registerGitGraphIpc } from "./git-graph-ipc";
import { GIT_GRAPH_EVENTS, GitGraphWindows, hasGitGraph } from "./git-graph-windows";
import { TestRepo } from "./test-repo";

// 실제 git을 여러 번 띄운다. 느린 러너에서는 한 시험이 기본 5초를 넘긴다(v1.93.0 릴리스 빌드에서 실패).
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

type Listener = (...args: any[]) => unknown;
const PAGE: RendererTarget = { kind: "file", value: path.resolve("/app/out/renderer/git-graph.html") };
const PAGE_URL = rendererTargetNavigationUrl(PAGE);

function fakeWindow(id: number) {
  const events = new Map<string, Listener>();
  let destroyed = false;
  let maximized = false;
  const destroy = () => {
    destroyed = true;
    events.get("closed")?.();
  };
  return {
    events,
    webContents: { id, send: vi.fn(), setWindowOpenHandler: vi.fn(), on: vi.fn() },
    on: (name: string, listener: Listener) => void events.set(name, listener),
    loadFile: vi.fn(async (_path: string) => undefined),
    loadURL: vi.fn(async (_url: string) => undefined),
    setTitle: vi.fn(),
    setBounds: vi.fn(),
    isDestroyed: () => destroyed,
    isVisible: () => true,
    isMinimized: vi.fn(() => false),
    isMaximized: () => maximized,
    maximize: vi.fn(() => { maximized = true; }),
    unmaximize: vi.fn(() => { maximized = false; }),
    minimize: vi.fn(),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    getBounds: () => ({ x: 10, y: 20, width: 900, height: 600 }),
    getNormalBounds: () => ({ x: 1, y: 2, width: 800, height: 500 }),
    close: vi.fn(() => {
      events.get("close")?.();
      destroy();
    }),
    destroy: vi.fn(destroy),
  };
}

function setup() {
  const fakes: Array<ReturnType<typeof fakeWindow>> = [];
  const saved = new Map<string, SavedWindowBounds>();
  const createWindow = vi.fn((_options: BrowserWindowConstructorOptions) => {
    const fake = fakeWindow(100 + fakes.length);
    fakes.push(fake);
    return fake as unknown as BrowserWindow;
  });
  const windows = new GitGraphWindows({
    createWindow,
    preloadPath: "/app/out/preload/git-graph.js",
    page: PAGE,
    appearance: () => ({ theme: "dark", effects: "rich", reduceMotion: false }),
    bounds: { get: (key) => saved.get(key) ?? null, set: (key, value) => void saved.set(key, value) },
    workAreas: () => [{ x: 0, y: 0, width: 1920, height: 1040 }],
  });
  const channels = new Map<string, Listener>();
  const lock = { free: true, roots: [] as string[] };
  const openExternal = vi.fn(async () => undefined);
  registerGitGraphIpc(
    { handle: (channel, listener) => void channels.set(channel, listener) },
    {
      windows,
      withLock: async (root, run) => {
        lock.roots.push(root);
        if (lock.free) await run();
        return lock.free;
      },
      workingSessions: (root) => [`session in ${path.basename(root)}`],
      copyText: vi.fn(),
      openExternal,
    },
  );
  const invoke = async (channel: string, index: number, ...args: unknown[]) =>
    channels.get(`graph-window:${channel}`)!({ sender: { id: 100 + index }, senderFrame: { url: PAGE_URL, parent: null } }, ...args);
  return { windows, fakes, saved, createWindow, channels, lock, invoke, openExternal };
}

const ALL = { count: 50, branches: null, includeRemotes: true };

describe("GitGraphWindows", () => {
  let repo: TestRepo;
  let current: ReturnType<typeof setup>;
  beforeEach(async () => {
    repo = await TestRepo.create();
    await repo.commit("a.txt", "a", "root");
    current = setup();
  });
  afterEach(async () => {
    current.windows.closeAll();
    await repo.remove();
  });

  it("opens one window per repository, however it is asked for", async () => {
    const { windows, fakes } = current;
    await mkdir(path.join(repo.root, "src", "deep"), { recursive: true });
    await Promise.all([windows.open(repo.root), windows.open(repo.root)]);
    await windows.open(path.join(repo.root, "src", "deep"));

    expect(fakes).toHaveLength(1);
    expect(fakes[0]!.show).toHaveBeenCalled();
    expect(fakes[0]!.focus).toHaveBeenCalled();
  });

  it("brings a minimized window back", async () => {
    await current.windows.open(repo.root);
    current.fakes[0]!.isMinimized.mockReturnValue(true);
    await current.windows.open(repo.root);
    expect(current.fakes[0]!.restore).toHaveBeenCalled();
  });

  it("points the same window at a worktree of the same repository", async () => {
    const worktree = path.join(repo.root, "..", `${path.basename(repo.root)}-wt`);
    await repo.git("worktree", "add", "-b", "side", worktree);
    try {
      await current.windows.open(repo.root);
      const before = (await current.invoke("get-context", 0)) as { repository: string; root: string };
      await current.windows.open(worktree);
      const after = (await current.invoke("get-context", 0)) as { repository: string; root: string };

      expect(current.fakes).toHaveLength(1);
      expect(after.repository).toBe(before.repository);
      expect(path.basename(after.root)).toBe(path.basename(worktree));
      expect(current.fakes[0]!.webContents.send).toHaveBeenCalledWith(GIT_GRAPH_EVENTS.context, after);
      expect(((await current.invoke("load", 0, ALL)) as GitGraphSnapshot).head?.branch).toBe("side");
    } finally {
      await repo.git("worktree", "remove", "--force", worktree);
    }
  });

  it("opens another window for another repository, and a new one after the first is closed", async () => {
    const other = await TestRepo.create();
    try {
      await current.windows.open(repo.root);
      await current.windows.open(other.root);
      expect(current.fakes).toHaveLength(2);
      current.fakes[0]!.close();
      await current.windows.open(repo.root);
      expect(current.fakes).toHaveLength(3);
    } finally {
      current.windows.closeAll();
      await other.remove();
    }
  });

  it("remembers where the repository's window was", async () => {
    await current.windows.open(repo.root);
    current.fakes[0]!.close();
    await current.windows.open(repo.root);
    expect(current.createWindow.mock.calls[1]![0]).toMatchObject({ x: 10, y: 20, width: 900, height: 600 });
  });

  it("refuses a folder that is not a repository and leaves no window behind", async () => {
    await expect(current.windows.open(path.join(repo.root, ".."))).rejects.toThrow(/저장소가 아닌/);
    expect(await hasGitGraph(path.join(repo.root, ".."))).toBe(false);
    expect(await hasGitGraph(repo.root)).toBe(true);
    expect(current.fakes).toHaveLength(0);
  });

  it("answers only the main frame of its own window on its own page", async () => {
    await current.windows.open(repo.root);
    const context = current.channels.get("graph-window:get-context")!;
    const frame = { url: PAGE_URL, parent: null };
    expect(() => context({ sender: { id: 1 }, senderFrame: frame })).toThrow(/Untrusted/);
    expect(() => context({ sender: { id: 100 }, senderFrame: { ...frame, parent: {} } })).toThrow(/Untrusted/);
    expect(() => context({ sender: { id: 100 }, senderFrame: { ...frame, url: "https://example.com/git-graph.html" } })).toThrow(/Untrusted/);
    expect(() => context({ sender: { id: 100 }, senderFrame: null })).toThrow(/Untrusted/);
  });

  it("runs an action under the app's repository lock and says so when it is taken", async () => {
    await current.windows.open(repo.root);
    const head = ((await current.invoke("load", 0, ALL)) as GitGraphSnapshot).head;
    const action = { type: "create-branch", hash: head!.hash, name: "side", checkout: false };
    await current.invoke("run", 0, action, head);
    expect(await repo.git("branch", "--list", "side")).toContain("side");
    expect(current.lock.roots).toHaveLength(1);

    current.lock.free = false;
    await expect(current.invoke("run", 0, { ...action, name: "other" }, head)).rejects.toThrow(/잠시 뒤/);
    expect(await repo.git("branch", "--list", "other")).toBe("");
  });

  it("rejects malformed requests", async () => {
    await current.windows.open(repo.root);
    await expect(current.invoke("load", 0, { ...ALL, branches: [1] })).rejects.toThrow();
    await expect(current.invoke("commit-details", 0, "HEAD")).rejects.toThrow(/해시/);
    await expect(current.invoke("file-diff", 0, { from: null, to: "*", path: "" })).rejects.toThrow(/경로/);
    await expect(current.invoke("tag-details", 0, "refs/*")).rejects.toThrow(/이름/);
    await expect(current.invoke("open-external", 0, "file:///C:/Windows")).rejects.toThrow();
    expect(current.openExternal).not.toHaveBeenCalled();
  });

  it("passes window controls and new settings through", async () => {
    await current.windows.open(repo.root);
    const [window] = current.fakes;
    await current.invoke("toggle-maximize", 0);
    expect(await current.invoke("get-window-state", 0)).toEqual({ maximized: true });
    window!.events.get("maximize")!();
    expect(window!.webContents.send).toHaveBeenCalledWith(GIT_GRAPH_EVENTS.windowState, { maximized: true });
    current.windows.appearanceChanged();
    expect(window!.webContents.send).toHaveBeenCalledWith(GIT_GRAPH_EVENTS.appearance, { theme: "dark", effects: "rich", reduceMotion: false });
    await current.invoke("close", 0);
    expect(window!.isDestroyed()).toBe(true);
  });
});
