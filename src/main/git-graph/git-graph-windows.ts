import fs from "node:fs/promises";
import path from "node:path";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import type { GitGraphAppearance, GitGraphContext } from "../../shared/git-graph-types";
import { gitCommonDir } from "../projects/git-worktree";
import { normalizeForCompare } from "../projects/workspace-files";
import { fitsOnScreen, type WindowBoundsStore } from "../remote-client/remote-window-bounds";
import { windowChromeOptions } from "../window-chrome";
import { isAllowedRendererNavigation, rendererTargetNavigationUrl, secureBrowserWindow, type RendererTarget } from "../window-security";
import { GitGraphError, readGit, readGitOrNull } from "./git-graph-git";
import { GitGraphWatcher } from "./git-graph-watcher";

export const GIT_GRAPH_EVENTS = {
  context: "graph-window:context",
  appearance: "graph-window:appearance",
  repository: "graph-window:repository",
  windowState: "graph-window:window-state",
} as const;

const DEFAULT_SIZE = { width: 1280, height: 820 } as const;
const MIN_SIZE = { width: 760, height: 480 } as const;

/** 같은 저장소면 같은 `repository`. 워크트리는 폴더가 달라도 git 폴더가 하나라서 한 저장소로 본다. */
export async function resolveGitGraphContext(rootPath: string, platform: NodeJS.Platform = process.platform): Promise<GitGraphContext> {
  let root: string;
  try {
    root = path.resolve((await readGit(rootPath, ["rev-parse", "--show-toplevel"])).trim());
  } catch (error) {
    throw new GitGraphError("Git 저장소가 아닌 폴더입니다", { cause: error });
  }
  const commonDir = await gitCommonDir(root);
  const realCommonDir = await fs.realpath(commonDir).catch(() => commonDir);
  return { repository: normalizeForCompare(realCommonDir, platform), root, label: path.basename(root) || root };
}

/** 작업 폴더가 있는 저장소인지. bare 저장소에는 그래프의 HEAD·변경이 뜻이 없어 열지 않는다. */
export async function hasGitGraph(rootPath: string): Promise<boolean> {
  return (await readGitOrNull(rootPath, ["rev-parse", "--show-toplevel"])) !== null;
}

export interface GitGraphWindowsOptions {
  createWindow(options: BrowserWindowConstructorOptions): BrowserWindow;
  /** out/preload/git-graph.js */
  preloadPath: string;
  page: RendererTarget;
  appearance(): GitGraphAppearance;
  bounds?: WindowBoundsStore;
  workAreas?(): Array<{ x: number; y: number; width: number; height: number }>;
  platform?: NodeJS.Platform;
}

export interface GitGraphWindow {
  context: GitGraphContext;
  window: BrowserWindow;
  watcher: GitGraphWatcher;
  /** 화면을 다 불러와 내보였다. */
  shown: boolean;
}

/** ipcMain 이벤트에서 여기서 보는 부분. */
export interface GitGraphWindowEvent {
  sender: { id: number };
  senderFrame: { url: string; parent: unknown } | null;
}

/** Git Graph 창들. 저장소마다 하나다. */
export class GitGraphWindows {
  /** webContents id → 창. */
  private readonly windows = new Map<number, GitGraphWindow>();
  private readonly pageUrl: string;

  constructor(private readonly options: GitGraphWindowsOptions) {
    this.pageUrl = rendererTargetNavigationUrl(options.page);
  }

  /** 이미 열린 저장소면 그 창을 앞으로 가져오고, 다른 워크트리에서 불렀으면 그 워크트리를 보게 한다. */
  async open(rootPath: string): Promise<void> {
    const context = await resolveGitGraphContext(rootPath, this.options.platform);
    // 여기부터 창을 등록하기까지 기다리는 곳이 없어, 빠르게 두 번 눌러도 둘째는 첫째가 만든 창을 찾는다.
    const existing = [...this.windows.values()].find(
      (entry) => entry.context.repository === context.repository && !entry.window.isDestroyed(),
    );
    if (existing) {
      this.retarget(existing, context);
      // 아직 불러오는 중이면 빈 창을 내보이지 않는다. 다 불러오면 저절로 앞에 나온다.
      if (!existing.shown) return;
      if (existing.window.isMinimized()) existing.window.restore();
      existing.window.show();
      existing.window.focus();
      return;
    }
    await this.create(context);
  }

  private retarget(entry: GitGraphWindow, context: GitGraphContext): void {
    if (entry.context.root === context.root) return;
    entry.context = context;
    entry.watcher.forget();
    entry.window.setTitle(`${context.label} — Git Graph`);
    entry.window.webContents.send(GIT_GRAPH_EVENTS.context, context);
  }

  private async create(context: GitGraphContext): Promise<void> {
    const platform = this.options.platform ?? process.platform;
    const saved = this.options.bounds?.get(context.repository) ?? null;
    const restored = saved && fitsOnScreen(saved, this.options.workAreas?.() ?? []) ? saved : null;
    const place = restored ? { x: restored.x, y: restored.y, width: restored.width, height: restored.height } : null;
    const window = this.options.createWindow({
      ...(place ?? DEFAULT_SIZE),
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      show: false,
      backgroundColor: "#161918",
      title: `${context.label} — Git Graph`,
      ...windowChromeOptions(platform),
      webPreferences: {
        preload: this.options.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    // 125% 배율에서는 만들 때 준 크기보다 몇 픽셀 크게 열려, 닫고 열 때마다 창이 자란다. 같은 값을 다시 준다.
    if (place) window.setBounds(place);

    const contents = window.webContents;
    const id = contents.id;
    const watcher = new GitGraphWatcher({
      root: () => entry.context.root,
      visible: () => !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
      onChange: () => contents.send(GIT_GRAPH_EVENTS.repository),
    });
    const entry: GitGraphWindow = { context, window, watcher, shown: false };
    this.windows.set(id, entry);

    const sendState = () => {
      if (!window.isDestroyed()) contents.send(GIT_GRAPH_EVENTS.windowState, { maximized: window.isMaximized() });
    };
    window.on("maximize", sendState);
    window.on("unmaximize", sendState);
    // 다른 창에서 커밋하고 돌아온 순간이 가장 낡아 보이는 때다.
    window.on("focus", () => watcher.checkNow());
    window.on("page-title-updated", (event) => event.preventDefault());
    window.on("close", () => {
      const normal = window.isMaximized() || window.isMinimized() ? window.getNormalBounds() : window.getBounds();
      this.options.bounds?.set(context.repository, {
        x: normal.x,
        y: normal.y,
        width: normal.width,
        height: normal.height,
        maximized: window.isMaximized(),
      });
    });
    window.on("closed", () => {
      watcher.dispose();
      this.windows.delete(id);
    });
    secureBrowserWindow(window, this.pageUrl);

    const { page } = this.options;
    try {
      await (page.kind === "url" ? window.loadURL(page.value) : window.loadFile(page.value));
    } catch (error) {
      // 여는 사이 사용자가 닫았으면 알릴 것이 없다.
      if (window.isDestroyed()) return;
      window.destroy();
      throw new GitGraphError("Git Graph 창을 열지 못했습니다", { cause: error });
    }
    if (window.isDestroyed()) return;
    entry.shown = true;
    window.show();
    if (restored?.maximized) window.maximize();
  }

  /** 요청한 쪽이 우리가 연 창의 메인 프레임이고 우리 화면일 때만 그 창을 준다. */
  owner(event: GitGraphWindowEvent): GitGraphWindow {
    const entry = this.windows.get(event.sender.id);
    const frame = event.senderFrame;
    if (!entry || entry.window.isDestroyed() || !frame || frame.parent !== null || !isAllowedRendererNavigation(frame.url, this.pageUrl)) {
      throw new Error("Untrusted sender for a Git Graph window channel");
    }
    return entry;
  }

  appearance(): GitGraphAppearance {
    return this.options.appearance();
  }

  appearanceChanged(): void {
    const appearance = this.options.appearance();
    for (const { window } of this.windows.values()) {
      if (!window.isDestroyed()) window.webContents.send(GIT_GRAPH_EVENTS.appearance, appearance);
    }
  }

  closeAll(): void {
    for (const { window } of [...this.windows.values()]) {
      if (!window.isDestroyed()) window.close();
    }
  }
}
