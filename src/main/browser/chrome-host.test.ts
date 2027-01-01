// @vitest-environment node

import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { CdpClosedError } from "./cdp-pipe";
import { ChromeHost, ChromeHostError, drivingArgs, loginArgs, type ChromeMode } from "./chrome-host";
import type { LocatedBrowser } from "./chrome-locator";

class FakeChild extends EventEmitter {
  readonly toBrowser = new PassThrough();
  readonly fromBrowser = new PassThrough();
  readonly stdio = [null, null, null, this.toBrowser, this.fromBrowser];
  readonly received: Array<{ id: number; method: string }> = [];
  readonly kill = vi.fn(() => this.exit());
  readonly unref = vi.fn();
  pid = 4321;
  /** Set to false to model a browser that never answers. */
  answers = true;
  /** Set before the next tick to model a process that could not be started. */
  failToSpawn: Error | null = null;
  exited = false;

  constructor(
    readonly file: string,
    readonly args: string[],
    readonly options: Record<string, unknown>,
  ) {
    super();
    setImmediate(() => (this.failToSpawn ? this.emit("error", this.failToSpawn) : this.emit("spawn")));
    let buffer = "";
    this.toBrowser.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let end: number;
      while ((end = buffer.indexOf("\0")) >= 0) {
        const message = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        this.received.push(message);
        if (!this.answers) continue;
        this.fromBrowser.write(`${JSON.stringify({ id: message.id, result: {} })}\0`);
        if (message.method === "Browser.close") setImmediate(() => this.exit());
      }
    });
  }

  exit(): void {
    if (this.exited) return;
    this.exited = true;
    this.fromBrowser.end();
    this.emit("exit", 0);
  }
}

const CHROME: LocatedBrowser = { path: "C:\\chrome.exe", kind: "chrome" };

function setup(overrides: { located?: LocatedBrowser | null; inUse?: () => boolean; prepare?: (child: FakeChild) => void } = {}) {
  const children: FakeChild[] = [];
  const modes: ChromeMode[] = [];
  const onDrivingLost = vi.fn();
  const removed: string[] = [];
  const host = new ChromeHost({
    locate: () => (overrides.located === undefined ? CHROME : overrides.located),
    profileRoot: path.join("data", "agent-chrome-profile"),
    spawn: ((file: string, args: string[], options: Record<string, unknown>) => {
      const child = new FakeChild(file, args, options);
      overrides.prepare?.(child);
      children.push(child);
      return child;
    }) as never,
    onModeChanged: (mode) => modes.push(mode),
    onDrivingLost,
    profileInUse: overrides.inUse ?? (() => false),
    makeDir: () => {},
    removeDir: async (dir) => void removed.push(dir),
  });
  return { host, children, modes, onDrivingLost, removed };
}

describe("launch arguments", () => {
  it("drive over a pipe, never a port, and never hide the automation flag", () => {
    const args = drivingArgs("P");
    expect(args).toContain("--user-data-dir=P");
    expect(args).toContain("--remote-debugging-pipe");
    expect(args.join(" ")).not.toMatch(/remote-debugging-port|AutomationControlled|user-agent/i);
  });

  it("open the sign-in window with no debugger at all", () => {
    const args = loginArgs("P", "https://accounts.google.com/");
    expect(args).toContain("--user-data-dir=P");
    expect(args.at(-1)).toBe("https://accounts.google.com/");
    expect(args.join(" ")).not.toMatch(/remote-debugging|enable-automation/);
  });
});

describe("ChromeHost", () => {
  it("launches once for concurrent callers and hands them the same pipe", async () => {
    const { host, children, modes } = setup();
    const [first, second] = await Promise.all([host.connect(), host.connect()]);
    expect(first).toBe(second);
    expect(children).toHaveLength(1);
    expect(children[0].file).toBe(CHROME.path);
    expect(children[0].args).toContain(`--user-data-dir=${path.join("data", "agent-chrome-profile", "chrome")}`);
    expect(children[0].options.stdio).toEqual(["ignore", "ignore", "ignore", "pipe", "pipe"]);
    expect(host.mode).toBe("driving");
    expect(modes).toEqual(["driving"]);
    expect(await host.connect()).toBe(first);
    expect(children).toHaveLength(1);
  });

  it("keeps an Edge profile apart from Chrome's", async () => {
    const { host, children } = setup({ located: { path: "C:\\msedge.exe", kind: "edge" } });
    await host.connect();
    expect(children[0].args).toContain(`--user-data-dir=${path.join("data", "agent-chrome-profile", "edge")}`);
  });

  it("says so when no browser is installed", async () => {
    const { host, children } = setup({ located: null });
    await expect(host.connect()).rejects.toThrow("Chrome을 찾지 못했습니다. 설치하거나 설정 › 일반 › 세션 브라우저에 실행 파일 경로를 적으세요.");
    await expect(host.connect()).rejects.toBeInstanceOf(ChromeHostError);
    expect(children).toHaveLength(0);
  });

  it("does not launch into a profile another Chrome window holds", async () => {
    const { host, children } = setup({ inUse: () => true });
    await expect(host.connect()).rejects.toThrow("세션 브라우저의 프로필을 쓰는 Chrome 창이 이미 열려 있습니다. 그 창을 닫은 뒤 다시 시도하세요.");
    expect(children).toHaveLength(0);
    expect(host.mode).toBe("stopped");
  });

  it("reads an exit before the first reply as the profile being open elsewhere", async () => {
    const { host, modes } = setup({
      prepare: (child) => {
        child.answers = false;
        setImmediate(() => child.exit());
      },
    });
    // It may also have crashed on start, so the message does not claim to know.
    await expect(host.connect()).rejects.toThrow("세션 브라우저(Chrome)가 뜨자마자 끝났습니다. 같은 프로필을 쓰는 Chrome 창이 열려 있으면 닫고 다시 시도하세요.");
    expect(host.mode).toBe("stopped");
    expect(modes).toEqual([]);
  });

  it("tells the session when Chrome dies under it, and launches again on the next call", async () => {
    const { host, children, onDrivingLost, modes } = setup();
    const pipe = await host.connect();
    children[0].answers = false;
    const hanging = pipe.send("Page.navigate", { url: "about:blank" });
    children[0].exit();
    await expect(hanging).rejects.toBeInstanceOf(CdpClosedError);
    expect(onDrivingLost).toHaveBeenCalledTimes(1);
    expect(host.mode).toBe("stopped");
    expect(modes).toEqual(["driving", "stopped"]);
    const again = await host.connect();
    expect(again).not.toBe(pipe);
    expect(children).toHaveLength(2);
  });

  it("closes the driven Chrome before opening the sign-in window, and refuses to drive meanwhile", async () => {
    const { host, children, modes, onDrivingLost } = setup();
    await host.connect();
    await host.openLogin("https://accounts.google.com/");
    expect(children[0].received.map((message) => message.method)).toContain("Browser.close");
    expect(children[0].exited).toBe(true);
    expect(onDrivingLost).toHaveBeenCalledTimes(1);
    expect(children).toHaveLength(2);
    expect(children[1].args.join(" ")).not.toContain("remote-debugging");
    expect(children[1].options).toMatchObject({ detached: true, stdio: "ignore" });
    expect(children[1].unref).toHaveBeenCalled();
    expect(host.mode).toBe("login");
    expect(modes).toEqual(["driving", "stopped", "login"]);

    await expect(host.connect()).rejects.toThrow("사용자가 로그인 창을 쓰는 중입니다. 사용자가 그 창을 닫은 뒤 다시 시도하세요.");
    expect(children).toHaveLength(2);

    children[1].exit();
    expect(host.mode).toBe("stopped");
    await host.connect();
    expect(children).toHaveLength(3);
    expect(host.mode).toBe("driving");
  });

  it("opens only one sign-in window", async () => {
    const { host, children } = setup();
    await host.openLogin("https://accounts.google.com/");
    await host.openLogin("https://accounts.google.com/");
    expect(children).toHaveLength(1);
  });

  it("opens one sign-in window for a double click, and will not drive while it is opening", async () => {
    const { host, children } = setup();
    await host.connect();
    const first = host.openLogin("https://accounts.google.com/");
    const second = host.openLogin("https://accounts.google.com/");
    await expect(host.connect()).rejects.toThrow("사용자가 로그인 창을 쓰는 중입니다");
    await Promise.all([first, second]);
    expect(children).toHaveLength(2);
    expect(host.mode).toBe("login");
  });

  it("will not delete a profile that a Chrome left open from an earlier run still holds", async () => {
    const { host, removed } = setup({ inUse: () => true });
    await expect(host.clearProfile()).rejects.toThrow("세션 브라우저의 프로필을 쓰는 Chrome 창이 열려 있습니다. 그 창을 닫은 뒤 다시 지우세요.");
    expect(removed).toEqual([]);
  });

  it("does not launch into a profile that is being deleted", async () => {
    let release!: () => void;
    const children: unknown[] = [];
    const host = new ChromeHost({
      locate: () => CHROME,
      profileRoot: "data",
      spawn: ((file: string, args: string[], options: Record<string, unknown>) => {
        const child = new FakeChild(file, args, options);
        children.push(child);
        return child;
      }) as never,
      onModeChanged: () => {},
      onDrivingLost: () => {},
      profileInUse: () => false,
      makeDir: () => {},
      removeDir: () => new Promise<void>((resolve) => (release = resolve)),
    });
    const clearing = host.clearProfile();
    await new Promise((resolve) => setImmediate(resolve));
    await expect(host.connect()).rejects.toThrow("세션 브라우저의 데이터를 지우는 중입니다. 잠시 뒤 다시 시도하세요.");
    expect(children).toHaveLength(0);
    release();
    await clearing;
    await host.connect();
    expect(children).toHaveLength(1);
  });

  it("tells the user when the sign-in window could not be started", async () => {
    const { host, modes } = setup({
      prepare: (child) => {
        child.failToSpawn = new Error("spawn EACCES");
      },
    });
    await expect(host.openLogin("https://accounts.google.com/")).rejects.toThrow("로그인 창을 띄우지 못했습니다: spawn EACCES");
    expect(host.mode).toBe("stopped");
    expect(modes).toEqual([]);
  });

  it("kills a Chrome that ignores Browser.close", async () => {
    vi.useFakeTimers();
    try {
      const { host, children } = setup();
      await host.connect();
      children[0].answers = false;
      const stopping = host.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      await stopping;
      expect(children[0].kill).toHaveBeenCalled();
      expect(host.mode).toBe("stopped");
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the user's sign-in window alone on stop, and will not delete the profile under it", async () => {
    const { host, children, removed } = setup();
    await host.openLogin("https://accounts.google.com/");
    await host.stop();
    expect(children[0].kill).not.toHaveBeenCalled();
    expect(host.mode).toBe("login");
    await expect(host.clearProfile()).rejects.toThrow("Chrome 창이 열려 있습니다");
    expect(removed).toEqual([]);
  });

  it("clears the profile after closing the driven Chrome", async () => {
    const { host, children, removed } = setup();
    await host.connect();
    await host.clearProfile();
    expect(children[0].exited).toBe(true);
    expect(removed).toEqual([path.join("data", "agent-chrome-profile")]);
  });
});
