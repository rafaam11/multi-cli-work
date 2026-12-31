/** Turns what `browser_key` takes ("Enter", "Control+A", "ArrowDown") into CDP `Input.dispatchKeyEvent` calls. */

export interface KeyEventParams {
  type: "keyDown" | "rawKeyDown" | "keyUp";
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: number;
  text?: string;
}

const MODIFIER_BITS: Record<string, number> = { alt: 1, control: 2, meta: 4, shift: 8 };
const MODIFIER_ALIASES: Record<string, string> = { ctrl: "control", cmd: "meta", command: "meta", super: "meta", win: "meta", option: "alt" };

const NAMED: Record<string, [key: string, vk: number, text?: string]> = {
  enter: ["Enter", 13, "\r"],
  return: ["Enter", 13, "\r"],
  tab: ["Tab", 9],
  escape: ["Escape", 27],
  esc: ["Escape", 27],
  backspace: ["Backspace", 8],
  delete: ["Delete", 46],
  insert: ["Insert", 45],
  space: [" ", 32, " "],
  home: ["Home", 36],
  end: ["End", 35],
  pageup: ["PageUp", 33],
  pagedown: ["PageDown", 34],
  arrowleft: ["ArrowLeft", 37],
  left: ["ArrowLeft", 37],
  arrowup: ["ArrowUp", 38],
  up: ["ArrowUp", 38],
  arrowright: ["ArrowRight", 39],
  right: ["ArrowRight", 39],
  arrowdown: ["ArrowDown", 40],
  down: ["ArrowDown", 40],
};

function describeKey(name: string, shift: boolean): { key: string; code: string; vk: number; text?: string } | null {
  const lower = name.toLowerCase();
  const named = NAMED[lower];
  if (named) return { key: named[0], code: named[0] === " " ? "Space" : named[0], vk: named[1], text: named[2] };
  const fn = /^f([1-9]|1\d|2[0-4])$/.exec(lower);
  if (fn) return { key: `F${fn[1]}`, code: `F${fn[1]}`, vk: 111 + Number(fn[1]) };
  if ([...name].length !== 1) return null;
  if (/[a-z]/i.test(name)) {
    const key = shift ? name.toUpperCase() : name.toLowerCase();
    return { key, code: `Key${name.toUpperCase()}`, vk: name.toUpperCase().charCodeAt(0), text: key };
  }
  if (/\d/.test(name)) return { key: name, code: `Digit${name}`, vk: name.charCodeAt(0), text: name };
  // Punctuation and other scripts: the character itself is what the page needs.
  return { key: name, code: "", vk: 0, text: name };
}

export function keyEvents(combo: string): KeyEventParams[] {
  const parts = combo.split("+").map((part) => part.trim()).filter(Boolean);
  const name = parts.pop();
  if (!name) throw new Error("누를 키가 비어 있습니다.");
  let modifiers = 0;
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()] ?? part.toLowerCase();
    if (!(modifier in MODIFIER_BITS)) throw new Error(`알 수 없는 조합 키: ${modifier}`);
    modifiers |= MODIFIER_BITS[modifier];
  }
  const described = describeKey(name, (modifiers & MODIFIER_BITS.shift) !== 0);
  if (!described) throw new Error(`키를 누를 수 없습니다: ${combo}`);
  const base = { key: described.key, code: described.code, windowsVirtualKeyCode: described.vk, modifiers };
  // Text goes with the key-down only when nothing but Shift is held: Control+A is a shortcut, not an "a".
  const typed = described.text !== undefined && (modifiers & ~MODIFIER_BITS.shift) === 0;
  return [typed ? { type: "keyDown", ...base, text: described.text } : { type: "rawKeyDown", ...base }, { type: "keyUp", ...base }];
}
