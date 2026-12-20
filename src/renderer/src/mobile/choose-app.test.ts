import { describe, expect, it } from "vitest";
import { chooseApp } from "./choose-app";
import type { ShellBridge } from "./shell-bridge";

function shell(overrides: Partial<ShellBridge> = {}): ShellBridge {
  return { bridgeVersion: 1, pairing: null, unpaired: () => {}, backToHosts: () => {}, ...overrides };
}

describe("chooseApp", () => {
  it("picks the embed and flow apps the native shell asks for", () => {
    expect(chooseApp({ search: "?ui=embed", shell: shell({ isForeground: () => true }), pointerFine: false })).toBe("embed");
    expect(chooseApp({ search: "?ui=flow", shell: shell({ isForeground: () => true }), pointerFine: false })).toBe("flow");
  });

  it("follows ?ui= first", () => {
    expect(chooseApp({ search: "?ui=phone", shell: shell({ platform: "desktop" }), pointerFine: true })).toBe("phone");
    expect(chooseApp({ search: "?ui=desk", shell: shell({ isForeground: () => true }), pointerFine: false })).toBe("desk");
  });

  it("puts the desktop shell on the desk app", () => {
    expect(chooseApp({ search: "", shell: shell({ platform: "desktop" }), pointerFine: false })).toBe("desk");
  });

  it("tells an old desktop preload from an old Android shell by the pointer", () => {
    // platform도 isForeground도 없는 셸: 옛 데스크톱 preload(마우스) 또는 0.3.0 전의 Android 셸(손가락).
    expect(chooseApp({ search: "", shell: shell(), pointerFine: true })).toBe("desk");
    expect(chooseApp({ search: "", shell: shell(), pointerFine: false })).toBe("phone");
  });

  it("keeps the Android shell on the phone even with a mouse", () => {
    expect(chooseApp({ search: "", shell: shell({ isForeground: () => true }), pointerFine: true })).toBe("phone");
  });

  it("uses the pointer in a plain browser", () => {
    expect(chooseApp({ search: "", shell: null, pointerFine: true })).toBe("desk");
    expect(chooseApp({ search: "", shell: null, pointerFine: false })).toBe("phone");
  });
});
