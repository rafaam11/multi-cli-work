import { useSyncExternalStore } from "react";
import type { NEW_ROOM } from "./compose-store";

/**
 * 단톡방 보기에서 열어 둔 방. 다른 보기로 갔다 와도 남고, 앱을 끄면 사라진다.
 * null이면 아직 고른 적이 없다.
 */
let current: string | null = null;
/** 이번에 앱을 켠 뒤 화면에 보인 방. 우편이 사라진 방과 아직 안 읽힌 방을 가른다. */
const shown = new Set<string>();
const listeners = new Set<() => void>();

function set(next: string | null): void {
  if (current === next) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openRoom(id: string | typeof NEW_ROOM): void {
  set(id);
}

/** 아직 `from`을 열어 두고 있을 때만 `to`를 연다. 그 사이 다른 방으로 갔으면 그대로 둔다. */
export function replaceRoom(from: string, to: string): void {
  if (current === from) set(to);
}

export function useOpenRoom(): string | null {
  return useSyncExternalStore(subscribe, () => current);
}

export function noteShown(id: string): void {
  shown.add(id);
}

export function wasShown(id: string): boolean {
  return shown.has(id);
}

/** 테스트용. */
export function resetOpenRoom(): void {
  current = null;
  shown.clear();
}
