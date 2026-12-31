// @vitest-environment node

import { describe, expect, it } from "vitest";
import { keyEvents } from "./key-input";

describe("keyEvents", () => {
  it("types a character with a key-down that carries its text", () => {
    expect(keyEvents("a")).toEqual([
      { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 0, text: "a" },
      { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 0 },
    ]);
    expect(keyEvents("Shift+a")[0]).toMatchObject({ type: "keyDown", key: "A", text: "A", modifiers: 8 });
    expect(keyEvents("7")[0]).toMatchObject({ key: "7", code: "Digit7", windowsVirtualKeyCode: 55, text: "7" });
  });

  it("sends Enter with a carriage return so forms submit", () => {
    expect(keyEvents("Enter")[0]).toEqual({ type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 0, text: "\r" });
  });

  it("sends named keys and shortcuts as raw key-downs with no text", () => {
    expect(keyEvents("Escape")[0]).toEqual({ type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, modifiers: 0 });
    expect(keyEvents("esc")[0]).toMatchObject({ key: "Escape" });
    expect(keyEvents("Tab")[0]).toMatchObject({ key: "Tab", windowsVirtualKeyCode: 9 });
    expect(keyEvents("Down")[0]).toMatchObject({ key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
    expect(keyEvents("ArrowLeft")[0]).toMatchObject({ key: "ArrowLeft", windowsVirtualKeyCode: 37 });
    expect(keyEvents("F5")[0]).toMatchObject({ key: "F5", code: "F5", windowsVirtualKeyCode: 116 });
    expect(keyEvents("Ctrl+A")[0]).toEqual({ type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    expect(keyEvents("Cmd+Shift+z")[0]).toMatchObject({ type: "rawKeyDown", modifiers: 12 });
    expect(keyEvents("Alt+Left")[0]).toMatchObject({ key: "ArrowLeft", modifiers: 1 });
  });

  it("refuses what it does not know, in words the agent can act on", () => {
    expect(() => keyEvents("")).toThrow("누를 키가 비어 있습니다.");
    expect(() => keyEvents("Hyper+a")).toThrow("알 수 없는 조합 키: hyper");
    expect(() => keyEvents("Banana")).toThrow("키를 누를 수 없습니다: Banana");
  });
});
