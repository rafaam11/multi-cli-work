import type { StoredPairing } from "./remote-client";

export interface ShellBridge {
  bridgeVersion: number;
  pairing: StoredPairing | null;
  /** 호스트가 이 기기를 거절했다(철회) — 셸이 호스트를 지우고 목록으로 돌아간다. */
  unpaired(): void;
  backToHosts(): void;
  isForeground?(): boolean;
  viewingSession?(sessionId: string, generation: number): void;
  /** 데스크톱 셸이 "desktop"을 알린다. 없는 셸(Android·옛 preload)도 받는다. */
  platform?: string;
  /** 글을 이 PC의 클립보드에 넣는다. 데스크톱 셸에만 있고, 옛 preload에는 없다. */
  copyText?(text: string): void;
  /** 끼워 넣은 터미널을 닫고 네이티브 화면으로 돌아간다(Android 셸 0.4.0, 브리지 3부터). */
  leaveTerminal?(): void;
  /** 끼워 넣은 흐름 보기에서 세션의 네이티브 읽기 화면을 연다(Android 셸 0.5.0, 브리지 4부터). */
  openSession?(sessionId: string): void;
}

interface RawShell {
  bridgeVersion(): number;
  pairingJson(): string;
  unpaired(): void;
  backToHosts(): void;
  isForeground?(): boolean;
  viewingSession?(sessionId: string, generation: number): void;
  platform?(): string;
  copyText?(text: string): void;
  leaveTerminal?(): void;
  openSession?(sessionId: string): void;
}

function isRawShell(value: unknown): value is RawShell {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return ["bridgeVersion", "pairingJson", "unpaired", "backToHosts"].every((key) => typeof candidate[key] === "function");
}

function parsePairing(json: string): StoredPairing | null {
  try {
    const value = JSON.parse(json) as Partial<StoredPairing>;
    return typeof value.token === "string" && typeof value.deviceId === "string" && typeof value.hostName === "string"
      ? { token: value.token, deviceId: value.deviceId, hostName: value.hostName }
      : null;
  } catch {
    return null;
  }
}

/**
 * Android 셸의 WebView 안이면 셸이 `McwShell`을 심어 둔다. 페어링은 셸이 Keystore에 갖고 있으므로
 * 브라우저 localStorage 대신 그것을 쓴다. 평범한 브라우저에서는 null.
 */
export function readShellBridge(target: { McwShell?: unknown }): ShellBridge | null {
  const shell = target.McwShell;
  if (!isRawShell(shell)) return null;
  return {
    bridgeVersion: shell.bridgeVersion(),
    pairing: parsePairing(shell.pairingJson()),
    unpaired: () => shell.unpaired(),
    backToHosts: () => shell.backToHosts(),
    ...(typeof shell.isForeground === "function" ? { isForeground: () => shell.isForeground!() } : {}),
    ...(typeof shell.platform === "function" ? { platform: shell.platform() } : {}),
    ...(typeof shell.viewingSession === "function" ? { viewingSession: (id: string, generation: number) => shell.viewingSession!(id, generation) } : {}),
    ...(typeof shell.copyText === "function" ? { copyText: (text: string) => shell.copyText!(text) } : {}),
    ...(typeof shell.leaveTerminal === "function" ? { leaveTerminal: () => shell.leaveTerminal!() } : {}),
    ...(typeof shell.openSession === "function" ? { openSession: (id: string) => shell.openSession!(id) } : {}),
  };
}
