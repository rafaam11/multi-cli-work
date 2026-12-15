// @vitest-environment node

import type { BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";
import type { HostPairing } from "./host-registry";
import type { SavedWindowBounds, WindowBoundsStore } from "./remote-window-bounds";
import {
  REMOTE_SHELL_CHANNELS,
  REMOTE_WINDOW_LOAD_TIMEOUT_MS,
  remoteWindowUrl,
  RemoteWindows,
  type RemoteShellEvent,
} from "./remote-windows";

type Listener = (...args: any[]) => unknown;

function fakeWindow(id: number) {
  const contents = new Map<string, Listener>();
  const windowEvents = new Map<string, Listener>();
  const sessionEvents = new Map<string, Listener>();
  let destroyed = false;
  const destroy = () => {
    destroyed = true;
    windowEvents.get("closed")?.();
  };
  // 실제 창은 close 이벤트를 먼저 내고 닫힌다. destroy()는 close 이벤트 없이 부순다.
  const close = () => {
    windowEvents.get("close")?.();
    destroy();
  };
  const session = {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    on: vi.fn((name: string, listener: Listener) => sessionEvents.set(name, listener)),
  };
  const window = {
    webContents: {
      id,
      session,
      setWindowOpenHandler: vi.fn(),
      on: vi.fn((name: string, listener: Listener) => contents.set(name, listener)),
    },
    on: vi.fn((name: string, listener: Listener) => windowEvents.set(name, listener)),
    loadURL: vi.fn(async (_url: string) => undefined),
    isDestroyed: () => destroyed,
    isMinimized: vi.fn(() => false),
    isFocused: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    close: vi.fn(close),
    destroy: vi.fn(destroy),
    maximize: vi.fn(),
    isMaximized: vi.fn(() => false),
    getNormalBounds: vi.fn(() => ({ x: 0, y: 0, width: 1200, height: 800 })),
    // 창 테두리(Windows 기본 16×39)를 뺀 것이 콘텐츠다.
    getBounds: vi.fn(() => ({ x: 0, y: 0, width: 1200, height: 800 })),
    getContentBounds: vi.fn(() => ({ x: 8, y: 31, width: 1184, height: 761 })),
    setBounds: vi.fn(),
    setMinimumSize: vi.fn(),
    setContentSize: vi.fn(),
  };
  return { window, contents, windowEvents, sessionEvents, session };
}

const PAIRING: HostPairing = { hostId: "host-1", hostName: "회사PC", address: "100.64.0.9:47821", deviceId: "dev-1", token: "tok" };

function setup(pairing: HostPairing | null = PAIRING, saved: SavedWindowBounds | null = null) {
  const store = new Map<string, SavedWindowBounds>();
  if (saved) store.set("host-1", saved);
  const bounds: WindowBoundsStore = {
    get: vi.fn((hostId: string) => store.get(hostId) ?? null),
    set: vi.fn((hostId: string, value: SavedWindowBounds) => void store.set(hostId, value)),
  };
  const workAreas = vi.fn(() => [{ x: 0, y: 0, width: 1920, height: 1040 }]);
  const fakes: Array<ReturnType<typeof fakeWindow>> = [];
  const channels = new Map<string, (event: RemoteShellEvent, ...args: unknown[]) => void>();
  const createWindow = vi.fn((_options: Electron.BrowserWindowConstructorOptions) => {
    const fake = fakeWindow(100 + fakes.length);
    fakes.push(fake);
    return fake.window as unknown as BrowserWindow;
  });
  const onUnpaired = vi.fn(async (_hostId: string) => undefined);
  const showMainWindow = vi.fn();
  const writeClipboard = vi.fn((_text: string) => undefined);
  const windows = new RemoteWindows({
    createWindow,
    ipc: { on: (channel, listener) => channels.set(channel, listener) },
    preloadPath: "/out/preload/remote-shell.js",
    pairing: vi.fn(async () => pairing),
    onUnpaired,
    showMainWindow,
    writeClipboard,
    bounds,
    workAreas,
  });
  const ask = (channel: string, event: Omit<RemoteShellEvent, "returnValue">, ...args: unknown[]) => {
    const full: RemoteShellEvent = { ...event };
    channels.get(channel)!(full, ...args);
    return full.returnValue;
  };
  return { windows, fakes, createWindow, onUnpaired, showMainWindow, writeClipboard, ask, bounds, workAreas };
}

const HOST_FRAME = { url: "http://100.64.0.9:47821/mobile/", parent: null };

describe("remoteWindowUrl", () => {
  it("points at the host's served UI, optionally at one session", () => {
    expect(remoteWindowUrl("100.64.0.9:47821")).toBe("http://100.64.0.9:47821/mobile/");
    expect(remoteWindowUrl("100.64.0.9:47821", "a b")).toBe("http://100.64.0.9:47821/mobile/#session=a%20b");
  });
});

describe("RemoteWindows", () => {
  it("opens a locked-down window on the host's page", async () => {
    const { windows, fakes, createWindow } = setup();
    await windows.open("host-1");
    const options = createWindow.mock.calls[0]![0];
    expect(options.webPreferences).toEqual({
      preload: "/out/preload/remote-shell.js",
      partition: "remote-host-1",
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    });
    expect(options.title).toBe("회사PC — 원격");
    // 최소 크기는 콘텐츠 기준이어야 한다 — 창 테두리만큼 모자라면 넓은 화면이 폰 화면으로 바뀐다.
    expect(options).toMatchObject({ minWidth: 800, useContentSize: true });
    const fake = fakes[0]!;
    expect(fake.window.loadURL).toHaveBeenCalledWith("http://100.64.0.9:47821/mobile/");
    expect(fake.window.show).toHaveBeenCalled();

    // 다른 출처로는 못 간다.
    const away = { preventDefault: vi.fn() };
    fake.contents.get("will-navigate")!(away, "http://example.com/");
    expect(away.preventDefault).toHaveBeenCalledOnce();
    const stay = { preventDefault: vi.fn() };
    fake.contents.get("will-navigate")!(stay, "http://100.64.0.9:47821/mobile/#session=x");
    expect(stay.preventDefault).not.toHaveBeenCalled();
    const popup = fake.window.webContents.setWindowOpenHandler.mock.calls[0]![0] as () => { action: string };
    expect(popup()).toEqual({ action: "deny" });

    // 권한 요청과 다운로드는 모두 거부한다.
    const callback = vi.fn();
    (fake.session.setPermissionRequestHandler.mock.calls[0]![0] as Listener)({}, "media", callback);
    expect(callback).toHaveBeenCalledWith(false);
    expect((fake.session.setPermissionCheckHandler.mock.calls[0]![0] as Listener)()).toBe(false);
    const download = { preventDefault: vi.fn() };
    fake.sessionEvents.get("will-download")!(download);
    expect(download.preventDefault).toHaveBeenCalledOnce();
  });

  it("opens at 1200x800 content with an 800x500 minimum when nothing was saved", async () => {
    const { windows, createWindow, fakes } = setup();
    await windows.open("host-1");
    const options = createWindow.mock.calls[0]![0];
    expect(options).toMatchObject({ width: 1200, height: 800, minWidth: 800, minHeight: 500, useContentSize: true });
    expect(options.x).toBeUndefined();
    expect(fakes[0]!.window.maximize).not.toHaveBeenCalled();
  });

  it("restores saved bounds and maximizes after showing", async () => {
    const saved = { x: 100, y: 50, width: 1000, height: 700, maximized: true };
    const { windows, createWindow, fakes } = setup(PAIRING, saved);
    await windows.open("host-1");
    const options = createWindow.mock.calls[0]![0];
    expect(options).toMatchObject({ x: 100, y: 50, width: 1000, height: 700, minWidth: 800, minHeight: 500 });
    expect(options.useContentSize).toBeFalsy();
    const { show, maximize } = fakes[0]!.window;
    expect(maximize).toHaveBeenCalledOnce();
    expect(show.mock.invocationCallOrder[0]).toBeLessThan(maximize.mock.invocationCallOrder[0]!);
  });

  it("applies the saved bounds again once the window exists, before fitting and showing it", async () => {
    // At 125% Windows scaling a window built from bounds comes out bigger (900×602 → 904×607), and the
    // grown size would be saved on close. setBounds on the created window lands within a pixel.
    const saved = { x: 100, y: 50, width: 1000, height: 700, maximized: false };
    const { windows, fakes } = setup(PAIRING, saved);
    await windows.open("host-1");
    const { setBounds, setMinimumSize, show } = fakes[0]!.window;
    expect(setBounds).toHaveBeenCalledExactlyOnceWith({ x: 100, y: 50, width: 1000, height: 700 });
    expect(setBounds.mock.invocationCallOrder[0]).toBeLessThan(setMinimumSize.mock.invocationCallOrder[0]!);
    expect(setBounds.mock.invocationCallOrder[0]).toBeLessThan(show.mock.invocationCallOrder[0]!);
  });

  it("does not move a window that opens at the default size", async () => {
    const { windows, fakes } = setup();
    await windows.open("host-1");
    expect(fakes[0]!.window.setBounds).not.toHaveBeenCalled();
  });

  it("keeps at least 800x500 of content in a restored window, whose saved size counts the frame", async () => {
    // 옛 최소(테두리 포함 800×500)로 저장된 창 — 콘텐츠는 784×461이다.
    const saved = { x: 100, y: 50, width: 800, height: 500, maximized: false };
    const { windows, createWindow, fakes } = setup(PAIRING, saved);
    createWindow.mockImplementationOnce(() => {
      const fake = fakeWindow(100);
      fake.window.getBounds.mockReturnValue({ x: 100, y: 50, width: 800, height: 500 });
      fake.window.getContentBounds.mockReturnValue({ x: 108, y: 81, width: 784, height: 461 });
      fakes.push(fake);
      return fake.window as unknown as BrowserWindow;
    });
    await windows.open("host-1");
    const { setMinimumSize, setContentSize, show } = fakes[0]!.window;
    expect(setMinimumSize).toHaveBeenCalledExactlyOnceWith(816, 539);
    expect(setContentSize).toHaveBeenCalledExactlyOnceWith(800, 500);
    expect(setContentSize.mock.invocationCallOrder[0]).toBeLessThan(show.mock.invocationCallOrder[0]!);
  });

  it("leaves a restored window that is already big enough at its saved size", async () => {
    const saved = { x: 100, y: 50, width: 1000, height: 700, maximized: false };
    const { windows, fakes } = setup(PAIRING, saved);
    await windows.open("host-1");
    expect(fakes[0]!.window.setMinimumSize).toHaveBeenCalledExactlyOnceWith(816, 539);
    expect(fakes[0]!.window.setContentSize).not.toHaveBeenCalled();
  });

  it("saves the normal bounds and the maximized state when the window closes", async () => {
    const { windows, fakes, bounds } = setup();
    await windows.open("host-1");
    fakes[0]!.window.getNormalBounds.mockReturnValue({ x: 30, y: 40, width: 900, height: 650 });
    fakes[0]!.window.isMaximized.mockReturnValue(true);
    windows.closeHost("host-1");
    expect(bounds.set).toHaveBeenCalledWith("host-1", { x: 30, y: 40, width: 900, height: 650, maximized: true });
  });

  it("saves the current bounds of a window that is neither maximized nor minimized", async () => {
    // 창 관리자가 받아 주지 않은 최대화 요청(Xvfb)은 복원 크기(getNormalBounds)를 그 순간 값에 묶어 둔다.
    // 그 뒤에 옮기고 키운 창은 지금 자리가 곧 복원할 자리다.
    const { windows, fakes, bounds } = setup();
    await windows.open("host-1");
    fakes[0]!.window.getNormalBounds.mockReturnValue({ x: 40, y: 112, width: 1000, height: 650 });
    fakes[0]!.window.getBounds.mockReturnValue({ x: 40, y: 30, width: 900, height: 600 });
    windows.closeHost("host-1");
    expect(bounds.set).toHaveBeenCalledWith("host-1", { x: 40, y: 30, width: 900, height: 600, maximized: false });
  });

  it("saves the normal bounds of a minimized window", async () => {
    const { windows, fakes, bounds } = setup();
    await windows.open("host-1");
    fakes[0]!.window.getNormalBounds.mockReturnValue({ x: 30, y: 40, width: 900, height: 650 });
    fakes[0]!.window.getBounds.mockReturnValue({ x: -32000, y: -32000, width: 160, height: 28 });
    fakes[0]!.window.isMinimized.mockReturnValue(true);
    windows.closeHost("host-1");
    expect(bounds.set).toHaveBeenCalledWith("host-1", { x: 30, y: 40, width: 900, height: 650, maximized: false });
  });

  it("drops saved bounds that no longer fit a screen", async () => {
    const saved = { x: 3000, y: 100, width: 1000, height: 700, maximized: true };
    const { windows, createWindow, fakes } = setup(PAIRING, saved);
    await windows.open("host-1");
    const options = createWindow.mock.calls[0]![0];
    expect(options).toMatchObject({ width: 1200, height: 800, useContentSize: true });
    expect(options.x).toBeUndefined();
    expect(fakes[0]!.window.maximize).not.toHaveBeenCalled();
  });

  it("hands the token only to the host's own main frame", async () => {
    const { windows, ask } = setup();
    await windows.open("host-1");
    const channel = REMOTE_SHELL_CHANNELS.pairing;
    expect(JSON.parse(String(ask(channel, { sender: { id: 100 }, senderFrame: HOST_FRAME })))).toEqual({
      token: "tok",
      deviceId: "dev-1",
      hostName: "회사PC",
    });
    expect(ask(channel, { sender: { id: 100 }, senderFrame: { url: "http://evil.example/", parent: null } })).toBe("");
    expect(ask(channel, { sender: { id: 100 }, senderFrame: { ...HOST_FRAME, parent: {} } })).toBe("");
    expect(ask(channel, { sender: { id: 100 }, senderFrame: null })).toBe("");
    expect(ask(channel, { sender: { id: 999 }, senderFrame: HOST_FRAME })).toBe("");
  });

  it("refuses a host that needs pairing again", async () => {
    const { windows, createWindow } = setup(null);
    await expect(windows.open("host-1")).rejects.toThrow("다시 페어링");
    expect(createWindow).not.toHaveBeenCalled();
  });

  it("brings the open window forward instead of opening a second one", async () => {
    const { windows, fakes, createWindow } = setup();
    await windows.open("host-1");
    await windows.open("host-1", "s2");
    expect(createWindow).toHaveBeenCalledOnce();
    expect(fakes[0]!.window.loadURL.mock.calls.at(-1)![0]).toMatch(/^http:\/\/100\.64\.0\.9:47821\/mobile\/#session=s2&n=\d+$/);
    expect(fakes[0]!.window.focus).toHaveBeenCalled();
  });

  it("asks for the same session again with an address the page has not seen", async () => {
    const { windows, fakes } = setup();
    await windows.open("host-1");
    // 알림으로 s2를 열고, 사용자가 화면에서 다른 세션으로 옮긴 뒤, s2의 알림을 또 누른다. 주소가
    // 지난번과 같으면 페이지는 아무 변화도 보지 못한다(hashchange가 없다).
    await windows.open("host-1", "s2");
    await windows.open("host-1", "s2");
    const [first, second] = fakes[0]!.window.loadURL.mock.calls.slice(-2).map((call) => call[0]);
    expect(first).toContain("#session=s2");
    expect(second).toContain("#session=s2");
    expect(second).not.toBe(first);
  });

  it("clears the pairing when the page reports it was rejected", async () => {
    const { windows, fakes, onUnpaired, ask } = setup();
    await windows.open("host-1");
    ask(REMOTE_SHELL_CHANNELS.unpaired, { sender: { id: 100 }, senderFrame: { url: "http://evil.example/", parent: null } });
    expect(onUnpaired).not.toHaveBeenCalled();
    ask(REMOTE_SHELL_CHANNELS.unpaired, { sender: { id: 100 }, senderFrame: HOST_FRAME });
    expect(onUnpaired).toHaveBeenCalledWith("host-1");
    expect(fakes[0]!.window.close).toHaveBeenCalled();
    // 닫힌 창은 더 이상 토큰을 받지 못한다.
    expect(ask(REMOTE_SHELL_CHANNELS.pairing, { sender: { id: 100 }, senderFrame: HOST_FRAME })).toBe("");
  });

  describe("a page that asks to copy text", () => {
    const HOST = { sender: { id: 100 }, senderFrame: HOST_FRAME };
    const MEBIBYTE = 1024 * 1024;

    async function focusedWindow() {
      const all = setup();
      await all.windows.open("host-1");
      all.fakes[0]!.window.isFocused.mockReturnValue(true);
      const copy = (event: Omit<RemoteShellEvent, "returnValue">, ...args: unknown[]) =>
        all.ask(REMOTE_SHELL_CHANNELS.copy, event, ...args);
      return { ...all, copy };
    }

    it("puts the text on this PC's clipboard", async () => {
      const { copy, writeClipboard } = await focusedWindow();
      copy(HOST, "한글\nabc");
      expect(writeClipboard).toHaveBeenCalledExactlyOnceWith("한글\nabc");
    });

    it("is refused unless it is the host's own main frame", async () => {
      const { copy, writeClipboard } = await focusedWindow();
      copy({ ...HOST, senderFrame: { url: "http://evil.example/", parent: null } }, "x");
      copy({ ...HOST, senderFrame: { ...HOST_FRAME, parent: {} } }, "x");
      copy({ ...HOST, senderFrame: null }, "x");
      copy({ ...HOST, sender: { id: 999 } }, "x");
      expect(writeClipboard).not.toHaveBeenCalled();
    });

    it("is refused while the user is not in that window", async () => {
      const { copy, writeClipboard, fakes } = await focusedWindow();
      fakes[0]!.window.isFocused.mockReturnValue(false);
      copy(HOST, "x");
      expect(writeClipboard).not.toHaveBeenCalled();
    });

    it("is refused when it does not send a text of at most 1 MiB", async () => {
      const { copy, writeClipboard } = await focusedWindow();
      copy(HOST);
      copy(HOST, { text: "x" });
      copy(HOST, "a".repeat(MEBIBYTE + 1));
      expect(writeClipboard).not.toHaveBeenCalled();
      copy(HOST, "a".repeat(MEBIBYTE));
      expect(writeClipboard).toHaveBeenCalledTimes(1);
    });
  });

  it("goes back to the main window on request", async () => {
    const { windows, fakes, showMainWindow, ask } = setup();
    await windows.open("host-1");
    ask(REMOTE_SHELL_CHANNELS.back, { sender: { id: 100 }, senderFrame: HOST_FRAME });
    expect(fakes[0]!.window.close).toHaveBeenCalled();
    expect(showMainWindow).toHaveBeenCalled();
  });

  it("closes the window and says so when the host cannot be reached", async () => {
    const { windows, fakes, createWindow } = setup();
    createWindow.mockImplementationOnce(() => {
      const fake = fakeWindow(100);
      fake.window.loadURL.mockRejectedValueOnce(new Error("ERR_CONNECTION_REFUSED"));
      fakes.push(fake);
      return fake.window as unknown as BrowserWindow;
    });
    await expect(windows.open("host-1")).rejects.toThrow("호스트에 연결하지 못했습니다");
    expect(fakes[0]!.window.destroy).toHaveBeenCalled();
    expect(fakes[0]!.window.show).not.toHaveBeenCalled();
  });

  it("waits for a window that is still loading instead of showing it blank", async () => {
    const { windows, fakes, createWindow } = setup();
    let finishLoad: () => void = () => undefined;
    createWindow.mockImplementationOnce(() => {
      const fake = fakeWindow(100);
      fake.window.loadURL.mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            finishLoad = () => resolve(undefined);
          }),
      );
      fakes.push(fake);
      return fake.window as unknown as BrowserWindow;
    });
    const first = windows.open("host-1");
    const second = windows.open("host-1");
    await vi.waitFor(() => expect(createWindow).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fakes[0]!.window.show).not.toHaveBeenCalled();
    finishLoad();
    await Promise.all([first, second]);
    expect(createWindow).toHaveBeenCalledOnce();
    expect(fakes[0]!.window.show).toHaveBeenCalled();
  });

  it("gives up on a host that does not answer in time", async () => {
    vi.useFakeTimers();
    try {
      const { windows, fakes, createWindow } = setup();
      createWindow.mockImplementationOnce(() => {
        const fake = fakeWindow(100);
        fake.window.loadURL.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
        fakes.push(fake);
        return fake.window as unknown as BrowserWindow;
      });
      const failed = expect(windows.open("host-1")).rejects.toThrow("호스트에 연결하지 못했습니다");
      await vi.advanceTimersByTimeAsync(REMOTE_WINDOW_LOAD_TIMEOUT_MS);
      await failed;
      expect(fakes[0]!.window.destroy).toHaveBeenCalled();
      // 다음 시도는 새 창으로 한다.
      await windows.open("host-1");
      expect(createWindow).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing when the user closes the window while it loads", async () => {
    const { windows, fakes, createWindow } = setup();
    createWindow.mockImplementationOnce(() => {
      const fake = fakeWindow(100);
      fake.window.destroy.mockImplementation(() => {
        throw new Error("Object has been destroyed");
      });
      fake.window.loadURL.mockImplementationOnce(async () => {
        fake.window.close();
        throw new Error("ERR_ABORTED");
      });
      fakes.push(fake);
      return fake.window as unknown as BrowserWindow;
    });
    await expect(windows.open("host-1")).resolves.toBeUndefined();
    expect(fakes[0]!.window.show).not.toHaveBeenCalled();
  });

  it("knows whether a host's window is focused", async () => {
    const { windows, fakes } = setup();
    expect(windows.isFocused("host-1")).toBe(false);
    await windows.open("host-1");
    fakes[0]!.window.isFocused.mockReturnValue(true);
    expect(windows.isFocused("host-1")).toBe(true);
    expect(windows.isFocused("host-other")).toBe(false);
    windows.closeHost("host-1");
    expect(windows.isFocused("host-1")).toBe(false);
  });

  it("closes a host's window, or all of them", async () => {
    const { windows, fakes } = setup();
    await windows.open("host-1");
    windows.closeHost("host-other");
    expect(fakes[0]!.window.close).not.toHaveBeenCalled();
    windows.closeHost("host-1");
    expect(fakes[0]!.window.close).toHaveBeenCalledOnce();
    await windows.open("host-1");
    windows.closeAll();
    expect(fakes[1]!.window.close).toHaveBeenCalledOnce();
  });
});
