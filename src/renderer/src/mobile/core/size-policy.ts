import type { SizeOwner } from "@shared/remote-types";

/** own: 이 기기가 크기를 쥠 · yielded: 다른 쪽이 가져가 따라가지 않음 · pinned: 호스트 크기 유지를 골랐다. */
export type SizeMode = "own" | "yielded" | "pinned";

export interface TerminalGrid {
  cols: number;
  rows: number;
}

export interface SizePolicyOptions {
  deviceId: string;
  /** 처음부터 호스트 크기를 유지할지. */
  pinned: boolean;
  /** 지금 터미널 영역에 들어가는 크기. 아직 잴 수 없으면 null. */
  measure(): TerminalGrid | null;
  /** 다른 쪽이 세션을 제어 중이다. 그동안은 claim()으로만 크기를 가져온다. */
  blocked?(): boolean;
  resize(size: TerminalGrid): void;
  release(): void;
  onChange(mode: SizeMode): void;
}

export interface SizePolicy {
  mode(): SizeMode;
  attached(owner: SizeOwner): void;
  owner(owner: SizeOwner): void;
  claim(): void;
  areaChanged(): void;
  pin(on: boolean): void;
  setFrozen(frozen: boolean): void;
}

/**
 * 원격 터미널 크기 정책. 마지막에 만진 쪽이 크기를 가진다. 세션을 열면 내가 갖고, 다른 쪽이 가져가면
 * 양보(yielded)하며, 양보한 동안에는 영역이 바뀌어도 따라가지 않는다(서로 번갈아 크기를 바꾸지 않으려고).
 * DOM을 모르는 순수 상태기계다.
 */
export function createSizePolicy(options: SizePolicyOptions): SizePolicy {
  let mode: SizeMode = options.pinned ? "pinned" : "own";
  let attachedOnce = false;
  let frozen = false;
  /** own에서 보낸 크기. 같은 크기를 되풀이해 보내지 않으려고 둔다. */
  let lastSent: TerminalGrid | null = null;
  /** 얼리기 전까지 마지막으로 잰 유효한 크기. */
  let lastMeasured: TerminalGrid | null = null;

  const blocked = () => options.blocked?.() ?? false;

  const set = (next: SizeMode) => {
    if (mode === next) return;
    mode = next;
    options.onChange(next);
  };

  const measureNow = (): TerminalGrid | null => {
    const size = options.measure();
    return size && size.cols >= 2 && size.rows >= 1 ? size : null;
  };

  /** 얼린 동안(작성창·키보드)에는 PTY가 줄지 않도록 얼리기 전에 잰 크기를 쓴다. */
  const measure = (): TerminalGrid | null => {
    if (frozen) return lastMeasured ?? measureNow();
    const size = measureNow();
    if (size) lastMeasured = size;
    return size;
  };

  const send = (size: TerminalGrid) => {
    lastSent = size;
    options.resize(size);
  };

  const sendMeasured = () => {
    const size = measure();
    if (size) send(size);
  };

  const follow = () => {
    if (frozen) return;
    // 양보·유지 중에도 재어 둔다 — 얼린 채(입력 패널·키보드) 가져올 때 이 값을 보낸다. 보내는 것은 own일 때뿐이다.
    const size = measure();
    if (!attachedOnce || mode !== "own" || !size || blocked()) return;
    if (lastSent && lastSent.cols === size.cols && lastSent.rows === size.rows) return;
    send(size);
  };

  return {
    mode: () => mode,

    attached(owner) {
      const first = !attachedOnce;
      attachedOnce = true;
      if (mode === "pinned") {
        if (owner === options.deviceId) options.release();
        return;
      }
      if (owner === options.deviceId || (first && !blocked())) set("own");
      else if (first || blocked()) set("yielded");
      if (mode === "own" && !blocked()) sendMeasured();
    },

    owner(owner) {
      if (mode === "pinned") return;
      set(owner === options.deviceId ? "own" : "yielded");
    },

    claim() {
      if (mode === "pinned") return;
      set("own");
      if (attachedOnce) sendMeasured();
    },

    areaChanged: follow,

    pin(on) {
      if (on) {
        set("pinned");
        lastSent = null;
        if (attachedOnce) options.release();
        return;
      }
      if (blocked()) {
        set("yielded");
        return;
      }
      set("own");
      if (attachedOnce) sendMeasured();
    },

    setFrozen(next) {
      if (frozen === next) return;
      frozen = next;
      if (!next) follow();
    },
  };
}
