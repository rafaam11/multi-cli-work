import fs from "node:fs/promises";
import path from "node:path";
import type { AgentBrowserApprovalAnswer, AgentBrowserState } from "../../shared/agent-browser-types";
import { CdpClosedError, type CdpEvent, type CdpPipe } from "./cdp-pipe";
import type { ChromeHost } from "./chrome-host";
import type { BrowserKind } from "./chrome-locator";
import { GOOGLE_ACCOUNT_NOTE, GOOGLE_SIGN_IN_NOTE, isGoogleAccountHost, isGoogleSignInPrompt } from "./google-signin";
import { keyEvents } from "./key-input";
import { classifyUrl, insideRoot, normalizeUrl } from "./origin-policy";
import { focusForTypingExpression, locateExpression, snapshotExpression, type SnapshotOptions } from "./page-snapshot";
import type { DownloadedFile, SessionDownloads } from "./session-downloads";

/**
 * The browser a session drives: one window of a real Chrome, opened the first time the session
 * calls a browser tool and closed when the session goes. A session that never browses costs
 * nothing.
 *
 * One Chrome serves every session (`ChromeHost`), on a profile of its own, so a sign-in is done
 * once. It is reached over a debugging pipe; no port is open. Google refuses sign-in in a browser
 * that is being driven, so the user signs in from a separate window with no debugger attached
 * (`openLogin`), and a session's page that lands on Google's sign-in screen is left untouched.
 *
 * A session's window sits off-screen until the user asks to see it: a minimised window cannot be
 * captured, an off-screen one can. While off-screen the page gets a fixed viewport and emulated
 * focus, so it behaves as if it were in front of someone. Where a page may go is decided by
 * `origin-policy`, enforced on every main-frame request before it leaves (`Fetch`).
 */

const HIDDEN_VIEWPORT = { width: 1280, height: 800 };
const OFFSCREEN_BOUNDS = { left: -32000, top: -32000, width: 1300, height: 900 };
const SHOWN_BOUNDS = { left: 80, top: 60, width: 1300, height: 900 };
const DOCUMENT_REQUESTS = { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] };
const MAX_LOGS = 200;
const LOAD_TIMEOUT_MS = 30_000;
const APPROVAL_TIMEOUT_MS = 5 * 60_000;
const EVAL_TIMEOUT_MS = 15_000;
/** A page that stops answering must fail the tool call, not hang it: the agent can reload or reopen. */
const COMMAND_TIMEOUT_MS = 25_000;
const WINDOW_CHECK_MS = 2_000;
/** How long a tool call waits on the user before it answers "waiting" and leaves the rest to a notice. */
const APPROVAL_REPLY_MS = 15_000;
const WAITING_NOTE =
  "사용자의 승인을 기다리는 중입니다. 결과는 이 세션의 프롬프트로 알립니다. 그때까지 이 페이지가 필요 없는 일을 하거나 턴을 끝내고 기다리세요.";
const POPUP_FIRST_REQUEST_MS = 5_000;
const MAX_RESULT_CHARS = 20_000;
const SHOW_CHIP_KEY = "browser";
const ASK_CHIP_KEY = "browser-ask";
const POPUP_CHIP_KEY = "browser-popup";
const DOWNLOAD_CHIP_KEY = "browser-download";
const DOWNLOAD_SETTLE_MS = 3_000;
const POPUP_BOUNDS = { left: 120, top: 90, width: 520, height: 700 };
const LOGIN_START_URL = "https://accounts.google.com/";
const CLOSED_MESSAGE = "브라우저가 닫혔습니다. browser_open으로 다시 여세요.";
const LOGIN_OPEN_MESSAGE = "사용자가 로그인 창을 쓰는 중입니다. 사용자가 그 창을 닫은 뒤 browser_open으로 다시 여세요.";

export interface BrowserLogEntry {
  kind: "console" | "exception" | "request";
  level: string;
  text: string;
  url?: string;
}

interface WindowBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  windowState?: string;
}

interface Page {
  sessionId: string;
  pipe: CdpPipe;
  targetId: string;
  /** The CDP session attached to the page's target. */
  cdp: string;
  windowId: number;
  url: string;
  title: string;
  loading: boolean;
  /** The window is in front of the user (not off-screen, not minimised). */
  visible: boolean;
  /** Where the window was when the user last had it out. */
  shownBounds: WindowBounds | null;
  logs: BrowserLogEntry[];
  /** Hosts allowed for this session only ("이번만"). */
  allowedOnce: Set<string>;
  documentStatus: number | null;
  /** Why the agent asked the user to look, until they bring the window out. */
  showReason: string | null;
  /** Requests held while the user is asked. Their wait is not the page's, so time limits pause. */
  asking: number;
  /** Navigations still being decided or carried out on the user's answer; tool calls wait on them. */
  pending: Set<Promise<unknown>>;
  /** Why the guard last cut a navigation, for the load that was waiting on it. */
  blockReason: string | null;
  idleWaiters: Array<() => void>;
  /** How many times the session has asked to open an address here. A late approval must not undo a newer one. */
  opens: number;
  /** Frames inside the page, so what a frame downloads is the page's. */
  frames: Set<string>;
  /** Downloads this page has started, ever. A navigation that "failed" while this grew was a download. */
  downloadsBegun: number;
  downloadChip: boolean;
  /** The window was brought out because the session asked; the session hears when it goes back. */
  shownOnRequest: boolean;
  /** A dialog left for the user to answer, while the window is out. */
  dialog: { type: string; message: string } | null;
  requests: Map<string, string>;
  /** Rejects when the page is dropped, so a command waiting on a window that is gone fails at once. */
  gone: Promise<never>;
  fail(error: Error): void;
}

/** What the user said, or `closed`: the window went away before they said anything. */
type ApprovalOutcome = AgentBrowserApprovalAnswer | "closed";

interface PendingApproval {
  id: string;
  sessionId: string;
  site: string;
  waiters: Array<(answer: ApprovalOutcome) => void>;
  /** Grows each time a call starts waiting on this question, so a call can tell its own from older ones. */
  seq: number;
  /** A tool call has answered "waiting" for this one: the session is owed its outcome, once. */
  announce: boolean;
  timer: NodeJS.Timeout;
}

interface Popup {
  opener: Page;
  targetId: string;
  timer: NodeJS.Timeout;
}

export type SessionChrome = Pick<ChromeHost, "mode" | "browser" | "connect" | "openLogin" | "stop" | "clearProfile">;

export interface AgentBrowserOptions {
  chrome: SessionChrome;
  /** Which browser would be used, for the settings page. Null: none found. */
  browserKind(): BrowserKind | null;
  /** The session's working directory — the folder whose files it may open. Null for an unknown session. */
  cwdOf(sessionId: string): string | null;
  enabled(): boolean;
  allowedSites(): readonly string[];
  /** Adds a host to the saved list. */
  allowSite(site: string): Promise<void>;
  screenshotDir: string;
  /** Where downloads are kept, a folder per session, outside any synced drive. */
  downloads: SessionDownloads;
  setChip(sessionId: string, chip: { key: string; text: string; color: "amber" | "blue" }): void;
  clearChip(sessionId: string, key: string): void;
  publish(state: AgentBrowserState): void;
  /** Puts a line in the session's prompt: the outcome of something the user was asked, after the tool call had answered. */
  notify(sessionId: string, text: string): void;
  /** False for a session that cannot read a notice (a shell). Its calls wait for the user instead. */
  canNotify(sessionId: string): boolean;
  idFactory(): string;
}

interface Waiting {
  pending?: "site-approval";
  site?: string;
  note?: string;
}

class BrowserError extends Error {}

const safeName = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_");
const cap = (text: string, limit = MAX_RESULT_CHARS) => (text.length > limit ? `${text.slice(0, limit)}… (${text.length - limit}자 잘림)` : text);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class AgentBrowser {
  private readonly pages = new Map<string, Page>();
  private readonly byCdp = new Map<string, Page>();
  private readonly opening = new Map<string, Promise<Page>>();
  private readonly approvals = new Map<string, PendingApproval>();
  private readonly popups = new Map<string, Popup>();
  /**
   * Google sign-in popups left open for the user, by CDP session. An app's "Sign in with Google"
   * hands its result back to the window that opened it, so this one popup has to stay a popup.
   * It is the user's to act in; no session tool reaches it.
   */
  private readonly googlePopups = new Map<string, { opener: Page; targetId: string }>();
  /** The pipe whose events are wired up, and the one-time setup sent over it. */
  private wired: { pipe: CdpPipe; ready: Promise<void> } | null = null;
  /** Windows being created right now. A new tab with no opener is ours only while this is above zero. */
  private creating = 0;
  private readonly unclaimed = new Map<string, string>();
  private readonly claimWaiters = new Map<string, { resolve(cdp: string): void; reject(error: Error): void }>();
  private disposed = false;
  /** Sessions that closed their browser while its window was still being made. */
  private readonly cancelled = new Set<string>();
  /** Targets of windows that closed a moment ago: a popup they opened on the way out is not the user's. */
  private readonly retired = new Set<string>();
  private windowCheck: NodeJS.Timeout | null = null;
  /** Sessions whose browser the sign-in window closed; they hear when that window is gone. */
  private readonly awaitingLogin = new Set<string>();
  private approvalSeq = 0;
  private loginWasOpen = false;

  constructor(private readonly options: AgentBrowserOptions) {}

  // ── What the session's tools call ────────────────────────────────────────────────────────────

  async open(sessionId: string, rawUrl: string) {
    const url = normalizeUrl(rawUrl);
    const page = await this.pageFor(sessionId);
    const since = this.approvalSeq;
    page.opens += 1;
    const work = this.openNow(page, url, page.opens);
    const waiting = this.askedTooLong(page, since);
    try {
      const first = await Promise.race([work.then((result) => ({ result })), waiting.promise.then((site) => ({ site }))]);
      if ("result" in first) return first.result;
      // The user has not answered yet. The call answers now; their answer reaches the session as a notice.
      work.catch(() => undefined);
      return { pending: "site-approval" as const, site: first.site, note: WAITING_NOTE };
    } finally {
      waiting.cancel();
    }
  }

  private async openNow(page: Page, url: string, turn: number) {
    await this.authorize(page, url);
    // Approved after the session had moved on: the page it is working on now stays where it is.
    if (page.opens !== turn) throw new BrowserError("그사이 다른 주소를 열어서 이 주소로는 이동하지 않았습니다.");
    const begun = page.downloadsBegun;
    let failure = await this.load(page, url);
    // An address that answers with a file aborts the navigation. That is a download, not an error.
    // Chrome reports the download a moment after it reports the aborted navigation.
    if (failure?.includes("ERR_ABORTED")) {
      const soon = Date.now() + 1_000;
      while (page.downloadsBegun === begun && Date.now() < soon) await sleep(25);
    }
    if (failure && page.downloadsBegun > begun) {
      failure = null;
      const deadline = Date.now() + DOWNLOAD_SETTLE_MS;
      while (Date.now() < deadline && this.options.downloads.list(page.sessionId).some((file) => file.state === "receiving")) await sleep(50);
    }
    // The window went away while the page was loading: that is the outcome, not a slow page.
    if (this.pages.get(page.sessionId) !== page) throw new BrowserError(CLOSED_MESSAGE);
    await this.refresh(page);
    return {
      url: page.url,
      title: page.title,
      status: page.documentStatus,
      ...(failure ? { loadError: failure } : {}),
      consoleErrors: page.logs.filter((entry) => entry.level === "error").length,
      ...(isGoogleSignInPrompt(page.url) ? { note: GOOGLE_SIGN_IN_NOTE } : {}),
      ...this.freshDownloads(page.sessionId),
    };
  }

  /** Files that finished downloading since the session was last told. Paths only, never contents. */
  private freshDownloads(sessionId: string): { downloads?: DownloadedFile[] } {
    const files = this.options.downloads.takeNew(sessionId);
    return files.length > 0 ? { downloads: files } : {};
  }

  /** Every file this session's browser has downloaded, and the folder they are in. */
  async downloads(sessionId: string): Promise<{ folder: string; files: DownloadedFile[] }> {
    this.options.downloads.takeNew(sessionId);
    this.clearDownloadChip(sessionId);
    return { folder: this.options.downloads.dirOf(sessionId), files: await this.options.downloads.listWithDisk(sessionId) };
  }

  private clearDownloadChip(sessionId: string): void {
    const page = this.pages.get(sessionId);
    if (page) page.downloadChip = false;
    this.options.clearChip(sessionId, DOWNLOAD_CHIP_KEY);
  }

  /**
   * Resolves with the site once a question this call raised (asked after `since`) has been before
   * the user for APPROVAL_REPLY_MS, and marks it as owing the session its outcome. Never resolves
   * for a session that cannot be sent a notice: its call waits, as it always did.
   */
  private askedTooLong(page: Page, since: number): { promise: Promise<string>; cancel(): void } {
    let clock: NodeJS.Timeout | undefined;
    const promise = new Promise<string>((resolve) => {
      if (!this.options.canNotify(page.sessionId)) return;
      const tick = 250;
      let waited = 0;
      clock = setInterval(() => {
        const approval = [...this.approvals.values()].find((candidate) => candidate.sessionId === page.sessionId && candidate.seq > since);
        waited = approval ? waited + tick : 0;
        if (!approval || waited < APPROVAL_REPLY_MS) return;
        approval.announce = true;
        resolve(approval.site);
      }, tick);
    });
    return { promise, cancel: () => clearInterval(clock) };
  }

  /** A line for the session's prompt. Fixed wording and a host name only: nothing a page wrote goes in. */
  private tell(sessionId: string, text: string): void {
    if (this.options.canNotify(sessionId)) this.options.notify(sessionId, text.replace(/\s+/g, " ").slice(0, 300));
  }

  async snapshot(sessionId: string, selector: string | null, options: SnapshotOptions = { main: false, from: 0 }) {
    const page = this.requirePage(sessionId);
    const result = (await this.evaluateValue(page, snapshotExpression(selector, options))) as { error?: string };
    if (result?.error) throw new BrowserError(result.error);
    await this.refresh(page);
    return isGoogleSignInPrompt(page.url) ? { ...result, note: GOOGLE_SIGN_IN_NOTE } : result;
  }

  async click(sessionId: string, ref: number) {
    const page = await this.pageForInput(sessionId);
    const mark = this.mark(page);
    // Draw first, then look: what is located must be where the click will land.
    await this.painted(page);
    const target = (await this.evaluateValue(page, locateExpression(ref))) as { error?: string; x: number; y: number; tag: string; coveredBy?: string };
    if (target.error) throw new BrowserError(target.error);
    const before = page.url;
    await this.send(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send(page, "Input.dispatchMouseEvent", { type, x: target.x, y: target.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
    }
    const waiting = await this.settle(page, mark);
    return {
      clicked: target.tag,
      ...(target.coveredBy ? { coveredBy: target.coveredBy } : {}),
      ...(page.url !== before ? { navigatedTo: page.url } : {}),
      ...waiting,
      ...this.freshDownloads(sessionId),
    };
  }

  async type(sessionId: string, ref: number, text: string, submit: boolean, clear: boolean) {
    const page = await this.pageForInput(sessionId);
    const focused = (await this.evaluateValue(page, focusForTypingExpression(ref, clear))) as { error?: string };
    if (focused.error) throw new BrowserError(focused.error);
    if (clear && text === "") await this.pressKey(page, "Delete");
    else await this.send(page, "Input.insertText", { text });
    let waiting: Waiting = {};
    if (submit) {
      const mark = this.mark(page);
      await this.pressKey(page, "Enter");
      waiting = await this.settle(page, mark);
    }
    return { typed: text.length, submitted: submit, url: page.url, ...waiting, ...this.freshDownloads(sessionId) };
  }

  async key(sessionId: string, combo: string) {
    const page = await this.pageForInput(sessionId);
    const mark = this.mark(page);
    await this.pressKey(page, combo);
    const waiting = await this.settle(page, mark);
    return { pressed: combo, url: page.url, ...waiting, ...this.freshDownloads(sessionId) };
  }

  async evaluate(sessionId: string, expression: string) {
    const page = await this.pageForInput(sessionId);
    const value = await this.evaluateValue(page, expression);
    const text = value === undefined ? "undefined" : JSON.stringify(value, null, 2);
    return { result: cap(text ?? "undefined") };
  }

  /**
   * Chooses a file in a file input. Only the session's own folder and what its browser downloaded
   * may be sent: a page must not be able to talk a session into uploading the user's other files.
   */
  async upload(sessionId: string, ref: number, filePath: string) {
    const page = await this.pageForInput(sessionId);
    const cwd = this.options.cwdOf(sessionId);
    const roots = [...(cwd ? [cwd] : []), this.options.downloads.dirOf(sessionId)];
    const wanted = path.resolve(cwd ?? roots[0], filePath);
    const allowed = (candidate: string) => roots.some((root) => insideRoot(candidate, root, process.platform));
    if (!allowed(wanted)) throw new BrowserError("세션 폴더 밖의 파일은 올릴 수 없습니다.");
    // A link inside the folder must not lead out of it.
    const real = await fs.realpath(wanted).catch(() => null);
    const size = real ? await fs.stat(real).then((stat) => (stat.isFile() ? stat.size : null), () => null) : null;
    if (real === null || size === null) throw new BrowserError(`올릴 파일이 없습니다: ${filePath}`);
    const realRoots = await Promise.all(roots.map((root) => fs.realpath(root).catch(() => root)));
    if (!realRoots.some((root) => insideRoot(real, root, process.platform))) throw new BrowserError("세션 폴더 밖의 파일은 올릴 수 없습니다.");

    const element = `(window.__mcwRefs && window.__mcwRefs[${ref}])`;
    const kind = await this.evaluateValue(page, `(function (e) { return !e || !e.isConnected ? "gone" : e.tagName === "INPUT" && e.type === "file" ? "file-input" : "other"; })(${element})`);
    if (kind === "gone") throw new BrowserError(`[${ref}] 요소가 더는 없습니다. browser_snapshot을 다시 받으세요.`);
    if (kind !== "file-input") throw new BrowserError(`[${ref}] 요소는 파일을 고르는 입력이 아닙니다.`);
    const handle = await this.send<{ result?: { objectId?: string } }>(page, "Runtime.evaluate", { expression: element, returnByValue: false });
    if (!handle.result?.objectId) throw new BrowserError(`[${ref}] 요소를 찾지 못했습니다. browser_snapshot을 다시 받으세요.`);
    // The path that was checked is the one Chrome is given.
    await this.send(page, "DOM.setFileInputFiles", { files: [real], objectId: handle.result.objectId });
    return { uploaded: path.basename(wanted), size };
  }

  logs(sessionId: string, clear: boolean) {
    const page = this.requirePage(sessionId);
    const entries = page.logs.map((entry) => ({ ...entry, text: cap(entry.text, 2_000) }));
    if (clear) page.logs.length = 0;
    return { url: page.url, entries };
  }

  async screenshot(sessionId: string, fullPage: boolean) {
    const page = this.requirePage(sessionId);
    await this.makeCapturable(page);
    let clip: Record<string, number> | undefined;
    if (fullPage) {
      const metrics = await this.send<{ cssContentSize: { width: number; height: number } }>(page, "Page.getLayoutMetrics");
      clip = { x: 0, y: 0, width: Math.ceil(metrics.cssContentSize.width), height: Math.min(Math.ceil(metrics.cssContentSize.height), 12_000), scale: 1 };
    }
    const shot = await this.send<{ data: string }>(page, "Page.captureScreenshot", {
      format: "png",
      ...(clip ? { clip, captureBeyondViewport: true } : {}),
    });
    const directory = path.join(this.options.screenshotDir, safeName(sessionId));
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, `${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
    await fs.writeFile(file, Buffer.from(shot.data, "base64"));
    return { path: file, url: page.url };
  }

  /** The agent asks the user to look: a sign-in, a captcha, something only a person can do. */
  requestShow(sessionId: string, reason: string) {
    const page = this.requirePage(sessionId);
    if (page.visible) return { shown: true, note: "사용자가 이미 이 세션의 브라우저 창을 보고 있습니다." };
    page.showReason = reason;
    this.options.setChip(sessionId, { key: SHOW_CHIP_KEY, text: `브라우저 확인: ${reason.slice(0, 40)}`, color: "blue" });
    this.publish();
    return {
      shown: false,
      note: isGoogleSignInPrompt(page.url)
        ? "사용자에게 구글 로그인이 필요하다고 알렸습니다. 사용자가 로그인 창을 열면 이 브라우저는 닫힙니다. 로그인 창이 닫히면 프롬프트로 알립니다. 그때 browser_open으로 다시 여세요."
        : "사용자에게 브라우저 창을 꺼내 달라고 알렸습니다. 사용자가 창을 보고 다시 숨기면 프롬프트로 알립니다. 그때까지 기다리세요.",
    };
  }

  /** Closes a session's browser window. Sign-ins stay in the profile; screenshots stay until the session is removed. */
  close(sessionId: string): { closed: boolean } {
    const page = this.pages.get(sessionId);
    if (!page) {
      if (this.opening.has(sessionId)) this.cancelled.add(sessionId);
      return { closed: false };
    }
    // The session closed it itself: it needs no notice that it did.
    this.drop(page, true);
    page.pipe.send("Target.closeTarget", { targetId: page.targetId }).catch(() => undefined);
    return { closed: true };
  }

  /** The session is gone for good: its browser and what it captured go with it. */
  async forget(sessionId: string): Promise<void> {
    this.close(sessionId);
    await fs.rm(path.join(this.options.screenshotDir, safeName(sessionId)), { recursive: true, force: true }).catch(() => undefined);
    const receiving = await this.options.downloads.forget(sessionId);
    for (const guid of receiving) this.wired?.pipe.send("Browser.cancelDownload", { guid }).catch(() => undefined);
  }

  // ── What the user's side calls ───────────────────────────────────────────────────────────────

  state(): AgentBrowserState {
    return {
      pages: [...this.pages.values()].map((page) => ({
        sessionId: page.sessionId,
        url: page.url,
        title: page.title,
        loading: page.loading,
        visible: page.visible,
        showReason: page.showReason,
        needsGoogleSignIn: !page.loading && isGoogleSignInPrompt(page.url),
      })),
      approvals: [...this.approvals.values()].map(({ id, sessionId, site }) => ({ id, sessionId, site })),
      loginOpen: this.options.chrome.mode === "login",
      browser: this.options.browserKind(),
    };
  }

  /** Brings the session's window in front of the user, or sends it back off-screen. */
  async toggleWindow(sessionId: string): Promise<void> {
    const page = this.pages.get(sessionId);
    if (!page) return;
    if (page.visible) {
      await this.hideWindow(page);
      return;
    }
    const current = await this.windowBounds(page);
    if (current.windowState && current.windowState !== "normal") await this.setWindowBounds(page, { windowState: "normal" });
    await this.setWindowBounds(page, page.shownBounds ?? SHOWN_BOUNDS);
    // In front of a person the page follows the window's real size.
    await this.send(page, "Emulation.clearDeviceMetricsOverride").catch(() => undefined);
    await this.send(page, "Page.bringToFront").catch(() => undefined);
    page.visible = true;
    if (page.showReason !== null) {
      page.showReason = null;
      page.shownOnRequest = true;
      this.options.clearChip(sessionId, SHOW_CHIP_KEY);
    }
    this.publish();
  }

  /**
   * Opens the sign-in window: the same profile with no debugger attached. Every session's window
   * closes first, because one profile runs in one Chrome.
   */
  async openLogin(): Promise<void> {
    const browsing = [...this.pages.keys()];
    await this.options.chrome.openLogin(LOGIN_START_URL);
    for (const sessionId of browsing) this.awaitingLogin.add(sessionId);
    this.publish();
  }

  answerApproval(id: string, answer: AgentBrowserApprovalAnswer): void {
    this.settleApproval(id, answer);
  }

  /** Signs every session out: closes Chrome and deletes its profile. */
  async clearData(): Promise<void> {
    await this.options.chrome.clearProfile();
  }

  /** Chrome stopped being driven — it crashed, was updated, or we closed it. Every window went with it. */
  drivingLost(): void {
    this.wired = null;
    for (const popup of this.popups.values()) clearTimeout(popup.timer);
    this.popups.clear();
    for (const popup of this.googlePopups.values()) this.options.clearChip(popup.opener.sessionId, POPUP_CHIP_KEY);
    this.googlePopups.clear();
    this.unclaimed.clear();
    this.options.downloads.failReceiving();
    for (const waiter of [...this.claimWaiters.values()]) waiter.reject(new BrowserError(CLOSED_MESSAGE));
    for (const page of [...this.pages.values()]) this.drop(page);
    this.publish();
  }

  /** The host switched between driving, the sign-in window, and stopped. */
  modeChanged(): void {
    const loginOpen = this.options.chrome.mode === "login";
    if (this.loginWasOpen && !loginOpen) {
      for (const sessionId of this.awaitingLogin) this.tell(sessionId, "[browser] 로그인 창이 닫혔습니다. browser_open으로 다시 여세요.");
      this.awaitingLogin.clear();
    }
    this.loginWasOpen = loginOpen;
    this.publish();
  }

  async dispose(): Promise<void> {
    // A tool call that arrives while the app is quitting must not start a Chrome nobody will stop.
    this.disposed = true;
    for (const page of [...this.pages.values()]) this.drop(page, true);
    this.stopWindowCheck();
    await this.options.chrome.stop();
  }

  // ── Pages ────────────────────────────────────────────────────────────────────────────────────

  private requirePage(sessionId: string): Page {
    const page = this.pages.get(sessionId);
    if (!page && this.options.chrome.mode === "login") throw new BrowserError(LOGIN_OPEN_MESSAGE);
    if (!page) throw new BrowserError("이 세션은 아직 브라우저를 열지 않았습니다. browser_open으로 먼저 페이지를 여세요.");
    if (page.downloadChip) this.clearDownloadChip(sessionId);
    return page;
  }

  /** The page, for a tool that acts on it. Refused on Google's sign-in screen: that is the user's to fill in. */
  private async pageForInput(sessionId: string): Promise<Page> {
    const page = this.requirePage(sessionId);
    await this.refresh(page);
    if (isGoogleSignInPrompt(page.url)) throw new BrowserError(GOOGLE_SIGN_IN_NOTE);
    if (isGoogleAccountHost(page.url)) throw new BrowserError(GOOGLE_ACCOUNT_NOTE);
    return page;
  }

  private pageFor(sessionId: string): Promise<Page> {
    if (this.disposed) return Promise.reject(new BrowserError("앱을 끝내는 중입니다."));
    if (!this.options.enabled()) return Promise.reject(new BrowserError("세션 브라우저가 설정에서 꺼져 있습니다."));
    const existing = this.pages.get(sessionId);
    if (existing) return Promise.resolve(existing);
    if (this.options.cwdOf(sessionId) === null) return Promise.reject(new BrowserError(`알 수 없는 세션: ${sessionId}`));
    let opening = this.opening.get(sessionId);
    if (!opening) {
      opening = this.createPage(sessionId)
        .then((page) => {
          if (!this.cancelled.has(sessionId)) return page;
          this.close(sessionId);
          throw new BrowserError(CLOSED_MESSAGE);
        })
        .finally(() => {
          this.opening.delete(sessionId);
          this.cancelled.delete(sessionId);
        });
      this.opening.set(sessionId, opening);
    }
    return opening;
  }

  private async connection(): Promise<CdpPipe> {
    const pipe = await this.options.chrome.connect();
    if (this.wired?.pipe !== pipe) {
      pipe.on((event) => this.onEvent(pipe, event));
      const ready = (async () => {
        await pipe.send("Target.setDiscoverTargets", { discover: true }, undefined, COMMAND_TIMEOUT_MS);
        // Every new tab stops before its first request, so a popup cannot slip past the site rules.
        await pipe.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, undefined, COMMAND_TIMEOUT_MS);
        // Files arrive under random names in one folder and are moved to their session's when complete.
        await pipe.send(
          "Browser.setDownloadBehavior",
          { behavior: "allowAndName", downloadPath: this.options.downloads.incomingDir, eventsEnabled: true },
          undefined,
          COMMAND_TIMEOUT_MS,
        );
      })();
      const wired = { pipe, ready };
      this.wired = wired;
      // A setup that failed must be tried again by the next call, not remembered.
      ready.catch(() => {
        if (this.wired === wired) this.wired = null;
      });
    }
    await this.wired.ready;
    return pipe;
  }

  private async createPage(sessionId: string): Promise<Page> {
    const pipe = await this.connection();
    let targetId: string;
    let cdp: string;
    this.creating += 1;
    try {
      // Born off-screen and in the background: the window the user is typing in keeps the focus.
      ({ targetId } = await pipe.send<{ targetId: string }>(
        "Target.createTarget",
        { url: "about:blank", newWindow: true, background: true, ...OFFSCREEN_BOUNDS },
        undefined,
        COMMAND_TIMEOUT_MS,
      ));
      cdp = await this.claim(targetId);
    } finally {
      this.creating -= 1;
      if (this.creating === 0) {
        for (const session of this.unclaimed.values()) this.release(pipe, session);
        this.unclaimed.clear();
      }
    }
    let fail: (error: Error) => void = () => undefined;
    const gone = new Promise<never>((_resolve, reject) => (fail = reject));
    gone.catch(() => undefined);
    const page: Page = {
      gone,
      fail,
      sessionId,
      pipe,
      targetId,
      cdp,
      windowId: 0,
      url: "about:blank",
      title: "",
      loading: false,
      visible: false,
      shownBounds: null,
      logs: [],
      allowedOnce: new Set(),
      documentStatus: null,
      showReason: null,
      asking: 0,
      pending: new Set(),
      blockReason: null,
      idleWaiters: [],
      dialog: null,
      shownOnRequest: false,
      opens: 0,
      frames: new Set(),
      downloadsBegun: 0,
      downloadChip: false,
      requests: new Map(),
    };
    this.pages.set(sessionId, page);
    this.byCdp.set(cdp, page);
    try {
      // The guard goes in while the tab is still held; only then may it run.
      await this.send(page, "Fetch.enable", DOCUMENT_REQUESTS);
      this.send(page, "Runtime.runIfWaitingForDebugger").catch(() => undefined);
      await this.send(page, "Page.enable");
      await this.send(page, "Runtime.enable");
      await this.send(page, "Network.enable");
      await this.send(page, "Emulation.setFocusEmulationEnabled", { enabled: true });
      await this.send(page, "Emulation.setDeviceMetricsOverride", { ...HIDDEN_VIEWPORT, deviceScaleFactor: 1, mobile: false });
      page.windowId = (await pipe.send<{ windowId: number }>("Browser.getWindowForTarget", { targetId }, undefined, COMMAND_TIMEOUT_MS)).windowId;
    } catch (error) {
      this.close(sessionId);
      throw this.translate(error);
    }
    this.startWindowCheck();
    this.publish();
    return page;
  }

  /** The CDP session auto-attached to a tab we created. */
  private claim(targetId: string): Promise<string> {
    const ready = this.unclaimed.get(targetId);
    if (ready) {
      this.unclaimed.delete(targetId);
      return Promise.resolve(ready);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.claimWaiters.delete(targetId);
        reject(new BrowserError("새 브라우저 창에 연결하지 못했습니다. 다시 시도하세요."));
      }, COMMAND_TIMEOUT_MS);
      const settle = () => {
        clearTimeout(timer);
        this.claimWaiters.delete(targetId);
      };
      this.claimWaiters.set(targetId, {
        resolve: (cdp) => {
          settle();
          resolve(cdp);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
    });
  }

  /** Lets a tab that is not ours run, and stops listening to it. */
  private release(pipe: CdpPipe, session: string): void {
    pipe.send("Runtime.runIfWaitingForDebugger", {}, session).catch(() => undefined);
    pipe.send("Target.detachFromTarget", { sessionId: session }).catch(() => undefined);
  }

  /** Forgets a page whose window is gone or going. Does not talk to the browser. */
  private drop(page: Page, bySession = false): void {
    if (this.pages.get(page.sessionId) !== page) return;
    this.pages.delete(page.sessionId);
    this.byCdp.delete(page.cdp);
    page.fail(new BrowserError(CLOSED_MESSAGE));
    this.retired.add(page.targetId);
    setTimeout(() => this.retired.delete(page.targetId), 10_000).unref?.();
    for (const approval of [...this.approvals.values()]) {
      if (approval.sessionId === page.sessionId) this.settleApproval(approval.id, "closed", bySession);
    }
    // The session asked the user to look and was told it would hear back: closing the window is an answer too.
    if (page.shownOnRequest && !bySession) this.tell(page.sessionId, "[browser] 브라우저 창이 닫혔습니다. 필요하면 browser_open으로 다시 여세요.");
    page.shownOnRequest = false;
    this.options.clearChip(page.sessionId, SHOW_CHIP_KEY);
    this.options.clearChip(page.sessionId, DOWNLOAD_CHIP_KEY);
    for (const [session, popup] of [...this.googlePopups]) {
      if (popup.opener !== page) continue;
      this.googlePopups.delete(session);
      page.pipe.send("Target.closeTarget", { targetId: popup.targetId }).catch(() => undefined);
    }
    this.options.clearChip(page.sessionId, POPUP_CHIP_KEY);
    for (const waiter of page.idleWaiters.splice(0)) waiter();
    if (this.pages.size === 0) this.stopWindowCheck();
    this.publish();
  }

  // ── Events ───────────────────────────────────────────────────────────────────────────────────

  private onEvent(pipe: CdpPipe, event: CdpEvent): void {
    if (this.wired?.pipe !== pipe) return;
    const { method, params } = event;
    if (!event.sessionId) {
      if (method === "Target.attachedToTarget") this.onAttached(pipe, params);
      else if (method === "Target.targetDestroyed") {
        const page = this.pageByTarget(params.targetId);
        if (page) this.drop(page);
        else this.googlePopupClosed(String(params.targetId));
      } else if (method === "Browser.downloadWillBegin") {
        this.onDownloadBegin(pipe, params);
      } else if (method === "Browser.downloadProgress") {
        void this.onDownloadProgress(pipe, params);
      } else if (method === "Target.targetInfoChanged") {
        const page = this.pageByTarget(params.targetInfo?.targetId);
        if (page) this.noteLocation(page, params.targetInfo);
      }
      return;
    }
    const page = this.byCdp.get(event.sessionId);
    if (page) this.onPageEvent(page, method, params);
    else if (method === "Fetch.requestPaused" && this.popups.has(event.sessionId)) {
      this.finishPopup(pipe, event.sessionId, params.request?.url ?? null, params.requestId);
    } else if (method === "Fetch.requestPaused" && this.googlePopups.has(event.sessionId)) {
      const popup = this.googlePopups.get(event.sessionId)!;
      const session = event.sessionId;
      this.judge(popup.opener, String(params.request?.url ?? ""), false, {
        pass: () => pipe.send("Fetch.continueRequest", { requestId: params.requestId }, session).catch(() => undefined),
        cut: () => pipe.send("Fetch.failRequest", { requestId: params.requestId, errorReason: "Aborted" }, session).catch(() => undefined),
      });
    }
  }

  /** A download belongs to the session whose page started it. One nobody can be tied to does not happen. */
  private onDownloadBegin(pipe: CdpPipe, params: Record<string, any>): void {
    const page = [...this.pages.values()].find((candidate) => candidate.targetId === params.frameId || candidate.frames.has(params.frameId));
    if (!page) {
      pipe.send("Browser.cancelDownload", { guid: params.guid }).catch(() => undefined);
      return;
    }
    page.downloadsBegun += 1;
    this.options.downloads.begin(String(params.guid), page.sessionId, String(params.suggestedFilename ?? ""));
  }

  private async onDownloadProgress(pipe: CdpPipe, params: Record<string, any>): Promise<void> {
    const guid = String(params.guid);
    if (!this.options.downloads.owns(guid)) return;
    const outcome = await this.options.downloads.progress(guid, String(params.state), Number(params.receivedBytes ?? 0));
    if (outcome === null) return;
    if (outcome === "too-big") {
      pipe.send("Browser.cancelDownload", { guid }).catch(() => undefined);
      const owner = this.pages.get(this.options.downloads.sessionOf(guid) ?? "");
      if (owner) this.log(owner, { kind: "request", level: "error", text: "내려받기를 끊었습니다: 500MB를 넘는 파일은 받지 않습니다." });
      return;
    }
    const page = this.pages.get(outcome.sessionId);
    if (page) page.downloadChip = true;
    this.options.setChip(outcome.sessionId, { key: DOWNLOAD_CHIP_KEY, text: `내려받음: ${outcome.file.name.slice(0, 40)}`, color: "blue" });
  }

  private pageByTarget(targetId: unknown): Page | undefined {
    return [...this.pages.values()].find((page) => page.targetId === targetId);
  }

  private noteLocation(page: Page, info: { url?: string; title?: string } | undefined): void {
    if (!info) return;
    const url = info.url ?? page.url;
    const title = info.title ?? page.title;
    if (url === page.url && title === page.title) return;
    page.url = url;
    page.title = title;
    this.publish();
  }

  private onAttached(pipe: CdpPipe, params: Record<string, any>): void {
    const info = params.targetInfo ?? {};
    const session = String(params.sessionId);
    if (info.type === "page") {
      const opener = info.openerId ? this.pageByTarget(info.openerId) : undefined;
      if (opener) {
        this.adoptPopup(pipe, opener, String(info.targetId), session);
        return;
      }
      if (!info.openerId && this.creating > 0) {
        const waiter = this.claimWaiters.get(info.targetId);
        if (waiter) waiter.resolve(session);
        else this.unclaimed.set(String(info.targetId), session);
        return;
      }
      // Opened by a window of ours that has just closed, or with no opener while no window is in
      // front of anyone: the user cannot have opened it, so it does not get to load.
      const userCouldHaveOpenedIt = [...this.pages.values()].some((page) => page.visible);
      const fromGooglePopup = [...this.googlePopups.values()].some((popup) => popup.targetId === info.openerId);
      if (fromGooglePopup || (info.openerId && this.retired.has(info.openerId)) || (!info.openerId && !userCouldHaveOpenedIt)) {
        pipe.send("Target.closeTarget", { targetId: info.targetId }).catch(() => undefined);
        return;
      }
    }
    // A tab the user opened themselves, a worker, an extension: not ours to watch.
    this.release(pipe, session);
  }

  /**
   * One page per session: what a page opens in a new tab is opened in the session's own tab
   * instead, under the same rules. The new tab is held before its first request, asked where it
   * was going, and closed.
   */
  private adoptPopup(pipe: CdpPipe, opener: Page, targetId: string, session: string): void {
    const timer = setTimeout(() => this.finishPopup(pipe, session, null, null), POPUP_FIRST_REQUEST_MS);
    this.popups.set(session, { opener, targetId, timer });
    pipe
      .send("Fetch.enable", DOCUMENT_REQUESTS, session, COMMAND_TIMEOUT_MS)
      .catch(() => undefined)
      .then(() => pipe.send("Runtime.runIfWaitingForDebugger", {}, session).catch(() => undefined));
  }

  private finishPopup(pipe: CdpPipe, session: string, url: string | null, requestId: string | null): void {
    const popup = this.popups.get(session);
    if (!popup) return;
    this.popups.delete(session);
    clearTimeout(popup.timer);
    const page = popup.opener;
    const alive = this.pages.get(page.sessionId) === page;
    if (alive && url && requestId && isGoogleAccountHost(url)) {
      this.keepGooglePopup(pipe, page, popup.targetId, session, requestId);
      return;
    }
    if (requestId) pipe.send("Fetch.failRequest", { requestId, errorReason: "Aborted" }, session).catch(() => undefined);
    pipe.send("Target.closeTarget", { targetId: popup.targetId }).catch(() => undefined);
    if (!url || !alive) return;
    const verdict = this.classify(page, url);
    if (verdict.kind === "blocked") {
      this.log(page, { kind: "request", level: "error", text: `이동을 막았습니다 — ${verdict.reason}`, url });
      return;
    }
    this.track(
      page,
      this.authorize(page, url)
        .then(() => this.load(page, url))
        .then(
          (failure) => {
            if (failure) this.log(page, { kind: "request", level: "error", text: `새 창으로 열려던 주소를 열지 못했습니다 — ${failure}`, url });
          },
          (error: unknown) => this.log(page, { kind: "request", level: "error", text: `이동을 막았습니다 — ${messageOf(error)}`, url }),
        ),
    );
  }

  private keepGooglePopup(pipe: CdpPipe, opener: Page, targetId: string, session: string, requestId: string): void {
    this.googlePopups.set(session, { opener, targetId });
    pipe.send("Fetch.continueRequest", { requestId }, session).catch(() => undefined);
    // It was born beside an off-screen window; the user has to be able to see it.
    pipe
      .send<{ windowId: number }>("Browser.getWindowForTarget", { targetId }, undefined, COMMAND_TIMEOUT_MS)
      .then(({ windowId }) => pipe.send("Browser.setWindowBounds", { windowId, bounds: POPUP_BOUNDS }, undefined, COMMAND_TIMEOUT_MS))
      .catch(() => undefined);
    this.options.setChip(opener.sessionId, { key: POPUP_CHIP_KEY, text: "브라우저 확인: 구글 로그인 팝업", color: "blue" });
  }

  private googlePopupClosed(targetId: string): void {
    for (const [session, popup] of [...this.googlePopups]) {
      if (popup.targetId !== targetId) continue;
      this.googlePopups.delete(session);
      if (![...this.googlePopups.values()].some((other) => other.opener === popup.opener)) this.options.clearChip(popup.opener.sessionId, POPUP_CHIP_KEY);
    }
  }

  private onPageEvent(page: Page, method: string, params: Record<string, any>): void {
    switch (method) {
      case "Fetch.requestPaused":
        this.onRequestPaused(page, params);
        break;
      case "Page.frameStartedLoading":
        if (params.frameId === page.targetId && !page.loading) {
          page.loading = true;
          this.publish();
        }
        break;
      case "Page.frameStoppedLoading":
        if (params.frameId === page.targetId) {
          page.loading = false;
          for (const waiter of page.idleWaiters.splice(0)) waiter();
          this.publish();
        }
        break;
      case "Page.frameAttached":
        page.frames.add(String(params.frameId));
        break;
      case "Page.frameDetached":
        // "swap" is a frame moving to another process, not leaving the page.
        if (params.reason !== "swap") page.frames.delete(String(params.frameId));
        break;
      case "Page.frameNavigated":
        if (!params.frame?.parentId) this.noteLocation(page, { url: params.frame?.url });
        break;
      case "Page.navigatedWithinDocument":
        if (params.frameId === page.targetId) this.noteLocation(page, { url: params.url });
        break;
      case "Page.javascriptDialogOpening":
        // Nobody can answer a dialog in a window nobody sees, and the page stays frozen behind it.
        if (page.visible) page.dialog = { type: String(params.type), message: String(params.message ?? "") };
        else this.dismissDialog(page, String(params.type), String(params.message ?? ""));
        break;
      case "Page.javascriptDialogClosed":
        page.dialog = null;
        break;
      case "Inspector.targetCrashed":
        this.log(page, { kind: "exception", level: "error", text: "페이지 프로세스가 죽었습니다" });
        break;
      case "Runtime.consoleAPICalled": {
        const text = (params.args as Array<{ value?: unknown; description?: string }>)
          .map((arg) => (arg.value !== undefined ? (typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value)) : (arg.description ?? "")))
          .join(" ");
        this.log(page, { kind: "console", level: params.type === "warning" ? "warn" : String(params.type), text });
        break;
      }
      case "Runtime.exceptionThrown": {
        const details = params.exceptionDetails ?? {};
        const text = details.exception?.description ?? details.text ?? "예외";
        this.log(page, { kind: "exception", level: "error", text: String(text), ...(details.url ? { url: `${details.url}:${details.lineNumber ?? 0}` } : {}) });
        break;
      }
      case "Network.requestWillBeSent":
        // A new main-frame document: what the last one logged no longer describes the page.
        if (params.type === "Document" && params.frameId === page.targetId && params.requestId === params.loaderId && !params.redirectResponse) {
          page.logs.length = 0;
          page.requests.clear();
          page.documentStatus = null;
        }
        page.requests.set(params.requestId, `${params.request?.method ?? "GET"} ${params.request?.url ?? ""}`);
        if (page.requests.size > 2_000) page.requests.delete(page.requests.keys().next().value as string);
        break;
      case "Network.responseReceived": {
        const status = Number(params.response?.status ?? 0);
        // The first document after a main-frame navigation starts is the page itself; frames follow.
        if (params.type === "Document" && page.documentStatus === null) page.documentStatus = status;
        if (status >= 400) {
          this.log(page, { kind: "request", level: "error", text: `${status} ${page.requests.get(params.requestId) ?? params.response?.url ?? ""}` });
        }
        break;
      }
      case "Network.loadingFailed":
        if (!params.canceled) this.log(page, { kind: "request", level: "error", text: `${params.errorText ?? "실패"} ${page.requests.get(params.requestId) ?? ""}` });
        break;
    }
  }

  /** Only a dialog with nothing to decide is answered yes; a question is cancelled. */
  private dismissDialog(page: Page, type: string, message: string): void {
    const accept = type === "alert" || type === "beforeunload";
    this.send(page, "Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
    this.log(page, { kind: "console", level: "warn", text: `대화상자를 자동으로 닫았습니다${accept ? "" : "(취소)"}: ${message}` });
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

  /**
   * A document request is held here before it leaves. Links, redirects, scripts and an address the
   * user typed in the window all arrive the same way, and are judged the same way.
   */
  private onRequestPaused(page: Page, params: Record<string, any>): void {
    const requestId = String(params.requestId);
    const url = String(params.request?.url ?? "");
    const pass = () => this.send(page, "Fetch.continueRequest", { requestId }).catch(() => undefined);
    const cut = (reason: string) => {
      page.blockReason = reason;
      this.log(page, { kind: "request", level: "error", text: `이동을 막았습니다 — ${reason}`, url });
      // Aborted leaves the page where it was; other reasons replace it with Chrome's error page.
      return this.send(page, "Fetch.failRequest", { requestId, errorReason: "Aborted" }).catch(() => undefined);
    };
    // Only the page itself is judged; its frames load as they would anywhere.
    if (params.frameId !== page.targetId) {
      void pass();
      return;
    }
    // With the window out, where it goes is the user's doing (the address bar, a link they clicked).
    this.judge(page, url, page.visible, { pass, cut });
  }

  /** Decides one held document request under `page`'s rules, asking the user when it must. */
  private judge(page: Page, url: string, userIsDriving: boolean, act: { pass(): unknown; cut(reason: string): unknown }): void {
    const verdict = this.classify(page, url);
    if (verdict.kind === "free") void act.pass();
    else if (verdict.kind === "blocked") void act.cut(verdict.reason);
    else if (userIsDriving) {
      // Their own call: the host stays open to this session after the window is hidden again.
      page.allowedOnce.add(verdict.site);
      void act.pass();
    } else {
      page.asking += 1;
      this.track(
        page,
        this.authorize(page, url)
          .then(
            () => act.pass(),
            (error: unknown) => act.cut(messageOf(error)),
          )
          .finally(() => {
            page.asking -= 1;
          }),
      );
    }
  }

  private track(page: Page, work: Promise<unknown>): void {
    page.pending.add(work);
    void work.finally(() => page.pending.delete(work));
  }

  /** Resolves when `url` may be loaded; throws with the reason when it may not. */
  private async authorize(page: Page, url: string): Promise<void> {
    const verdict = this.classify(page, url);
    if (verdict.kind === "free") return;
    if (verdict.kind === "blocked") throw new BrowserError(verdict.reason);
    const answer = await this.askUser(page.sessionId, verdict.site);
    if (answer === "closed") throw new BrowserError(CLOSED_MESSAGE);
    if (answer === "deny") throw new BrowserError(`사용자가 ${verdict.site} 열기를 허용하지 않았습니다(거절했거나 5분 안에 답하지 않음). 다른 방법을 찾거나 사용자에게 물어보세요.`);
    if (answer === "allow") await this.options.allowSite(verdict.site);
    else page.allowedOnce.add(verdict.site);
  }

  private askUser(sessionId: string, site: string): Promise<ApprovalOutcome> {
    return new Promise((resolve) => {
      const existing = [...this.approvals.values()].find((approval) => approval.sessionId === sessionId && approval.site === site);
      if (existing) {
        existing.waiters.push(resolve);
        existing.seq = ++this.approvalSeq;
        return;
      }
      const id = this.options.idFactory();
      const timer = setTimeout(() => this.settleApproval(id, "deny"), APPROVAL_TIMEOUT_MS);
      this.approvals.set(id, { id, sessionId, site, waiters: [resolve], timer, seq: ++this.approvalSeq, announce: false });
      this.options.setChip(sessionId, { key: ASK_CHIP_KEY, text: `사이트 승인 대기: ${site}`, color: "amber" });
      this.publish();
    });
  }

  private settleApproval(id: string, answer: ApprovalOutcome, quiet = false): void {
    const approval = this.approvals.get(id);
    if (!approval) return;
    this.approvals.delete(id);
    clearTimeout(approval.timer);
    if (![...this.approvals.values()].some((other) => other.sessionId === approval.sessionId)) {
      this.options.clearChip(approval.sessionId, ASK_CHIP_KEY);
    }
    for (const waiter of approval.waiters) waiter(answer);
    // One notice per question, whatever was waiting on it, and it says what the user actually answered.
    if (approval.announce && !quiet) {
      const { site } = approval;
      this.tell(
        approval.sessionId,
        answer === "closed"
          ? `[browser] ${site} 승인을 기다리던 브라우저 창이 닫혔습니다. 필요하면 browser_open으로 다시 여세요.`
          : answer === "deny"
            ? `[browser] 사용자가 ${site} 열기를 허용하지 않았습니다(거절했거나 5분 안에 답하지 않음).`
            : `[browser] 사용자가 ${site} 열기를 허용했습니다. browser_snapshot으로 지금 페이지를 확인하세요.`,
      );
    }
    this.publish();
  }

  // ── Driving the page ─────────────────────────────────────────────────────────────────────────

  /** Loads `url` and waits for it. Returns why it failed, or null. */
  private async load(page: Page, url: string): Promise<string | null> {
    page.blockReason = null;
    page.documentStatus = null;
    let stopClock = () => {};
    const tooSlow = new Promise<string>((resolve) => {
      let waited = 0;
      const tick = 250;
      // While the user is being asked about a redirect, the wait is theirs, not the page's.
      const clock = setInterval(() => {
        if (page.asking > 0) return;
        waited += tick;
        if (waited >= LOAD_TIMEOUT_MS) resolve(`${LOAD_TIMEOUT_MS / 1000}초 안에 다 열리지 않았습니다(계속 여는 중일 수 있음)`);
      }, tick);
      stopClock = () => clearInterval(clock);
    });
    const loaded = (async (): Promise<string | null> => {
      // No time limit of its own: the reply waits for whatever the guard is holding.
      const result = await this.send<{ errorText?: string }>(page, "Page.navigate", { url }, 0);
      if (result.errorText) return page.blockReason ?? result.errorText;
      await this.idle(page);
      return null;
    })().catch((error: unknown) => messageOf(error));
    try {
      return await Promise.race([loaded, tooSlow]);
    } finally {
      stopClock();
    }
  }

  /**
   * Waits until the page has drawn a frame. Chrome drops mouse input that arrives before a newly
   * loaded page's first frame, and a window nobody sees can take a moment to draw it.
   */
  private async painted(page: Page): Promise<void> {
    const twoFrames = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
    await Promise.race([this.evaluateValue(page, twoFrames).catch(() => undefined), sleep(1_000)]);
  }

  private idle(page: Page): Promise<void> {
    if (!page.loading || this.pages.get(page.sessionId) !== page) return Promise.resolve();
    return new Promise((resolve) => page.idleWaiters.push(resolve));
  }

  /** Gives a click or a key press time to start a navigation, then waits for the page to stop loading. */
  private async settle(page: Page, mark: { since: number; before: Set<Promise<unknown>> }): Promise<Waiting> {
    await sleep(250);
    // Only what this call set off. A navigation an earlier call is still waiting on is not this one's to wait for.
    const own = () => [...page.pending].filter((work) => !mark.before.has(work));
    const decided = (async () => {
      for (let mine = own(); mine.length > 0; mine = own()) await Promise.allSettled(mine);
    })();
    const waiting = this.askedTooLong(page, mark.since);
    try {
      const site = await Promise.race([decided.then(() => null), waiting.promise]);
      // The navigation is the user's to allow. Answer now; their answer reaches the session as a notice.
      if (site !== null) return { pending: "site-approval", site, note: WAITING_NOTE };
    } finally {
      waiting.cancel();
    }
    await Promise.race([this.idle(page), sleep(10_000)]);
    await this.refresh(page);
    return {};
  }

  /** Taken before a tool acts, so `settle` can tell what the action set off from what was already under way. */
  private mark(page: Page): { since: number; before: Set<Promise<unknown>> } {
    return { since: this.approvalSeq, before: new Set(page.pending) };
  }

  /** Reads where the page is now. Asked of the browser, not the page, so it answers even when the page hangs. */
  private async refresh(page: Page): Promise<void> {
    try {
      const { targetInfo } = await page.pipe.send<{ targetInfo: { url?: string; title?: string } }>("Target.getTargetInfo", { targetId: page.targetId }, undefined, 5_000);
      this.noteLocation(page, targetInfo);
    } catch {
      // Keep what the events last said.
    }
  }

  private translate(error: unknown): Error {
    if (error instanceof CdpClosedError) return new BrowserError(CLOSED_MESSAGE);
    return error instanceof Error ? error : new Error(String(error));
  }

  /** `timeoutMs` 0 waits for as long as the browser takes. */
  private async send<T = unknown>(page: Page, method: string, params: Record<string, unknown> = {}, timeoutMs = COMMAND_TIMEOUT_MS): Promise<T> {
    try {
      return await Promise.race([page.pipe.send<T>(method, params, page.cdp, timeoutMs || undefined), page.gone]);
    } catch (error) {
      throw this.translate(error);
    }
  }

  private async evaluateValue(page: Page, expression: string): Promise<unknown> {
    const response = await this.send<{
      result?: { value?: unknown; description?: string; type?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(page, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true, timeout: EVAL_TIMEOUT_MS });
    if (response.exceptionDetails) {
      throw new BrowserError(cap(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text ?? "스크립트 오류", 4_000));
    }
    const result = response.result;
    if (result && result.value === undefined && result.type !== "undefined") return result.description ?? null;
    return result?.value;
  }

  private async pressKey(page: Page, combo: string): Promise<void> {
    let events;
    try {
      events = keyEvents(combo);
    } catch (error) {
      throw new BrowserError(messageOf(error));
    }
    for (const event of events) await this.send(page, "Input.dispatchKeyEvent", { ...event });
  }

  // ── The window ───────────────────────────────────────────────────────────────────────────────

  private async windowBounds(page: Page): Promise<WindowBounds> {
    const { bounds } = await page.pipe.send<{ bounds: WindowBounds }>("Browser.getWindowForTarget", { targetId: page.targetId }, undefined, COMMAND_TIMEOUT_MS);
    return bounds;
  }

  private async setWindowBounds(page: Page, bounds: Partial<WindowBounds>): Promise<void> {
    await page.pipe.send("Browser.setWindowBounds", { windowId: page.windowId, bounds }, undefined, COMMAND_TIMEOUT_MS);
  }

  private async hideWindow(page: Page): Promise<void> {
    const current = await this.windowBounds(page);
    if (current.windowState && current.windowState !== "normal") await this.setWindowBounds(page, { windowState: "normal" });
    else if (current.left > OFFSCREEN_BOUNDS.left / 2) page.shownBounds = { left: current.left, top: current.top, width: current.width, height: current.height };
    await this.setWindowBounds(page, OFFSCREEN_BOUNDS);
    await this.becomeHidden(page);
  }

  private async becomeHidden(page: Page): Promise<void> {
    page.visible = false;
    if (page.shownOnRequest) {
      page.shownOnRequest = false;
      this.tell(page.sessionId, "[browser] 사용자가 브라우저 창을 보고 숨겼습니다. browser_snapshot으로 지금 페이지를 확인하세요.");
    }
    // A dialog the user walked away from would freeze the page for good.
    if (page.dialog) {
      this.dismissDialog(page, page.dialog.type, page.dialog.message);
      page.dialog = null;
    }
    await this.send(page, "Emulation.setDeviceMetricsOverride", { ...HIDDEN_VIEWPORT, deviceScaleFactor: 1, mobile: false }).catch(() => undefined);
    this.publish();
  }

  /** A minimised window paints nothing. Restoring it takes the focus for a moment; a screenshot is worth that. */
  private async makeCapturable(page: Page): Promise<void> {
    if (page.visible) return;
    const current = await this.windowBounds(page).catch(() => null);
    if (current?.windowState !== "minimized") return;
    await this.setWindowBounds(page, { windowState: "normal" });
    await this.setWindowBounds(page, OFFSCREEN_BOUNDS);
  }

  /** The user can minimise a window they had out; from then on nobody is looking at it. */
  private startWindowCheck(): void {
    if (this.windowCheck) return;
    this.windowCheck = setInterval(() => {
      for (const page of this.pages.values()) {
        if (!page.visible) continue;
        void this.windowBounds(page)
          .then((bounds) => {
            if (bounds.windowState === "minimized" && page.visible) return this.becomeHidden(page);
          })
          .catch(() => undefined);
      }
    }, WINDOW_CHECK_MS);
    this.windowCheck.unref?.();
  }

  private stopWindowCheck(): void {
    if (this.windowCheck) clearInterval(this.windowCheck);
    this.windowCheck = null;
  }

  private publish(): void {
    this.options.publish(this.state());
  }
}
