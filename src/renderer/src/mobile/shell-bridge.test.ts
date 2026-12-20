import { describe, expect, it, vi } from "vitest";
import { readShellBridge } from "./shell-bridge";

function raw(overrides: Record<string, unknown> = {}) {
  return {
    bridgeVersion: () => 1,
    pairingJson: () => JSON.stringify({ token: "t", deviceId: "d", hostName: "PC" }),
    unpaired: vi.fn(),
    backToHosts: vi.fn(),
    ...overrides,
  };
}

describe("readShellBridge", () => {
  it("is null in a plain browser", () => {
    expect(readShellBridge({})).toBeNull();
  });

  it("reads the pairing the shell hands over and forwards the calls", () => {
    const shell = raw();
    const bridge = readShellBridge({ McwShell: shell })!;
    expect(bridge.bridgeVersion).toBe(1);
    expect(bridge.pairing).toEqual({ token: "t", deviceId: "d", hostName: "PC" });
    bridge.unpaired();
    bridge.backToHosts();
    expect(shell.unpaired).toHaveBeenCalled();
    expect(shell.backToHosts).toHaveBeenCalled();
  });

  it("forwards leaveTerminal only when the shell has it", () => {
    const leaveTerminal = vi.fn();
    readShellBridge({ McwShell: raw({ leaveTerminal }) })!.leaveTerminal!();
    expect(leaveTerminal).toHaveBeenCalled();
    expect(readShellBridge({ McwShell: raw() })!.leaveTerminal).toBeUndefined();
  });

  it("forwards openSession only when the shell has it", () => {
    const openSession = vi.fn();
    readShellBridge({ McwShell: raw({ openSession }) })!.openSession!("s42");
    expect(openSession).toHaveBeenCalledExactlyOnceWith("s42");
    expect(readShellBridge({ McwShell: raw() })!.openSession).toBeUndefined();
  });

  it("treats a broken pairing payload as no pairing, not a crash", () => {
    expect(readShellBridge({ McwShell: raw({ pairingJson: () => "{bad" }) })!.pairing).toBeNull();
    expect(readShellBridge({ McwShell: raw({ pairingJson: () => '{"token":1}' }) })!.pairing).toBeNull();
  });

  it("ignores an object that is not the shell", () => {
    expect(readShellBridge({ McwShell: { hello: 1 } })).toBeNull();
  });

  it("reads platform when the shell has it", () => {
    expect(readShellBridge({ McwShell: raw({ platform: () => "desktop" }) })!.platform).toBe("desktop");
    expect(readShellBridge({ McwShell: raw() })!.platform).toBeUndefined();
  });

  it("offers copyText only when the shell has it", () => {
    const copyText = vi.fn();
    readShellBridge({ McwShell: raw({ copyText }) })!.copyText!("한글");
    expect(copyText).toHaveBeenCalledExactlyOnceWith("한글");
    expect(readShellBridge({ McwShell: raw() })!.copyText).toBeUndefined();
  });
});
