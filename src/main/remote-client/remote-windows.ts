import type { BrowserWindow, BrowserWindowConstructorOptions, Session } from "electron";
import { isSameOriginNavigation, secureBrowserWindow } from "../window-security";
import type { HostPairing } from "./host-registry";
import { fitsOnScreen, type WindowBoundsStore } from "./remote-window-bounds";

/** preload(src/preload/remote-shell.ts)와 맞춘 채널. 그 파일은 electron만 import하므로 문자열을 따로 적는다. */
export const REMOTE_SHELL_CHANNELS = {
  pairing: "remote-shell:pairing",
  unpaired: "remote-shell:unpaired",
  back: "remote-shell:back",
  copy: "remote-shell:copy",
} as const;

/** 원격 페이지가 한 번에 클립보드에 넣을 수 있는 글자 수. */
const MAX_COPY_LENGTH = 1024 * 1024;

/** ipcMain 이벤트에서 여기서 보는 부분. */
export interface RemoteShellEvent {
  sender: { id: number };
  senderFrame: { url: string; parent: unknown } | null;
  returnValue?: unknown;
}

export interface RemoteWindowsOptions {
  createWindow(options: BrowserWindowConstructorOptions): BrowserWindow;
  ipc: { on(channel: string, listener: (event: RemoteShellEvent, ...args: unknown[]) => void): unknown };
  /** out/preload/remote-shell.js */
  preloadPath: string;
  pairing(hostId: string): Promise<HostPairing | null>;
  /** 호스트가 이 기기의 토큰을 거절했다. */
  onUnpaired(hostId: string): Promise<void>;
  showMainWindow(): void;
  /** 이 PC의 클립보드에 쓴다. */
  writeClipboard(text: string): void;
  /** 호스트별 창 위치·크기. 없으면 기억하지 않는다. */
  bounds?: WindowBoundsStore;
  /** 지금 연결된 화면들의 작업 영역. 저장된 위치가 아직 화면 안인지 가리는 데 쓴다. */
  workAreas?(): Array<{ x: number; y: number; width: number; height: number }>;
}

interface OpenWindow {
  hostId: string;
  origin: string;
  /** 브리지가 동기로 달라고 하므로 창을 열 때 만들어 둔다. */
  pairingJson: string;
  window: BrowserWindow;
}

const UNREACHABLE = "호스트에 연결하지 못했습니다. 그 PC의 앱이 켜져 있는지와 Tailscale 연결을 확인하세요";

/** 데스크 앱이 들어가는 최소 콘텐츠 크기. 옛 호스트 UI도 760px 이상이면 넓은 배치를 쓴다. */
const MIN_CONTENT = { width: 800, height: 500 } as const;

/**
 * 복원한 창은 저장한 테두리 포함 크기(getNormalBounds)로 열려서 minWidth·minHeight도 테두리 기준이 된다.
 * 처음 여는 창(useContentSize)과 같게 콘텐츠 800×500을 지킨다 — 최소를 테두리만큼 늘리고, 그보다 작게
 * 저장된 창(옛 테두리 기준 최소)은 콘텐츠를 최소로 키운다.
 */
function keepContentMinimum(window: BrowserWindow): void {
  const frame = window.getBounds();
  const content = window.getContentBounds();
  const extraWidth = Math.max(0, frame.width - content.width);
  const extraHeight = Math.max(0, frame.height - content.height);
  window.setMinimumSize(MIN_CONTENT.width + extraWidth, MIN_CONTENT.height + extraHeight);
  if (content.width < MIN_CONTENT.width || content.height < MIN_CONTENT.height) {
    window.setContentSize(Math.max(content.width, MIN_CONTENT.width), Math.max(content.height, MIN_CONTENT.height));
  }
}

/** 응답 없는 호스트를 기다리는 한도. 꺼진 Tailscale 기기는 TCP 타임아웃까지 수십 초를 끈다. */
export const REMOTE_WINDOW_LOAD_TIMEOUT_MS = 15_000;

export function remoteWindowUrl(address: string, sessionId?: string): string {
  return `http://${address}/mobile/${sessionId ? `#session=${encodeURIComponent(sessionId)}` : ""}`;
}

/**
 * 다른 PC가 서빙한 세션 화면을 띄우는 창들. 호스트마다 하나다. 그 페이지는 이 PC의 것이 아니므로
 * 샌드박스에 가두고, 자기 호스트 밖으로 못 나가게 하고, 토큰은 그 호스트의 메인 프레임에만 준다.
 */
export class RemoteWindows {
  /** webContents id → 창. */
  private readonly windows = new Map<number, OpenWindow>();
  /** hostId → 아직 로드 중인 창. 그동안 다시 열려는 요청은 이 결과를 같이 기다린다. */
  private readonly loading = new Map<string, Promise<void>>();
  private readonly securedSessions = new WeakSet<Session>();
  /**
   * 열려 있는 창에 세션을 가리킬 때 덧붙이는 번호. 사용자가 화면에서 다른 세션으로 옮겨도 주소의
   * 해시는 그대로라서, 같은 세션을 다시 가리키면 주소가 지난번과 같아지고 페이지는 아무 변화도 보지
   * 못한다. 번호가 달라야 hashchange가 난다.
   */
  private linkSeq = 0;

  constructor(private readonly options: RemoteWindowsOptions) {
    options.ipc.on(REMOTE_SHELL_CHANNELS.pairing, (event) => {
      event.returnValue = this.trusted(event)?.pairingJson ?? "";
    });
    options.ipc.on(REMOTE_SHELL_CHANNELS.unpaired, (event) => {
      const entry = this.trusted(event);
      if (!entry) return;
      this.closeWindow(entry);
      void this.options.onUnpaired(entry.hostId).catch(() => undefined);
    });
    options.ipc.on(REMOTE_SHELL_CHANNELS.back, (event) => {
      const entry = this.trusted(event);
      if (!entry) return;
      this.closeWindow(entry);
      this.options.showMainWindow();
    });
    options.ipc.on(REMOTE_SHELL_CHANNELS.copy, (event, text) => {
      // 사용자가 그 창을 쓰고 있을 때만 받는다 — 뒤에 있는 창이 다른 앱에서 복사한 것을 덮어쓰지 못하게.
      if (!this.trusted(event)?.window.isFocused()) return;
      if (typeof text !== "string" || text.length > MAX_COPY_LENGTH) return;
      this.options.writeClipboard(text);
    });
  }

  async open(hostId: string, sessionId?: string): Promise<void> {
    const pairing = await this.options.pairing(hostId);
    if (!pairing) throw new Error("이 PC는 다시 페어링해야 합니다");
    // 로드가 끝나지 않은 창을 빈 채로 내보이지 않는다 — 먼저 연 쪽의 결과(실패 포함)를 같이 받는다.
    // 기다릴 것이 없을 때는 await하지 않는다: 그 한 틱 사이에 다른 호출이 끼어들어 같은 창을 찾는다.
    for (let pending = this.loading.get(hostId); pending; pending = this.loading.get(hostId)) await pending;
    const url = remoteWindowUrl(pairing.address, sessionId);
    const existing = [...this.windows.values()].find((entry) => entry.hostId === hostId && !entry.window.isDestroyed());
    if (existing) {
      // 같은 문서에서 해시만 바뀐다 — 웹 UI가 hashchange로 그 세션을 연다.
      if (sessionId) {
        this.linkSeq += 1;
        await existing.window.loadURL(`${url}&n=${this.linkSeq}`).catch(() => undefined);
      }
      if (existing.window.isMinimized()) existing.window.restore();
      existing.window.show();
      existing.window.focus();
      return;
    }

    const loading = this.load(hostId, pairing, url);
    this.loading.set(hostId, loading);
    try {
      await loading;
    } finally {
      if (this.loading.get(hostId) === loading) this.loading.delete(hostId);
    }
  }

  private async load(hostId: string, pairing: HostPairing, url: string): Promise<void> {
    // 저장된 위치가 지금 화면에 없으면(모니터를 뗐다) 버리고 기본 크기로 연다.
    const saved = this.options.bounds?.get(hostId) ?? null;
    const restored = saved && fitsOnScreen(saved, this.options.workAreas?.() ?? []) ? saved : null;
    const window = this.options.createWindow({
      ...(restored
        ? { x: restored.x, y: restored.y, width: restored.width, height: restored.height }
        : {
            width: 1200,
            height: 800,
            // 기본 크기는 콘텐츠 기준이다 — 창 테두리만큼 모자라면 최소 크기에서 넓은 화면이 폰 화면으로 바뀐다.
            useContentSize: true,
          }),
      // 처음 여는 창은 콘텐츠 기준(useContentSize)이고, 복원한 창은 만든 뒤 keepContentMinimum이 맞춘다.
      minWidth: MIN_CONTENT.width,
      minHeight: MIN_CONTENT.height,
      show: false,
      backgroundColor: "#101214",
      title: `${pairing.hostName} — 원격`,
      webPreferences: {
        preload: this.options.preloadPath,
        partition: `remote-${hostId}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    if (restored) {
      // At a fractional Windows scale (125%) a window built from bounds comes out a few pixels bigger, and
      // that size is saved again on close, so the window would grow on every reopen. Applying the same
      // bounds to the created window lands within a pixel.
      window.setBounds({ x: restored.x, y: restored.y, width: restored.width, height: restored.height });
      keepContentMinimum(window);
    }
    const contents = window.webContents;
    const id = contents.id;
    const origin = new URL(url).origin;
    this.windows.set(id, {
      hostId,
      origin,
      pairingJson: JSON.stringify({ token: pairing.token, deviceId: pairing.deviceId, hostName: pairing.hostName }),
      window,
    });
    // 닫기 전에 읽는다 — 최대화·최소화 상태면 복원용 크기(getNormalBounds)를, 아니면 지금 자리를 저장한다.
    // 창 관리자가 받아 주지 않은 최대화 요청(창 관리자 없는 X 서버)은 복원 크기를 그 순간 값에 묶어 두므로,
    // 보통 상태의 창까지 getNormalBounds로 읽으면 그 뒤에 옮긴 자리를 잃는다.
    window.on("close", () => {
      const normal = window.isMaximized() || window.isMinimized() ? window.getNormalBounds() : window.getBounds();
      this.options.bounds?.set(hostId, {
        x: normal.x,
        y: normal.y,
        width: normal.width,
        height: normal.height,
        maximized: window.isMaximized(),
      });
    });
    window.on("closed", () => this.windows.delete(id));
    // 어느 PC의 창인지가 제목이다 — 페이지의 <title>이 덮어쓰지 못하게 한다.
    window.on("page-title-updated", (event) => event.preventDefault());
    secureBrowserWindow(window, origin, isSameOriginNavigation);
    this.secureSession(contents.session);

    const loaded = window.loadURL(url);
    // 시간 초과로 먼저 포기한 뒤에 늦게 오는 실패는 받을 곳이 없다.
    loaded.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("load timed out")), REMOTE_WINDOW_LOAD_TIMEOUT_MS);
    });
    try {
      await Promise.race([loaded, timedOut]);
    } catch {
      // 기다리다 사용자가 창을 닫았으면 알릴 것이 없다.
      if (window.isDestroyed()) return;
      window.destroy();
      this.windows.delete(id);
      throw new Error(UNREACHABLE);
    } finally {
      clearTimeout(timer);
    }
    if (window.isDestroyed()) return;
    window.show();
    if (restored?.maximized) window.maximize();
  }

  /** 사용자가 지금 그 호스트의 창을 보고 있는지 — 눈앞의 화면에 대한 알림은 내지 않는다. */
  isFocused(hostId: string): boolean {
    return [...this.windows.values()].some(
      (entry) => entry.hostId === hostId && !entry.window.isDestroyed() && entry.window.isFocused(),
    );
  }

  closeHost(hostId: string): void {
    for (const entry of [...this.windows.values()]) {
      if (entry.hostId === hostId) this.closeWindow(entry);
    }
  }

  closeAll(): void {
    for (const entry of [...this.windows.values()]) this.closeWindow(entry);
  }

  private closeWindow(entry: OpenWindow): void {
    if (!entry.window.isDestroyed()) entry.window.close();
  }

  /** 요청한 쪽이 열려 있는 원격 창의 메인 프레임이고, 그 창에 등록된 호스트 출처일 때만 창을 돌려준다. */
  private trusted(event: RemoteShellEvent): OpenWindow | null {
    const entry = this.windows.get(event.sender.id);
    const frame = event.senderFrame;
    if (!entry || !frame || frame.parent !== null) return null;
    try {
      return new URL(frame.url).origin === entry.origin ? entry : null;
    } catch {
      return null;
    }
  }

  private secureSession(session: Session): void {
    if (this.securedSessions.has(session)) return;
    this.securedSessions.add(session);
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    // 호스트는 /shell.apk도 서빙한다 — 이 창에서는 아무것도 내려받지 않는다.
    session.on("will-download", (event) => event.preventDefault());
  }
}
