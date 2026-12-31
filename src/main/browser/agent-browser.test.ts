// @vitest-environment node

import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentBrowserState } from "../../shared/agent-browser-types";
import { AgentBrowser } from "./agent-browser";
import { CdpClosedError, type CdpEvent } from "./cdp-pipe";
import { ChromeHostError, type ChromeMode } from "./chrome-host";
import { GOOGLE_SIGN_IN_NOTE } from "./google-signin";

type Handler = (params: Record<string, any>, sessionId?: string) => unknown;

interface FakeTarget {
  targetId: string;
  session: string;
  url: string;
  title: string;
  windowState: string;
}

/** A scripted stand-in for the debugging pipe: answers the commands AgentBrowser sends and lets a test raise events. */
class FakePipe {
  closed = false;
  readonly calls: Array<{ method: string; params: Record<string, any>; sessionId?: string }> = [];
  readonly targets = new Map<string, FakeTarget>();
  readonly handlers: Record<string, Handler> = {};
  private readonly listeners = new Set<(event: CdpEvent) => void>();
  private readonly hanging: Array<(error: Error) => void> = [];
  private count = 0;

  private readonly defaults: Record<string, Handler> = {
    "Target.createTarget": (params) => {
      const targetId = `T${++this.count}`;
      const target = { targetId, session: `S${this.count}`, url: String(params.url), title: "", windowState: "normal" };
      this.targets.set(targetId, target);
      this.emit("Target.attachedToTarget", { sessionId: target.session, targetInfo: { targetId, type: "page", url: "" }, waitingForDebugger: true });
      return { targetId };
    },
    "Browser.getWindowForTarget": (params) => {
      const target = this.targets.get(params.targetId)!;
      return { windowId: Number(target.targetId.slice(1)), bounds: { left: 0, top: 0, width: 1300, height: 900, windowState: target.windowState } };
    },
    "Target.getTargetInfo": (params) => {
      const target = this.targets.get(params.targetId)!;
      return { targetInfo: { targetId: target.targetId, url: target.url, title: target.title } };
    },
    "Page.navigate": (params, sessionId) => {
      const target = this.bySession(sessionId)!;
      target.url = String(params.url);
      this.emit("Page.frameStartedLoading", { frameId: target.targetId }, sessionId);
      this.emit("Page.frameStoppedLoading", { frameId: target.targetId }, sessionId);
      return { frameId: target.targetId };
    },
    "Runtime.evaluate": () => ({ result: { type: "object", value: { ok: true } } }),
  };

  send(method: string, params: Record<string, any> = {}, sessionId?: string): Promise<unknown> {
    this.calls.push({ method, params, sessionId });
    if (this.closed) return Promise.reject(new CdpClosedError("closed"));
    const handler = this.handlers[method] ?? this.defaults[method];
    try {
      return Promise.resolve(handler ? handler(params, sessionId) : {});
    } catch (error) {
      return Promise.reject(error);
    }
  }

  on(listener: (event: CdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(method: string, params: Record<string, any>, sessionId?: string): void {
    for (const listener of [...this.listeners]) listener({ method, params, sessionId });
  }

  /** A command the browser never answers. */
  hang(): Promise<never> {
    return new Promise((_resolve, reject) => this.hanging.push(reject));
  }

  close(): void {
    this.closed = true;
    for (const reject of this.hanging.splice(0)) reject(new CdpClosedError("closed"));
  }

  bySession(sessionId?: string): FakeTarget | undefined {
    return [...this.targets.values()].find((target) => target.session === sessionId);
  }

  sent(method: string, sessionId?: string) {
    return this.calls.filter((call) => call.method === method && (sessionId === undefined || call.sessionId === sessionId));
  }
}

function setup() {
  const pipe = new FakePipe();
  const sites: string[] = [];
  const chips: string[] = [];
  const published: AgentBrowserState[] = [];
  const chrome = {
    mode: "stopped" as ChromeMode,
    browser: null,
    connect: vi.fn(async () => {
      if (chrome.mode === "login") throw new ChromeHostError("사용자가 로그인 창을 쓰는 중입니다. 사용자가 그 창을 닫은 뒤 다시 시도하세요.");
      chrome.mode = "driving";
      return pipe as never;
    }),
    openLogin: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    clearProfile: vi.fn(async () => {}),
  };
  let ids = 0;
  const browser = new AgentBrowser({
    chrome,
    browserKind: () => "chrome",
    cwdOf: (sessionId) => (sessionId === "ghost" ? null : "C:\\dev\\app"),
    enabled: () => true,
    allowedSites: () => sites,
    allowSite: async (site) => void sites.push(site),
    screenshotDir: path.join(os.tmpdir(), "agent-browser-test"),
    setChip: (sessionId, chip) => void chips.push(`${sessionId}:${chip.key}:${chip.text}`),
    clearChip: (sessionId, key) => void chips.push(`${sessionId}:${key}:cleared`),
    publish: (state) => void published.push(state),
    idFactory: () => `approval-${++ids}`,
  });
  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  const pause = (session: string, url: string, frameId?: string, requestId = `R-${pipe.calls.length}`) => {
    pipe.emit("Fetch.requestPaused", { requestId, request: { url }, frameId: frameId ?? pipe.bySession(session)!.targetId, resourceType: "Document" }, session);
    return requestId;
  };
  return { pipe, chrome, browser, sites, chips, published, flush, pause };
}

afterEach(async () => {
  vi.useRealTimers();
});

describe("AgentBrowser on a real Chrome", () => {
  it("gives each session its own off-screen window, set up before its page runs", async () => {
    const { pipe, browser } = setup();
    const opened = await browser.open("a", "localhost:5173");
    await browser.open("b", "http://localhost:3000/");

    expect(opened).toMatchObject({ url: "http://localhost:5173", consoleErrors: 0 });
    const created = pipe.sent("Target.createTarget");
    expect(created).toHaveLength(2);
    expect(created[0].params).toMatchObject({ url: "about:blank", newWindow: true, background: true, left: -32000, top: -32000 });
    expect(pipe.sent("Browser.setDownloadBehavior")).toHaveLength(1);
    expect(pipe.sent("Browser.setDownloadBehavior")[0].params).toMatchObject({ behavior: "deny" });

    const order = pipe.calls.filter((call) => call.sessionId === "S1").map((call) => call.method);
    expect(order.indexOf("Fetch.enable")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("Fetch.enable")).toBeLessThan(order.indexOf("Runtime.runIfWaitingForDebugger"));
    expect(order.indexOf("Runtime.runIfWaitingForDebugger")).toBeLessThan(order.indexOf("Page.navigate"));
    expect(pipe.sent("Emulation.setDeviceMetricsOverride", "S1")[0].params).toMatchObject({ width: 1280, height: 800 });

    expect(browser.state().pages.map((page) => [page.sessionId, page.url, page.visible])).toEqual([
      ["a", "http://localhost:5173", false],
      ["b", "http://localhost:3000/", false],
    ]);
    expect(browser.state()).toMatchObject({ loginOpen: false, browser: "chrome" });
  });

  it("drives only the caller's page", async () => {
    const { pipe, browser } = setup();
    await browser.open("a", "localhost:1");
    await browser.open("b", "localhost:2");
    pipe.calls.length = 0;
    await browser.evaluate("a", "document.title");
    expect(pipe.sent("Runtime.evaluate").map((call) => call.sessionId)).toEqual(["S1"]);
    expect(pipe.sent("Runtime.evaluate")[0].params).toMatchObject({ expression: "document.title", returnByValue: true, awaitPromise: true });
    await expect(browser.evaluate("c", "1")).rejects.toThrow("이 세션은 아직 브라우저를 열지 않았습니다");
    await expect(browser.open("ghost", "localhost:1")).rejects.toThrow("알 수 없는 세션");
  });

  it("asks the user before a main-frame request leaves for a host they have not allowed", async () => {
    const { pipe, browser, sites, flush, pause } = setup();
    await browser.open("a", "localhost:1");

    const frameRequest = pause("S1", "https://ads.example.net/frame", "child-frame");
    await flush();
    expect(pipe.sent("Fetch.continueRequest").map((call) => call.params.requestId)).toEqual([frameRequest]);
    expect(browser.state().approvals).toEqual([]);

    const allowed = pause("S1", "https://docs.example.com/guide");
    await flush();
    expect(browser.state().approvals).toEqual([{ id: "approval-1", sessionId: "a", site: "docs.example.com" }]);
    expect(pipe.sent("Fetch.continueRequest")).toHaveLength(1);
    browser.answerApproval("approval-1", "allow");
    await flush();
    expect(pipe.sent("Fetch.continueRequest").map((call) => call.params.requestId)).toEqual([frameRequest, allowed]);
    expect(sites).toEqual(["docs.example.com"]);

    const denied = pause("S1", "https://tracker.example.org/");
    await flush();
    browser.answerApproval("approval-2", "deny");
    await flush();
    expect(pipe.sent("Fetch.failRequest").map((call) => call.params)).toEqual([{ requestId: denied, errorReason: "Aborted" }]);

    const file = pause("S1", "file:///C:/Users/me/.ssh/id_rsa");
    await flush();
    expect(pipe.sent("Fetch.failRequest").at(-1)!.params).toEqual({ requestId: file, errorReason: "Aborted" });
    expect(browser.logs("a", false).entries.map((entry) => entry.text).join("\n")).toContain("이동을 막았습니다");

    const google = pause("S1", "https://accounts.google.com/CheckCookie?continue=x");
    await flush();
    expect(pipe.sent("Fetch.continueRequest").at(-1)!.params.requestId).toBe(google);
  });

  it("does not time a page out while the user is deciding about a redirect", async () => {
    vi.useFakeTimers();
    const { pipe, browser, pause } = setup();
    await browser.open("a", "localhost:1");
    let finishNavigation!: (value: unknown) => void;
    pipe.handlers["Page.navigate"] = (_params, sessionId) => {
      pause(sessionId!, "https://sso.example.com/login", undefined, "redirect");
      return new Promise((resolve) => (finishNavigation = resolve));
    };
    pipe.handlers["Fetch.continueRequest"] = () => {
      finishNavigation({ frameId: "T1" });
      return {};
    };
    let settled: unknown = "pending";
    void browser.open("a", "localhost:1/go").then((value) => (settled = value));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(settled).toBe("pending");
    browser.answerApproval(browser.state().approvals[0].id, "once");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).not.toBe("pending");
    expect(settled).not.toHaveProperty("loadError");
  });

  it("reports a page that never finishes opening, after thirty seconds of its own time", async () => {
    vi.useFakeTimers();
    const { pipe, browser } = setup();
    await browser.open("a", "localhost:1");
    pipe.handlers["Page.navigate"] = () => pipe.hang();
    let settled: any = "pending";
    void browser.open("a", "localhost:1/slow").then((value) => (settled = value));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(settled).toBe("pending");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settled.loadError).toContain("30초 안에 다 열리지 않았습니다");
  });

  it("tells the session why a redirect it was refused did not load", async () => {
    const { pipe, browser, flush, pause } = setup();
    await browser.open("a", "localhost:1");
    pipe.handlers["Page.navigate"] = (_params, sessionId) => {
      pause(sessionId!, "https://sso.example.com/login", undefined, "redirect");
      return new Promise((resolve) => {
        pipe.handlers["Fetch.failRequest"] = () => {
          resolve({ frameId: "T1", errorText: "net::ERR_ABORTED" });
          return {};
        };
      });
    };
    const opening = browser.open("a", "localhost:1/go");
    await flush();
    browser.answerApproval(browser.state().approvals[0].id, "deny");
    expect(await opening).toMatchObject({ loadError: expect.stringContaining("사용자가 sso.example.com 열기를 허용하지 않았습니다") });
  });

  it("keeps its hands off Google's sign-in screen", async () => {
    const { pipe, browser } = setup();
    const opened = (await browser.open("a", "https://accounts.google.com/v3/signin/identifier?continue=x")) as { note?: string };
    expect(opened.note).toBe(GOOGLE_SIGN_IN_NOTE);
    expect(browser.state().pages[0].needsGoogleSignIn).toBe(true);
    pipe.calls.length = 0;

    await expect(browser.type("a", 1, "someone@example.com", true, true)).rejects.toThrow(GOOGLE_SIGN_IN_NOTE);
    await expect(browser.click("a", 1)).rejects.toThrow(GOOGLE_SIGN_IN_NOTE);
    await expect(browser.key("a", "Enter")).rejects.toThrow(GOOGLE_SIGN_IN_NOTE);
    await expect(browser.evaluate("a", "document.cookie")).rejects.toThrow(GOOGLE_SIGN_IN_NOTE);
    expect(pipe.calls.filter((call) => call.method.startsWith("Input.") || call.method === "Runtime.evaluate")).toEqual([]);

    // Passing through the account host while signed in is not a sign-in screen.
    pipe.targets.get("T1")!.url = "https://accounts.google.com/CheckCookie?continue=x";
    await expect(browser.evaluate("a", "1")).resolves.toEqual({ result: expect.any(String) });
  });

  it("fails at once, opening nothing, while the user has the sign-in window open", async () => {
    const { pipe, chrome, browser } = setup();
    chrome.mode = "login";
    await expect(browser.open("a", "localhost:1")).rejects.toThrow("사용자가 로그인 창을 쓰는 중입니다");
    expect(pipe.sent("Target.createTarget")).toEqual([]);
    expect(browser.state()).toMatchObject({ pages: [], loginOpen: true });
  });

  it("forgets every page when Chrome goes away, and fails what was waiting on it", async () => {
    const { pipe, chrome, browser, chips } = setup();
    await browser.open("a", "localhost:1");
    await browser.open("b", "localhost:2");
    pipe.handlers["Runtime.evaluate"] = () => pipe.hang();
    const waiting = browser.snapshot("a", null);
    const outcome = expect(waiting).rejects.toThrow("브라우저가 닫혔습니다");
    pipe.close();
    chrome.mode = "stopped";
    browser.drivingLost();
    await outcome;
    expect(browser.state().pages).toEqual([]);
    expect(chips).toContain("a:browser:cleared");
    await expect(browser.snapshot("b", null)).rejects.toThrow("이 세션은 아직 브라우저를 열지 않았습니다");
  });

  it("treats a window the user closed as that session's browser closing", async () => {
    const { pipe, browser } = setup();
    await browser.open("a", "localhost:1");
    await browser.open("b", "localhost:2");
    pipe.emit("Target.targetDestroyed", { targetId: "T1" });
    expect(browser.state().pages.map((page) => page.sessionId)).toEqual(["b"]);
    expect(pipe.sent("Target.closeTarget")).toEqual([]);
  });

  it("closes a session's window on browser_close", async () => {
    const { pipe, browser } = setup();
    await browser.open("a", "localhost:1");
    expect(browser.close("a")).toEqual({ closed: true });
    expect(pipe.sent("Target.closeTarget").map((call) => call.params)).toEqual([{ targetId: "T1" }]);
    expect(browser.close("a")).toEqual({ closed: false });
    expect(browser.state().pages).toEqual([]);
  });

  it("dismisses a dialog nobody can see, and leaves one the user is looking at", async () => {
    const { pipe, browser, flush } = setup();
    await browser.open("a", "localhost:1");
    pipe.emit("Page.javascriptDialogOpening", { type: "alert", message: "저장할까요?" }, "S1");
    await flush();
    expect(pipe.sent("Page.handleJavaScriptDialog").map((call) => call.params)).toEqual([{ accept: true }]);
    expect(browser.logs("a", false).entries).toContainEqual({ kind: "console", level: "warn", text: "대화상자를 자동으로 닫았습니다: 저장할까요?" });

    await browser.toggleWindow("a");
    pipe.emit("Page.javascriptDialogOpening", { type: "confirm", message: "정말?" }, "S1");
    await flush();
    expect(pipe.sent("Page.handleJavaScriptDialog")).toHaveLength(1);
  });

  it("brings the session's window in front of the user and sends it back", async () => {
    const { pipe, browser, chips } = setup();
    await browser.open("a", "localhost:1");
    browser.requestShow("a", "캡차를 풀어 주세요");
    expect(browser.state().pages[0].showReason).toBe("캡차를 풀어 주세요");
    pipe.calls.length = 0;

    await browser.toggleWindow("a");
    const shown = pipe.sent("Browser.setWindowBounds").at(-1)!.params;
    expect(shown.windowId).toBe(1);
    expect(shown.bounds.left).toBeGreaterThanOrEqual(0);
    expect(pipe.sent("Emulation.clearDeviceMetricsOverride", "S1")).toHaveLength(1);
    expect(pipe.sent("Page.bringToFront", "S1")).toHaveLength(1);
    expect(browser.state().pages[0]).toMatchObject({ visible: true, showReason: null });
    expect(chips).toContain("a:browser:cleared");
    expect(browser.requestShow("a", "다시")).toMatchObject({ shown: true });

    await browser.toggleWindow("a");
    expect(pipe.sent("Browser.setWindowBounds").at(-1)!.params.bounds).toMatchObject({ left: -32000, top: -32000 });
    expect(pipe.sent("Emulation.setDeviceMetricsOverride", "S1").at(-1)!.params).toMatchObject({ width: 1280, height: 800 });
    expect(browser.state().pages[0].visible).toBe(false);
  });

  it("notices the user minimising a window it had brought out", async () => {
    vi.useFakeTimers();
    const { pipe, browser } = setup();
    await browser.open("a", "localhost:1");
    await browser.toggleWindow("a");
    pipe.targets.get("T1")!.windowState = "minimized";
    await vi.advanceTimersByTimeAsync(2_100);
    expect(browser.state().pages[0].visible).toBe(false);
    await browser.dispose();
  });

  it("moves a page's popup into the session's own tab, under the same rules", async () => {
    const { pipe, browser, flush } = setup();
    await browser.open("a", "localhost:1");
    pipe.calls.length = 0;
    pipe.emit("Target.attachedToTarget", { sessionId: "P1", targetInfo: { targetId: "TP", type: "page", url: "", openerId: "T1" }, waitingForDebugger: true });
    await flush();
    expect(pipe.sent("Fetch.enable", "P1")).toHaveLength(1);
    pipe.emit("Fetch.requestPaused", { requestId: "RP", request: { url: "http://localhost:1/help" }, frameId: "TP", resourceType: "Document" }, "P1");
    await flush();
    expect(pipe.sent("Target.closeTarget").map((call) => call.params)).toEqual([{ targetId: "TP" }]);
    expect(pipe.sent("Page.navigate", "S1").map((call) => call.params.url)).toEqual(["http://localhost:1/help"]);
  });

  it("leaves a tab the user opened themselves alone", async () => {
    const { pipe, browser, flush } = setup();
    await browser.open("a", "localhost:1");
    pipe.calls.length = 0;
    pipe.emit("Target.attachedToTarget", { sessionId: "U1", targetInfo: { targetId: "TU", type: "page", url: "chrome://newtab/" }, waitingForDebugger: true });
    await flush();
    expect(pipe.sent("Runtime.runIfWaitingForDebugger", "U1")).toHaveLength(1);
    expect(pipe.sent("Target.detachFromTarget").map((call) => call.params)).toEqual([{ sessionId: "U1" }]);
    expect(pipe.sent("Fetch.enable", "U1")).toEqual([]);
    expect(browser.state().pages).toHaveLength(1);
  });

  it("presses keys through the debugger", async () => {
    const { pipe, browser } = setup();
    await browser.open("a", "localhost:1");
    pipe.calls.length = 0;
    await browser.key("a", "Control+A");
    expect(pipe.sent("Input.dispatchKeyEvent", "S1").map((call) => [call.params.type, call.params.key, call.params.modifiers])).toEqual([
      ["rawKeyDown", "a", 2],
      ["keyUp", "a", 2],
    ]);
    await expect(browser.key("a", "Banana")).rejects.toThrow("키를 누를 수 없습니다: Banana");
  });

  it("records what the page logged and which requests failed", async () => {
    const { pipe, browser } = setup();
    await browser.open("a", "localhost:1");
    pipe.emit("Runtime.consoleAPICalled", { type: "error", args: [{ value: "boom" }, { value: { a: 1 } }] }, "S1");
    pipe.emit("Network.requestWillBeSent", { requestId: "q", request: { method: "GET", url: "http://localhost:1/api" }, type: "XHR", frameId: "T1" }, "S1");
    pipe.emit("Network.responseReceived", { requestId: "q", type: "XHR", response: { status: 500 } }, "S1");
    expect(browser.logs("a", true).entries).toEqual([
      { kind: "console", level: "error", text: 'boom {"a":1}' },
      { kind: "request", level: "error", text: "500 GET http://localhost:1/api" },
    ]);
    expect(browser.logs("a", false).entries).toEqual([]);
  });

  it("opens the sign-in window and clears the profile through the host", async () => {
    const { chrome, browser } = setup();
    await browser.openLogin();
    expect(chrome.openLogin).toHaveBeenCalledWith("https://accounts.google.com/");
    await browser.clearData();
    expect(chrome.clearProfile).toHaveBeenCalled();
    await browser.dispose();
    expect(chrome.stop).toHaveBeenCalled();
  });
});
