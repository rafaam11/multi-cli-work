/** 원격 PC 창의 단축키가 뜻하는 것. 키는 호스트 메인 창 키맵과 같다. */
export type DeskCommand =
  | { type: "next" }
  | { type: "previous" }
  | { type: "nth"; index: number }
  | { type: "find" }
  | { type: "font"; step: 1 | -1 | 0 };

type KeyInput = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

/**
 * 키 하나를 원격 PC 명령으로 읽는다. 명령이 아니면 null — 터미널이 받는다. Ctrl+B(readline·Claude Code),
 * Ctrl+C·Ctrl+V(clipboardKeyAction)는 가로채지 않는다. 글자 키는 자리(code)로 읽어 한글 입력 상태에서도
 * 같고, code가 없거나 다른 배열이면 key로도 읽는다. AltGr(Ctrl+Alt)·Meta 조합은 건드리지 않는다.
 */
export function deskShortcut(event: KeyInput): DeskCommand | null {
  if (!event.ctrlKey || event.altKey || event.metaKey) return null;
  const { key, code, shiftKey } = event;
  if (key === "Tab" || code === "Tab") return { type: shiftKey ? "previous" : "next" };
  // Ctrl++는 미국 배열에서 Shift가 붙는다(=와 +가 한 키) — 키우기는 Shift를 보지 않는다.
  if (code === "Equal" || code === "NumpadAdd" || key === "=" || key === "+") return { type: "font", step: 1 };
  // Ctrl+Shift+−는 Ctrl+_(^_)다. readline·bash·zsh·emacs의 되돌리기이고, 다른 표기 Ctrl+7은 nth가 쓴다.
  if (shiftKey) return null;
  if (code === "Minus" || code === "NumpadSubtract" || key === "-") return { type: "font", step: -1 };
  if (code === "Digit0" || code === "Numpad0" || key === "0") return { type: "font", step: 0 };
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(code)?.[1] ?? (/^[1-9]$/.test(key) ? key : null);
  if (digit) return { type: "nth", index: Number(digit) - 1 };
  if (code === "KeyF" || key === "f" || key === "F") return { type: "find" };
  return null;
}
