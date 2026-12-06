/**
 * 원격 PC 창의 화면 취향. 호스트와 나누지 않고 이 기기(브라우저 저장소)에만 둔다 — 같은 호스트를 여러 PC에서
 * 볼 때 각자 다를 수 있다.
 */
export const DESK_FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18] as const;
/** 메인 창 터미널과 같은 13px/1.25(renderer-typography). */
export const DESK_DEFAULT_FONT = 13;
export const DESK_LINE_HEIGHT = 1.25;

const KEYS = {
  fontSize: "mcw.remote.desk.fontSize.v1",
  /** 목록을 접어 두었는지. */
  listCollapsed: "mcw.remote.desk.listCollapsed.v1",
  /** 켜면 터미널을 이 창에 맞추지 않고 호스트 크기 그대로 그린다(칸 ⋯의 "호스트 크기 유지"). */
  pinned: "mcw.remote.desk.pinned.v1",
} as const;

export interface DeskPrefs {
  fontSize: number;
  listCollapsed: boolean;
  pinned: boolean;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function read(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** 가장 가까운 단계로 맞춘다. 같은 거리면 작은 쪽. 숫자가 아니면 기본 크기. */
export function clampDeskFont(value: number): number {
  if (!Number.isFinite(value)) return DESK_DEFAULT_FONT;
  let best: number = DESK_FONT_SIZES[0];
  for (const size of DESK_FONT_SIZES) {
    if (Math.abs(size - value) < Math.abs(best - value)) best = size;
  }
  return best;
}

/** Ctrl+=·Ctrl+− 한 단계, Ctrl+0은 기본 크기. 끝에서는 더 가지 않는다. */
export function stepDeskFont(current: number, step: 1 | -1 | 0): number {
  if (step === 0) return DESK_DEFAULT_FONT;
  const index = (DESK_FONT_SIZES as readonly number[]).indexOf(clampDeskFont(current));
  const next = Math.min(DESK_FONT_SIZES.length - 1, Math.max(0, index + step));
  return DESK_FONT_SIZES[next]!;
}

export function loadDeskPrefs(): DeskPrefs {
  const font = Number.parseFloat(read(KEYS.fontSize) ?? "");
  return {
    fontSize: Number.isFinite(font) ? clampDeskFont(font) : DESK_DEFAULT_FONT,
    listCollapsed: read(KEYS.listCollapsed) === "1",
    pinned: read(KEYS.pinned) === "1",
  };
}

export function saveDeskPref<K extends keyof ReturnType<typeof loadDeskPrefs>>(
  key: K,
  value: ReturnType<typeof loadDeskPrefs>[K],
): void {
  try {
    storage()?.setItem(KEYS[key], typeof value === "boolean" ? (value ? "1" : "0") : String(value));
  } catch {
    /* 저장이 막힌 브라우저에서는 이번 방문 동안만 쓴다. */
  }
}
