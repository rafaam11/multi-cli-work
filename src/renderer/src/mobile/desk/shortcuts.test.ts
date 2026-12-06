import { describe, expect, it } from "vitest";
import { deskShortcut } from "./shortcuts";

type Key = Parameters<typeof deskShortcut>[0];
const ctrl = (key: string, code: string, extra: Partial<Key> = {}): Key => ({
  key,
  code,
  ctrlKey: true,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...extra,
});

describe("deskShortcut", () => {
  it("maps Ctrl+Tab, Ctrl+Shift+Tab and Ctrl+1..9", () => {
    expect(deskShortcut(ctrl("Tab", "Tab"))).toEqual({ type: "next" });
    expect(deskShortcut(ctrl("Tab", "Tab", { shiftKey: true }))).toEqual({ type: "previous" });
    for (let digit = 1; digit <= 9; digit += 1) {
      expect(deskShortcut(ctrl(String(digit), `Digit${digit}`))).toEqual({ type: "nth", index: digit - 1 });
    }
    // 숫자 키패드의 숫자도 같은 키다(호스트 키맵은 key로 읽는다).
    expect(deskShortcut(ctrl("3", "Numpad3"))).toEqual({ type: "nth", index: 2 });
    // Shift가 붙으면 다른 글자다 — Ctrl+Shift+1은 단축키가 아니다.
    expect(deskShortcut(ctrl("!", "Digit1", { shiftKey: true }))).toBeNull();
  });

  it("maps Ctrl+F and the font keys", () => {
    expect(deskShortcut(ctrl("f", "KeyF"))).toEqual({ type: "find" });
    // 한글 입력 상태에서도 자리(code)로 읽는다.
    expect(deskShortcut(ctrl("ㄹ", "KeyF"))).toEqual({ type: "find" });
    expect(deskShortcut(ctrl("=", "Equal"))).toEqual({ type: "font", step: 1 });
    expect(deskShortcut(ctrl("+", "Equal", { shiftKey: true }))).toEqual({ type: "font", step: 1 });
    expect(deskShortcut(ctrl("+", "NumpadAdd"))).toEqual({ type: "font", step: 1 });
    expect(deskShortcut(ctrl("-", "Minus"))).toEqual({ type: "font", step: -1 });
    expect(deskShortcut(ctrl("-", "NumpadSubtract"))).toEqual({ type: "font", step: -1 });
    expect(deskShortcut(ctrl("0", "Digit0"))).toEqual({ type: "font", step: 0 });
    expect(deskShortcut(ctrl("0", "Numpad0"))).toEqual({ type: "font", step: 0 });
  });

  it("leaves Ctrl+B, Ctrl+C, Ctrl+V and plain keys to the terminal", () => {
    expect(deskShortcut(ctrl("b", "KeyB"))).toBeNull();
    expect(deskShortcut(ctrl("c", "KeyC"))).toBeNull();
    expect(deskShortcut(ctrl("v", "KeyV"))).toBeNull();
    // Ctrl+_(미국 배열 Ctrl+Shift+−)는 ^_ — readline·bash·zsh·emacs의 되돌리기다. 다른 표기 Ctrl+7은 nth가 쓴다.
    expect(deskShortcut(ctrl("_", "Minus", { shiftKey: true }))).toBeNull();
    expect(deskShortcut(ctrl("-", "NumpadSubtract", { shiftKey: true }))).toBeNull();
    expect(deskShortcut(ctrl("Tab", "Tab", { ctrlKey: false }))).toBeNull();
    expect(deskShortcut(ctrl("1", "Digit1", { ctrlKey: false }))).toBeNull();
    expect(deskShortcut(ctrl("f", "KeyF", { ctrlKey: false }))).toBeNull();
    expect(deskShortcut(ctrl("a", "KeyA", { ctrlKey: false }))).toBeNull();
    // AltGr(Ctrl+Alt)·Meta 조합은 글자 입력이거나 운영체제 몫이다.
    expect(deskShortcut(ctrl("=", "Equal", { altKey: true }))).toBeNull();
    expect(deskShortcut(ctrl("Tab", "Tab", { metaKey: true }))).toBeNull();
  });
});
