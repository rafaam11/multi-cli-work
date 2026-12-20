import type { ShellBridge } from "./shell-bridge";

/** embed: 네이티브 폰 앱이 끼워 넣는 터미널 하나(셸 0.4.0부터). flow: 흐름 탭(셸 0.5.0부터). */
export type AppKind = "desk" | "phone" | "embed" | "flow";

/**
 * 로드할 때 한 번 고른다 — 화면 폭에 따라 바뀌지 않는다.
 * 순서: ?ui= → 셸(desktop 표시면 데스크, isForeground가 있으면 Android 셸이라 폰) → 마우스 유무.
 * platform도 isForeground도 없는 셸은 옛 데스크톱 preload이거나 0.3.0 전의 Android 셸이다 — 마우스로 가른다.
 */
export function chooseApp(input: { search: string; shell: ShellBridge | null; pointerFine: boolean }): AppKind {
  const ui = new URLSearchParams(input.search).get("ui");
  if (ui === "desk" || ui === "phone" || ui === "embed" || ui === "flow") return ui;
  const { shell } = input;
  if (shell) {
    if (shell.platform === "desktop") return "desk";
    if (typeof shell.isForeground === "function") return "phone";
  }
  return input.pointerFine ? "desk" : "phone";
}
