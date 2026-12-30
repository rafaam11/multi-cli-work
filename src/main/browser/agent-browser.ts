import fs from "node:fs/promises";
import path from "node:path";
import { BaseWindow, WebContentsView, session as electronSession, type BrowserWindow, type WebContents } from "electron";
import type { AgentBrowserApprovalAnswer, AgentBrowserBounds, AgentBrowserState } from "../../shared/agent-browser-types";
import { classifyUrl, normalizeUrl } from "./origin-policy";
import { focusForTypingExpression, locateExpression, snapshotExpression } from "./page-snapshot";

/**
 * The browser a session drives. Each session gets one sandboxed WebContentsView the first time it
 * calls a browser tool, and loses it when the session goes. A session that never browses costs
 * nothing.
 *
 * The view lives on a hidden window, not in the air: a view attached to no window takes no mouse
 * input and cannot be captured (checked on Electron 43). While hidden it is given a fixed viewport
 * and emulated focus through CDP, so a page behaves as if it were on screen. When the user opens the
 * session's browser pane the same view moves into the main window, so they see exactly the page the
 * agent is on — and can sign in there themselves.
 *
 * Every session shares one persistent profile (`persist:agent-browser`), separate from the app's own
 * pages, so a sign-in is done once. Where a page may go is decided by `origin-policy`.
 */

export const AGENT_BROWSER_PARTITION = "persist:agent-browser";
const HIDDEN_VIEWPORT = { width: 1280, height: 800 };
const MAX_LOGS = 200;
const LOAD_TIMEOUT_MS = 30_000;
const APPROVAL_TIMEOUT_MS = 5 * 60_000;
const EVAL_TIMEOUT_MS = 15_000;
/** A page that stops answering must fail the tool call, not hang it: the agent can reload or reopen. */
const COMMAND_TIMEOUT_MS = 25_000;
const MAX_RESULT_CHARS = 20_000;
const SHOW_CHIP_KEY = "browser";

export interface BrowserLogEntry {
  kind: "console" | "exception" | "request";
  level: string;
  text: string;
  url?: string;
}

interface Page {
  sessionId: string;
  view: WebContentsView;
  logs: BrowserLogEntry[];
  /** Hosts allowed for this session only ("이번만", or the user typed the address themselves). */
  allowedOnce: Set<string>;
  /** The main window while the user is looking at it, else null (on the hidden host). */
  shownIn: BrowserWindow | null;
  documentStatus: number | null;
  loading: boolean;
  /** Why the agent asked the user to look, until they open the pane. */
  showReason: string | null;
  /** Serialises attach/enable so two tool calls cannot both set the debugger up. */
  debuggerReady: Promise<void> | null;
  /** A navigation a guard stopped to ask the user about; resolves to why it failed, or null. */
  detour: Promise<string | null> | null;
  requests: Map<string, string>;
}

interface PendingApproval {
  id: string;
  sessionId: string;
  site: string;
  waiters: Array<(answer: AgentBrowserApprovalAnswer) => void>;
  timer: NodeJS.Timeout;
}

export interface AgentBrowserOptions {
  getMainWindow(): BrowserWindow | null;
  /** The session's working directory — the folder whose files it may open. Null for an unknown session. */
  cwdOf(sessionId: string): string | null;
  enabled(): boolean;
  allowedSites(): readonly string[];
  /** Adds a host to the saved list. */
  allowSite(site: string): Promise<void>;
  screenshotDir: string;
  setChip(sessionId: string, chip: { key: string; text: string; color: "amber" | "blue" }): void;
  clearChip(sessionId: string, key: string): void;
  publish(state: AgentBrowserState): void;
  idFactory(): string;
}

class BrowserError extends Error {}

const safeName = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_");
const cap = (text: string, limit = MAX_RESULT_CHARS) => (text.length > limit ? `${text.slice(0, limit)}… (${text.length - limit}자 잘림)` : text);

export class AgentBrowser {
  private readonly pages = new Map<string, Page>();
  private readonly approvals = new Map<string, PendingApproval>();
  private host: BaseWindow | null = null;
  private profileReady = false;

  constructor(private readonly options: AgentBrowserOptions) {}

  // ── What the session's tools call ────────────────────────────────────────────────────────────

  async open(sessionId: string, rawUrl: string) {
    const url = normalizeUrl(rawUrl);
    const page = await this.pageFor(sessionId);
    await this.authorize(page, url);
    const failure = await this.load(page, url);
    const contents = page.view.webContents;
    return {
      url: contents.getURL(),
      title: contents.getTitle(),
      status: page.documentStatus,
      ...(failure ? { loadError: failure } : {}),
      consoleErrors: page.logs.filter((entry) => entry.level === "error").length,
    };
  }

  async snapshot(sessionId: string, selector: string | null) {
    const page = this.requirePage(sessionId);
    const result = (await this.evaluateValue(page, snapshotExpression(selector))) as { error?: string };
    if (result?.error) throw new BrowserError(result.error);
    return result;
  }

  async click(sessionId: string, ref: number) {
    const page = this.requirePage(sessionId);
    const target = (await this.evaluateValue(page, locateExpression(ref))) as { error?: string; x: number; y: number; tag: string; coveredBy?: string };
    if (target.error) throw new BrowserError(target.error);
    const before = page.view.webContents.getURL();
    await this.send(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send(page, "Input.dispatchMouseEvent", { type, x: target.x, y: target.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
    }
    await this.settle(page);
    const after = page.view.webContents.getURL();
    return {
      clicked: target.tag,
      ...(target.coveredBy ? { coveredBy: target.coveredBy } : {}),
      ...(after !== before ? { navigatedTo: after } : {}),
    };
  }

  async type(sessionId: string, ref: number, text: string, submit: boolean, clear: boolean) {
    const page = this.requirePage(sessionId);
    const focused = (await this.evaluateValue(page, focusForTypingExpression(ref, clear))) as { error?: string };
    if (focused.error) throw new BrowserError(focused.error);
    if (clear && text === "") await this.pressKey(page, "Delete");
    else await this.send(page, "Input.insertText", { text });
    if (submit) {
      await this.pressKey(page, "Enter");
      await this.settle(page);
    }
    return { typed: text.length, submitted: submit, url: page.view.webContents.getURL() };
  }

  async key(sessionId: string, combo: string) {
    const page = this.requirePage(sessionId);
    await this.pressKey(page, combo);
    await this.settle(page);
    return { pressed: combo, url: page.view.webContents.getURL() };
  }

  async evaluate(sessionId: string, expression: string) {
    const page = this.requirePage(sessionId);
    const value = await this.evaluateValue(page, expression);
    const text = value === undefined ? "undefined" : JSON.stringify(value, null, 2);
    return { result: cap(text ?? "undefined") };
  }

  logs(sessionId: string, clear: boolean) {
    const page = this.requirePage(sessionId);
    const entries = page.logs.map((entry) => ({ ...entry, text: cap(entry.text, 2_000) }));
    if (clear) page.logs.length = 0;
    return { url: page.view.webContents.getURL(), entries };
  }

  async screenshot(sessionId: string, fullPage: boolean) {
    const page = this.requirePage(sessionId);
    let clip: Record<string, number> | undefined;
    if (fullPage) {
      const metrics = (await this.send(page, "Page.getLayoutMetrics")) as { cssContentSize: { width: number; height: number } };
      clip = { x: 0, y: 0, width: Math.ceil(metrics.cssContentSize.width), height: Math.min(Math.ceil(metrics.cssContentSize.height), 12_000), scale: 1 };
    }
    const shot = (await this.send(page, "Page.captureScreenshot", {
      format: "png",
      ...(clip ? { clip, captureBeyondViewport: true } : {}),
    })) as { data: string };
    const directory = path.join(this.options.screenshotDir, safeName(sessionId));
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, `${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
    await fs.writeFile(file, Buffer.from(shot.data, "base64"));
    return { path: file, url: page.view.webContents.getURL() };
  }

  /** The agent asks the user to look: a sign-in, a captcha, something only a person can do. */
  requestShow(sessionId: string, reason: string) {
    const page = this.requirePage(sessionId);
    if (page.shownIn) return { shown: true, note: "사용자가 이미 브라우저 패널을 보고 있습니다." };
    page.showReason = reason;
    this.options.setChip(sessionId, { key: SHOW_CHIP_KEY, text: `브라우저 확인: ${reason.slice(0, 40)}`, color: "blue" });
    this.publish();
    return { shown: false, note: "사용자에게 브라우저 패널을 열어 달라고 알렸습니다. 사용자가 처리하고 알려 줄 때까지 기다리세요." };
  }

  /** Closes a session's browser. Its screenshots stay until the session itself is removed. */
  close(sessionId: string): { closed: boolean } {
    const page = this.pages.get(sessionId);
    if (!page) return { closed: false };
    this.pages.delete(sessionId);
    for (const approval of [...this.approvals.values()]) {
      if (approval.sessionId === sessionId) this.settleApproval(approval.id, "deny");
    }
    this.options.clearChip(sessionId, SHOW_CHIP_KEY);
    const parent = page.shownIn ?? this.host;
    if (parent && !parent.isDestroyed()) parent.contentView.removeChildView(page.view);
    if (!page.view.webContents.isDestroyed()) page.view.webContents.close();
    this.releaseHostIfEmpty();
    this.publish();
    return { closed: true };
  }

  /** The session is gone for good: its browser and what it captured go with it. */
  async forget(sessionId: string): Promise<void> {
    this.close(sessionId);
    await fs.rm(path.join(this.options.screenshotDir, safeName(sessionId)), { recursive: true, force: true }).catch(() => undefined);
  }

  // ── What the user's pane calls ───────────────────────────────────────────────────────────────

  state(): AgentBrowserState {
    return {
      pages: [...this.pages.values()].map((page) => {
        const contents = page.view.webContents;
        return {
          sessionId: page.sessionId,
          url: contents.getURL(),
          title: contents.getTitle(),
          loading: page.loading,
          canGoBack: contents.navigationHistory.canGoBack(),
          canGoForward: contents.navigationHistory.canGoForward(),
          showReason: page.showReason,
        };
      }),
      approvals: [...this.approvals.values()].map(({ id, sessionId, site }) => ({ id, sessionId, site })),
    };
  }

  /** Moves the session's view into the main window at `bounds`. */
  attach(sessionId: string, bounds: AgentBrowserBounds): void {
    const page = this.pages.get(sessionId);
    const window = this.options.getMainWindow();
    if (!page || !window) return;
    if (page.shownIn !== window) {
      const from = page.shownIn ?? this.host;
      if (from && !from.isDestroyed()) from.contentView.removeChildView(page.view);
      window.contentView.addChildView(page.view);
      page.shownIn = window;
      // On screen the page follows the pane's real size.
      void this.send(page, "Emulation.clearDeviceMetricsOverride").catch(() => undefined);
    }
    this.setBounds(sessionId, bounds);
    if (page.showReason !== null) {
      page.showReason = null;
      this.options.clearChip(sessionId, SHOW_CHIP_KEY);
    }
    this.publish();
  }

  setBounds(sessionId: string, bounds: AgentBrowserBounds): void {
    const page = this.pages.get(sessionId);
    if (!page?.shownIn) return;
    page.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    });
  }

  /** Back to the hidden window; the page keeps running for the agent. */
  detach(sessionId: string): void {
    const page = this.pages.get(sessionId);
    if (!page?.shownIn) return;
    if (!page.shownIn.isDestroyed()) page.shownIn.contentView.removeChildView(page.view);
    page.shownIn = null;
    this.hide(page);
    void this.send(page, "Emulation.setDeviceMetricsOverride", { ...HIDDEN_VIEWPORT, deviceScaleFactor: 1, mobile: false }).catch(() => undefined);
    this.publish();
  }

  /** The user typed an address. It is their own call, so the host is allowed for this session. */
  async navigateByUser(sessionId: string, rawUrl: string): Promise<void> {
    const page = this.requirePage(sessionId);
    const url = normalizeUrl(rawUrl);
    const verdict = this.classify(page, url);
    if (verdict.kind === "blocked") throw new BrowserError(verdict.reason);
    if (verdict.kind === "ask") page.allowedOnce.add(verdict.site);
    void this.load(page, url);
  }

  back(sessionId: string): void {
    this.pages.get(sessionId)?.view.webContents.navigationHistory.goBack();
  }

  forward(sessionId: string): void {
    this.pages.get(sessionId)?.view.webContents.navigationHistory.goForward();
  }

  reload(sessionId: string): void {
    this.pages.get(sessionId)?.view.webContents.reload();
  }

  answerApproval(id: string, answer: AgentBrowserApprovalAnswer): void {
    this.settleApproval(id, answer);
  }

  /** Signs every session out: cookies, storage and cache of the shared profile. */
  async clearData(): Promise<void> {
    const profile = electronSession.fromPartition(AGENT_BROWSER_PARTITION);
    await profile.clearStorageData();
    await profile.clearCache();
  }

  dispose(): void {
    for (const sessionId of [...this.pages.keys()]) this.close(sessionId);
    if (this.host && !this.host.isDestroyed()) this.host.destroy();
    this.host = null;
  }

  // ── Pages ────────────────────────────────────────────────────────────────────────────────────

  private requirePage(sessionId: string): Page {
    const page = this.pages.get(sessionId);
    if (!page) throw new BrowserError("이 세션은 아직 브라우저를 열지 않았습니다. browser_open으로 먼저 페이지를 여세요.");
    return page;
  }

  private prepareProfile(): void {
    if (this.profileReady) return;
    this.profileReady = true;
    const profile = electronSession.fromPartition(AGENT_BROWSER_PARTITION);
    // Sites sniff the app's name out of the default agent string and serve a degraded page, or none.
    profile.setUserAgent(profile.getUserAgent().replace(/ (?:Electron|multi-cli-work)\/\S+/gi, ""));
    profile.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    profile.setPermissionCheckHandler(() => false);
    profile.on("will-download", (event) => event.preventDefault());
  }

  private async pageFor(sessionId: string): Promise<Page> {
    if (!this.options.enabled()) throw new BrowserError("인앱 브라우저가 설정에서 꺼져 있습니다.");
    const existing = this.pages.get(sessionId);
    if (existing) return existing;
    if (this.options.cwdOf(sessionId) === null) throw new BrowserError(`알 수 없는 세션: ${sessionId}`);
    this.prepareProfile();
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: AGENT_BROWSER_PARTITION,
        // A hidden page must keep its timers and animation frames, or it never finishes rendering.
        backgroundThrottling: false,
      },
    });
    view.setBackgroundColor("#ffffff");
    const page: Page = {
      sessionId,
      view,
      logs: [],
      allowedOnce: new Set(),
      shownIn: null,
      documentStatus: null,
      loading: false,
      showReason: null,
      debuggerReady: null,
      detour: null,
      requests: new Map(),
    };
    this.pages.set(sessionId, page);
    this.hide(page);
    this.wire(page);
    try {
      // A debugger command sent before the first load never answers.
      await view.webContents.loadURL("about:blank");
      await this.ensureDebugger(page);
    } catch (error) {
      this.close(sessionId);
      throw error;
    }
    this.publish();
    return page;
  }

  private hide(page: Page): void {
    if (!this.host || this.host.isDestroyed()) {
      this.host = new BaseWindow({ show: false, width: HIDDEN_VIEWPORT.width, height: HIDDEN_VIEWPORT.height, skipTaskbar: true, focusable: false });
    }
    this.host.contentView.addChildView(page.view);
    page.view.setBounds({ x: 0, y: 0, ...HIDDEN_VIEWPORT });
  }

  private releaseHostIfEmpty(): void {
    if (this.pages.size > 0 || !this.host) return;
    if (!this.host.isDestroyed()) this.host.destroy();
    this.host = null;
  }

  private wire(page: Page): void {
    const contents = page.view.webContents;
    const guard = (event: { preventDefault(): void }, url: string) => {
      const verdict = this.classify(page, url);
      if (verdict.kind === "free") return;
      event.preventDefault();
      if (verdict.kind === "blocked") {
        this.log(page, { kind: "request", level: "error", text: `이동을 막았습니다 — ${verdict.reason}`, url });
        return;
      }
      // A link or a redirect to a host the user has not allowed: ask, then go there if they agree.
      this.detourTo(page, url);
    };
    contents.on("will-navigate", (event) => guard(event, event.url));
    contents.on("will-redirect", (event) => {
      if (event.isMainFrame) guard(event, event.url);
    });
    // One page per session: what would open a window opens here instead, under the same rules.
    contents.setWindowOpenHandler(({ url }) => {
      const verdict = this.classify(page, url);
      if (verdict.kind !== "blocked") this.detourTo(page, url);
      return { action: "deny" };
    });
    contents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      page.logs.length = 0;
      page.requests.clear();
      page.documentStatus = null;
    });
    contents.on("did-start-loading", () => {
      page.loading = true;
      this.publish();
    });
    contents.on("did-stop-loading", () => {
      page.loading = false;
      this.publish();
    });
    contents.on("did-navigate-in-page", () => this.publish());
    contents.on("page-title-updated", () => this.publish());
    contents.on("render-process-gone", (_event, details) => {
      this.log(page, { kind: "exception", level: "error", text: `페이지 프로세스가 죽었습니다 (${details.reason})` });
    });
    contents.debugger.on("message", (_event, method, params) => this.onDebuggerMessage(page, method, params as Record<string, never>));
  }

  private onDebuggerMessage(page: Page, method: string, params: Record<string, any>): void {
    if (method === "Runtime.consoleAPICalled") {
      const text = (params.args as Array<{ value?: unknown; description?: string }>)
        .map((arg) => (arg.value !== undefined ? (typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value)) : (arg.description ?? "")))
        .join(" ");
      // Electron's own development-only notice about the page's CSP, not something the page said.
      if (text.startsWith("%cElectron Security Warning")) return;
      const level = params.type === "warning" ? "warn" : String(params.type);
      this.log(page, { kind: "console", level, text });
    } else if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails ?? {};
      const text = details.exception?.description ?? details.text ?? "예외";
      this.log(page, { kind: "exception", level: "error", text: String(text), ...(details.url ? { url: `${details.url}:${details.lineNumber ?? 0}` } : {}) });
    } else if (method === "Network.requestWillBeSent") {
      page.requests.set(params.requestId, `${params.request?.method ?? "GET"} ${params.request?.url ?? ""}`);
      if (page.requests.size > 2_000) page.requests.delete(page.requests.keys().next().value as string);
    } else if (method === "Network.responseReceived") {
      const status = Number(params.response?.status ?? 0);
      // The first document after a main-frame navigation starts is the page itself; frames follow.
      if (params.type === "Document" && page.documentStatus === null) page.documentStatus = status;
      if (status >= 400) {
        this.log(page, { kind: "request", level: "error", text: `${status} ${page.requests.get(params.requestId) ?? params.response?.url ?? ""}` });
      }
    } else if (method === "Network.loadingFailed") {
      if (params.canceled) return;
      this.log(page, { kind: "request", level: "error", text: `${params.errorText ?? "실패"} ${page.requests.get(params.requestId) ?? ""}` });
    }
  }

  private log(page: Page, entry: BrowserLogEntry): void {
    page.logs.push(entry);
    if (page.logs.length > MAX_LOGS) page.logs.splice(0, page.logs.length - MAX_LOGS);
  }

  // ── Where a page may go ──────────────────────────────────────────────────────────────────────

  private classify(page: Page, url: string) {
    const cwd = this.options.cwdOf(page.sessionId);
    return classifyUrl(url, { roots: cwd ? [cwd] : [], allowedSites: [...this.options.allowedSites(), ...page.allowedOnce] });
  }

  /** Resolves when `url` may be loaded; throws with the reason when it may not. */
  private async authorize(page: Page, url: string): Promise<void> {
    const verdict = this.classify(page, url);
    if (verdict.kind === "free") return;
    if (verdict.kind === "blocked") throw new BrowserError(verdict.reason);
    const answer = await this.askUser(page.sessionId, verdict.site);
    if (answer === "deny") throw new BrowserError(`사용자가 ${verdict.site} 열기를 허용하지 않았습니다(거절했거나 5분 안에 답하지 않음). 다른 방법을 찾거나 사용자에게 물어보세요.`);
    if (answer === "allow") await this.options.allowSite(verdict.site);
    else page.allowedOnce.add(verdict.site);
  }

  private askUser(sessionId: string, site: string): Promise<AgentBrowserApprovalAnswer> {
    return new Promise((resolve) => {
      const existing = [...this.approvals.values()].find((approval) => approval.sessionId === sessionId && approval.site === site);
      if (existing) {
        existing.waiters.push(resolve);
        return;
      }
      const id = this.options.idFactory();
      const timer = setTimeout(() => this.settleApproval(id, "deny"), APPROVAL_TIMEOUT_MS);
      this.approvals.set(id, { id, sessionId, site, waiters: [resolve], timer });
      this.options.setChip(sessionId, { key: `browser-ask`, text: `사이트 승인 대기: ${site}`, color: "amber" });
      this.publish();
    });
  }

  private settleApproval(id: string, answer: AgentBrowserApprovalAnswer): void {
    const approval = this.approvals.get(id);
    if (!approval) return;
    this.approvals.delete(id);
    clearTimeout(approval.timer);
    if (![...this.approvals.values()].some((other) => other.sessionId === approval.sessionId)) {
      this.options.clearChip(approval.sessionId, "browser-ask");
    }
    for (const waiter of approval.waiters) waiter(answer);
    this.publish();
  }

  // ── Driving the page ─────────────────────────────────────────────────────────────────────────

  /** Goes to `url` once the user has allowed it. Tool calls in flight wait on `page.detour`. */
  private detourTo(page: Page, url: string): void {
    const detour: Promise<string | null> = this.authorize(page, url)
      .then(() => this.load(page, url))
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        this.log(page, { kind: "request", level: "error", text: `이동을 막았습니다 — ${reason}`, url });
        return reason;
      })
      .finally(() => {
        if (page.detour === detour) page.detour = null;
      });
    page.detour = detour;
  }

  /** Loads `url` and waits for it. Returns why it failed, or null. */
  private async load(page: Page, url: string): Promise<string | null> {
    const contents = page.view.webContents;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        contents.loadURL(url).catch(async (error: unknown) => {
          // A guard stopped a redirect to ask the user; what it led to is the outcome of this load.
          if (!page.detour) throw error;
          const failure = await page.detour;
          if (failure) throw new Error(failure);
        }),
        new Promise<never>((_resolve, reject) => {
          // While the user is being asked about a redirect, the wait is theirs, not the page's.
          timer = setTimeout(() => {
            if (!page.detour) reject(new Error(`${LOAD_TIMEOUT_MS / 1000}초 안에 다 열리지 않았습니다(계속 여는 중일 수 있음)`));
          }, LOAD_TIMEOUT_MS);
        }),
      ]);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Gives a click or a key press time to start a navigation, then waits for the page to stop loading. */
  private async settle(page: Page): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (page.detour) await page.detour;
    const deadline = Date.now() + 10_000;
    while (page.loading && Date.now() < deadline && this.pages.get(page.sessionId) === page) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private ensureDebugger(page: Page): Promise<void> {
    const contents = page.view.webContents;
    if (contents.debugger.isAttached() && page.debuggerReady) return page.debuggerReady;
    page.debuggerReady = (async () => {
      if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
      await contents.debugger.sendCommand("Runtime.enable");
      await contents.debugger.sendCommand("Network.enable");
      await contents.debugger.sendCommand("Page.enable");
      await contents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
      if (!page.shownIn) {
        await contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { ...HIDDEN_VIEWPORT, deviceScaleFactor: 1, mobile: false });
      }
    })();
    page.debuggerReady.catch(() => {
      page.debuggerReady = null;
    });
    return page.debuggerReady;
  }

  private async send(page: Page, method: string, params?: Record<string, unknown>): Promise<unknown> {
    await this.ensureDebugger(page);
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        page.view.webContents.debugger.sendCommand(method, params),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new BrowserError(`페이지가 ${COMMAND_TIMEOUT_MS / 1000}초 동안 응답하지 않았습니다(${method}). browser_open으로 다시 열어 보세요.`)),
            COMMAND_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async evaluateValue(page: Page, expression: string): Promise<unknown> {
    const response = (await this.send(page, "Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
      timeout: EVAL_TIMEOUT_MS,
    })) as { result?: { value?: unknown; description?: string; type?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (response.exceptionDetails) {
      throw new BrowserError(cap(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text ?? "스크립트 오류", 4_000));
    }
    const result = response.result;
    if (result && result.value === undefined && result.type !== "undefined") return result.description ?? null;
    return result?.value;
  }

  private async pressKey(page: Page, combo: string): Promise<void> {
    const parts = combo.split("+").map((part) => part.trim()).filter(Boolean);
    const keyCode = parts.pop();
    if (!keyCode) throw new BrowserError("누를 키가 비어 있습니다.");
    const modifiers = parts.map((part) => part.toLowerCase()).map((part) => (part === "ctrl" ? "control" : part === "cmd" || part === "super" ? "meta" : part));
    for (const modifier of modifiers) {
      if (!["control", "shift", "alt", "meta"].includes(modifier)) throw new BrowserError(`알 수 없는 조합 키: ${modifier}`);
    }
    const contents: WebContents = page.view.webContents;
    const input = { keyCode, modifiers: modifiers as Array<"control" | "shift" | "alt" | "meta"> };
    try {
      contents.sendInputEvent({ type: "keyDown", ...input });
      // Text keys and Enter act on the character event (typing, implicit form submission).
      if (modifiers.every((modifier) => modifier === "shift") && (keyCode.length === 1 || keyCode === "Enter")) {
        contents.sendInputEvent({ type: "char", ...input, keyCode: keyCode === "Enter" ? "\r" : keyCode });
      }
      contents.sendInputEvent({ type: "keyUp", ...input });
    } catch (error) {
      throw new BrowserError(`키를 누를 수 없습니다: ${combo} (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  private publish(): void {
    this.options.publish(this.state());
  }
}
