import type { ShellBridge } from "./shell-bridge";

export type AppKind = "desk" | "phone";

/**
 * 로드할 때 한 번 고른다 — 화면 폭에 따라 바뀌지 않는다.
 * 순서: ?ui= → 셸(desktop 표시, 또는 isForeground가 없는 옛 데스크톱 preload는 데스크, Android 셸은 폰) → 마우스 유무.
 */
export function chooseApp(input: { search: string; shell: ShellBridge | null; pointerFine: boolean }): AppKind {
  const ui = new URLSearchParams(input.search).get("ui");
  if (ui === "desk" || ui === "phone") return ui;
  const { shell } = input;
  if (shell) {
    if (shell.platform === "desktop") return "desk";
    return typeof shell.isForeground === "function" ? "phone" : "desk";
  }
  return input.pointerFine ? "desk" : "phone";
}
