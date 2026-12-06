import { describe, expect, it } from "vitest";
import { chooseApp } from "./choose-app";
import type { ShellBridge } from "./shell-bridge";

function shell(overrides: Partial<ShellBridge> = {}): ShellBridge {
  return { bridgeVersion: 1, pairing: null, unpaired: () => {}, backToHosts: () => {}, ...overrides };
}

describe("chooseApp", () => {
  it("follows ?ui= first", () => {
    expect(chooseApp({ search: "?ui=phone", shell: shell({ platform: "desktop" }), pointerFine: true })).toBe("phone");
    expect(chooseApp({ search: "?ui=desk", shell: shell({ isForeground: () => true }), pointerFine: false })).toBe("desk");
  });

  it("puts the desktop shell on the desk app", () => {
    expect(chooseApp({ search: "", shell: shell({ platform: "desktop" }), pointerFine: false })).toBe("desk");
  });

  it("puts an old desktop preload on the desk app", () => {
    expect(chooseApp({ search: "", shell: shell(), pointerFine: false })).toBe("desk");
  });

  it("keeps the Android shell on the phone even with a mouse", () => {
    expect(chooseApp({ search: "", shell: shell({ isForeground: () => true }), pointerFine: true })).toBe("phone");
  });

  it("uses the pointer in a plain browser", () => {
    expect(chooseApp({ search: "", shell: null, pointerFine: true })).toBe("desk");
    expect(chooseApp({ search: "", shell: null, pointerFine: false })).toBe("phone");
  });
});
