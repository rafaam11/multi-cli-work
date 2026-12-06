import { DESKTOP_SIZE_OWNER, type SizeOwner } from "../../shared/remote-types";

export interface SizeState {
  cols: number | null;
  rows: number | null;
  owner: SizeOwner;
}

interface Size {
  cols: number;
  rows: number;
}

/**
 * PTY는 크기가 하나뿐이라, 데스크톱 패인과 폰이 같은 세션을 볼 때 누가 크기를 정할지 여기서만
 * 정한다. 기본은 데스크톱이다. 폰은 "폰 크기로"를 켤 때만 가져가고, 데스크톱이 그 세션에 입력하거나
 * 패인 크기를 바꾸면 곧바로 데스크톱의 마지막 크기로 되돌아온다.
 */
export class TerminalSizeArbiter {
  private readonly desktop = new Map<string, Size>();
  private readonly applied = new Map<string, Size>();
  /** 세션 → 크기를 가진 deviceId. 없으면 데스크톱이다. */
  private readonly owners = new Map<string, string>();
  private readonly listeners = new Set<(sessionId: string, state: SizeState) => void>();

  constructor(private readonly apply: (sessionId: string, cols: number, rows: number) => Promise<void>) {}

  current(sessionId: string): SizeState {
    const size = this.applied.get(sessionId);
    return { cols: size?.cols ?? null, rows: size?.rows ?? null, owner: this.owners.get(sessionId) ?? DESKTOP_SIZE_OWNER };
  }

  /** 기기가 크기를 가진 세션들. 호스트 화면이 처음 그릴 때 "원격에서 크기 사용 중"을 맞춘다. */
  deviceOwned(): Array<{ sessionId: string; deviceId: string }> {
    return [...this.owners].map(([sessionId, deviceId]) => ({ sessionId, deviceId }));
  }

  onChange(listener: (sessionId: string, state: SizeState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async desktopResize(sessionId: string, cols: number, rows: number): Promise<void> {
    const previous = this.desktop.get(sessionId);
    const changed = previous !== undefined && (previous.cols !== cols || previous.rows !== rows);
    if (this.owners.has(sessionId) && !changed) {
      // An attach/refit only reports the desktop's size. Only a change to that size reclaims it.
      this.desktop.set(sessionId, { cols, rows });
      return;
    }
    await this.resize(sessionId, cols, rows);
    this.desktop.set(sessionId, { cols, rows });
    this.owners.delete(sessionId);
    this.emit(sessionId);
  }

  /** Redraw at the recorded desktop size without changing ownership or broadcasting a size change. */
  async desktopRepaint(sessionId: string): Promise<void> {
    if (this.owners.has(sessionId)) return;
    const size = this.desktop.get(sessionId);
    if (size) await this.apply(sessionId, size.cols, size.rows);
  }

  /**
   * 호스트가 정한 크기로 막 시작한 세션(원격에서 만들었거나 재시작한 것). PTY는 이미 그 크기라서
   * 다시 적용하지 않고 적어만 둔다. 크기는 호스트 것이다 — 만든 기기가 소유자가 되지 않으며, 기기가
   * 가져갔다 돌려주면 이 크기로 돌아온다.
   */
  hostStarted(sessionId: string, cols: number, rows: number): void {
    this.applied.set(sessionId, { cols, rows });
    this.desktop.set(sessionId, { cols, rows });
    this.owners.delete(sessionId);
    this.emit(sessionId);
  }

  /**
   * 세션이 지워졌다. 그 세션을 보던 화면은 닫히면서 크기를 돌려주려 하는데, 되돌릴 PTY가 없으니
   * 그 요청이 실패로 돌아가지 않게 여기서 흔적을 지운다.
   */
  forget(sessionId: string): void {
    this.applied.delete(sessionId);
    this.desktop.delete(sessionId);
    this.owners.delete(sessionId);
  }

  async desktopInput(sessionId: string): Promise<void> {
    if (!this.owners.has(sessionId)) return;
    await this.reclaim(sessionId);
  }

  /** 호스트 창이 포커스를 되찾았다. 목록 중 기기가 크기를 가진 세션만 데스크톱 크기로 돌려받는다. */
  async reclaimDevices(sessionIds: Iterable<string>): Promise<void> {
    for (const sessionId of [...sessionIds]) {
      if (this.owners.has(sessionId)) await this.reclaim(sessionId);
    }
  }

  /**
   * 호스트 사용자가 메인 창에서 그 세션을 골랐다. 여는 것도 손대는 것이라 기기가 쥔 크기를 되찾는다 —
   * 원격 창은 세션을 바꿔도 크기를 쥔 채 두므로(keepSize) 고른 패인이 원격 크기로 감겨 보이지 않게.
   * 창에 포커스가 없으면(사람이 앞에 없다) 그대로 둔다. 보이는 패인이 바뀐 것만으로는 부르지 않는다.
   */
  async desktopOpened(sessionId: string, focused: boolean): Promise<void> {
    if (!focused || !this.owners.has(sessionId)) return;
    await this.reclaim(sessionId);
  }

  async deviceResize(deviceId: string, sessionId: string, cols: number, rows: number): Promise<void> {
    await this.resize(sessionId, cols, rows);
    this.owners.set(sessionId, deviceId);
    this.emit(sessionId);
  }

  async deviceRelease(deviceId: string, sessionId: string): Promise<void> {
    if (this.owners.get(sessionId) !== deviceId) return;
    await this.reclaim(sessionId);
  }

  private async reclaim(sessionId: string): Promise<void> {
    const size = this.desktop.get(sessionId);
    if (size) await this.resize(sessionId, size.cols, size.rows);
    this.owners.delete(sessionId);
    this.emit(sessionId);
  }

  private async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.apply(sessionId, cols, rows);
    this.applied.set(sessionId, { cols, rows });
  }

  private emit(sessionId: string): void {
    const state = this.current(sessionId);
    for (const listener of this.listeners) listener(sessionId, state);
  }
}
