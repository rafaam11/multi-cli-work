import type { ChildProcess, spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CdpClosedError, CdpPipe } from "./cdp-pipe";
import type { LocatedBrowser } from "./chrome-locator";

/**
 * stopped: no browser of ours is running.
 * driving: Chrome runs with a debugging pipe and sessions drive its windows.
 * login:   Chrome runs with NO debugger so the user can sign in (Google refuses sign-in in a
 *          browser that is being driven). Sessions cannot browse until that window is closed.
 */
export type ChromeMode = "stopped" | "driving" | "login";

/** A failure whose message is written for the session and the user to read. */
export class ChromeHostError extends Error {}

export interface ChromeHostOptions {
  locate(): LocatedBrowser | null;
  /** `<userData>/agent-chrome-profile`; each browser kind gets its own folder inside. */
  profileRoot: string;
  spawn: typeof nodeSpawn;
  onModeChanged(mode: ChromeMode): void;
  /** Driving ended for any reason: crash, update, the user quit Chrome, or we closed it. */
  onDrivingLost(): void;
  /** Another browser process holds this profile. Default: the profile's lockfile on Windows. */
  profileInUse?(profileDir: string): boolean;
  makeDir?(dir: string): void;
  removeDir?(dir: string): Promise<void>;
}

const NO_BROWSER = "Chrome을 찾지 못했습니다. 설치하거나 설정 › 일반 › 세션 브라우저에 실행 파일 경로를 적으세요.";
const LOGIN_OPEN = "사용자가 로그인 창을 쓰는 중입니다. 사용자가 그 창을 닫은 뒤 다시 시도하세요.";
const PROFILE_IN_USE = "세션 브라우저의 프로필을 쓰는 Chrome 창이 이미 열려 있습니다. 그 창을 닫은 뒤 다시 시도하세요.";
const CLEAR_WHILE_OPEN = "세션 브라우저의 프로필을 쓰는 Chrome 창이 열려 있습니다. 그 창을 닫은 뒤 다시 지우세요.";
const EARLY_EXIT = "세션 브라우저(Chrome)가 뜨자마자 끝났습니다. 같은 프로필을 쓰는 Chrome 창이 열려 있으면 닫고 다시 시도하세요.";
const CLEARING = "세션 브라우저의 데이터를 지우는 중입니다. 잠시 뒤 다시 시도하세요.";
const PROFILE_KINDS = ["chrome", "edge"] as const;
const READY_TIMEOUT_MS = 20_000;
const CLOSE_GRACE_MS = 5_000;

/**
 * No flag here hides that the browser is automated, and no port is opened: only the process
 * holding the pipe can drive it. `--no-startup-window` keeps Chrome from opening a window of its
 * own; every window is one a session asked for.
 */
export function drivingArgs(profileDir: string): string[] {
  return [`--user-data-dir=${profileDir}`, "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--no-startup-window"];
}

export function loginArgs(profileDir: string, startUrl: string): string[] {
  return [`--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", startUrl];
}

/** Chrome on Windows keeps `<profile>/lockfile` open exclusively for as long as it runs. */
function lockfileHeld(profileDir: string): boolean {
  if (process.platform !== "win32") return false;
  try {
    fs.closeSync(fs.openSync(path.join(profileDir, "lockfile"), "r+"));
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EBUSY" || code === "EPERM" || code === "EACCES";
  }
}

export class ChromeHost {
  private currentMode: ChromeMode = "stopped";
  private located: LocatedBrowser | null = null;
  private child: ChildProcess | null = null;
  private pipe: CdpPipe | null = null;
  private connecting: Promise<CdpPipe> | null = null;
  private loginChild: ChildProcess | null = null;
  /** The sign-in window is on its way up: the driven Chrome is closing, or the new one is being spawned. */
  private loginOpening: Promise<void> | null = null;
  private clearing: Promise<void> | null = null;

  constructor(private readonly options: ChromeHostOptions) {}

  get mode(): ChromeMode {
    return this.currentMode;
  }

  /** What is running, or ran last. Null until something was found. */
  get browser(): LocatedBrowser | null {
    return this.located;
  }

  /** The pipe to the driven Chrome, launching it if needed. Concurrent callers share one launch. */
  connect(): Promise<CdpPipe> {
    if (this.currentMode === "login" || this.loginOpening) return Promise.reject(new ChromeHostError(LOGIN_OPEN));
    if (this.clearing) return Promise.reject(new ChromeHostError(CLEARING));
    if (this.pipe && !this.pipe.closed) return Promise.resolve(this.pipe);
    this.connecting ??= this.launch().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  /** Closes the driven Chrome, then opens the same profile with no debugger attached. */
  openLogin(startUrl: string): Promise<void> {
    if (this.currentMode === "login") return Promise.resolve();
    if (this.clearing) return Promise.reject(new ChromeHostError(CLEARING));
    // A second press while the first is still closing Chrome must not spawn a second window.
    this.loginOpening ??= this.launchLogin(startUrl).finally(() => {
      this.loginOpening = null;
    });
    return this.loginOpening;
  }

  private async launchLogin(startUrl: string): Promise<void> {
    await this.stop();
    const { browser, profileDir } = this.prepareProfile();
    const child = this.options.spawn(browser.path, loginArgs(profileDir, startUrl), { detached: true, stdio: "ignore" });
    // Detached and unreferenced: the window is the user's, and outlives this app.
    child.unref();
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (error) => reject(new ChromeHostError(`로그인 창을 띄우지 못했습니다: ${error.message}`)));
    });
    this.loginChild = child;
    const ended = () => {
      if (this.loginChild !== child) return;
      this.loginChild = null;
      this.setMode("stopped");
    };
    child.once("exit", ended);
    child.once("error", ended);
    this.setMode("login");
  }

  /** Asks Chrome to close so it saves its cookies, and kills it only if it will not. Leaves a sign-in window alone. */
  async stop(): Promise<void> {
    if (this.connecting) await this.connecting.catch(() => {});
    const child = this.child;
    if (!child) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    this.pipe?.send("Browser.close").catch(() => {});
    const timer = setTimeout(() => child.kill(), CLOSE_GRACE_MS);
    await exited;
    clearTimeout(timer);
  }

  clearProfile(): Promise<void> {
    if (this.currentMode === "login" || this.loginOpening) return Promise.reject(new ChromeHostError(CLEAR_WHILE_OPEN));
    this.clearing ??= this.removeProfile().finally(() => {
      this.clearing = null;
    });
    return this.clearing;
  }

  private async removeProfile(): Promise<void> {
    await this.stop();
    // A sign-in window outlives the app, so one from an earlier run may still hold the profile.
    const inUse = this.options.profileInUse ?? lockfileHeld;
    if (PROFILE_KINDS.some((kind) => inUse(path.join(this.options.profileRoot, kind)))) throw new ChromeHostError(CLEAR_WHILE_OPEN);
    const remove = this.options.removeDir ?? ((dir: string) => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }));
    await remove(this.options.profileRoot);
  }

  private prepareProfile(): { browser: LocatedBrowser; profileDir: string } {
    const browser = this.options.locate();
    if (!browser) throw new ChromeHostError(NO_BROWSER);
    this.located = browser;
    const profileDir = path.join(this.options.profileRoot, browser.kind);
    (this.options.makeDir ?? ((dir: string) => fs.mkdirSync(dir, { recursive: true })))(profileDir);
    if ((this.options.profileInUse ?? lockfileHeld)(profileDir)) throw new ChromeHostError(PROFILE_IN_USE);
    return { browser, profileDir };
  }

  private async launch(): Promise<CdpPipe> {
    const { browser, profileDir } = this.prepareProfile();
    const child = this.options.spawn(browser.path, drivingArgs(profileDir), { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    const pipe = new CdpPipe(child.stdio[3] as NodeJS.WritableStream, child.stdio[4] as NodeJS.ReadableStream);
    let ready = false;
    const gone = new Promise<never>((_, reject) => {
      child.once("exit", () => {
        pipe.close();
        if (!ready) {
          // Usually it handed its work to a Chrome already holding the profile; it may also have crashed.
          reject(new ChromeHostError(EARLY_EXIT));
          return;
        }
        if (this.child !== child) return;
        this.child = null;
        this.pipe = null;
        this.setMode("stopped");
        this.options.onDrivingLost();
      });
      child.once("error", (error) => {
        pipe.close();
        if (!ready) reject(new ChromeHostError(`세션 브라우저를 띄우지 못했습니다: ${error.message}`));
      });
    });
    gone.catch(() => {});
    try {
      await Promise.race([pipe.send("Browser.getVersion", {}, undefined, READY_TIMEOUT_MS), gone]);
    } catch (error) {
      pipe.close();
      if (child.exitCode === null) child.kill();
      // The pipe usually closes a moment before the exit event arrives; both mean the same here.
      throw error instanceof CdpClosedError ? new ChromeHostError(EARLY_EXIT) : error;
    }
    ready = true;
    this.child = child;
    this.pipe = pipe;
    this.setMode("driving");
    return pipe;
  }

  private setMode(mode: ChromeMode): void {
    if (this.currentMode === mode) return;
    this.currentMode = mode;
    this.options.onModeChanged(mode);
  }
}
