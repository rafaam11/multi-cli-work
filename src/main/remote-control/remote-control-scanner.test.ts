// @vitest-environment node

import { describe, expect, it } from "vitest";
import { createRemoteControlScanner, plainTerminalText } from "./remote-control-scanner";

const ESC = "\u001b";

describe("plainTerminalText", () => {
  it("turns ConPTY cursor moves into spaces and line breaks and drops colours and titles", () => {
    const raw = `${ESC}]0;claude${ESC}\\${ESC}[1mRemote${ESC}[1CControl${ESC}[0m${ESC}[3;1HSpawn${ESC}[2Cmode:${ESC}[1C${ESC}[32msame-dir${ESC}[0m\r\n`;
    expect(plainTerminalText(raw)).toBe("Remote Control\nSpawn mode: same-dir\n");
  });
});

describe("remote-control scanner", () => {
  it("waits on the trust question, then reads the server as on once it prints its address", () => {
    const scanner = createRemoteControlScanner();
    expect(scanner.current().state).toBe("starting");

    const asking = scanner.scan("Trust C:\\Work Space\\atlas? [y/N] ");
    expect(asking).toMatchObject({ state: "needs-input", url: null });
    expect(asking?.message).toContain("Trust C:\\Work Space\\atlas?");

    scanner.scan("y\r\n");
    expect(scanner.current().state).toBe("needs-input");
    const on = scanner.scan(
      `${ESC}[2J${ESC}[1;1HRemote Control v2.1.346${ESC}[2;1HSpawn mode: same-dir${ESC}[3;1Hhttps://claude.ai/code?environment=env_01abc${ESC}[0m\r\n`,
    );
    expect(on).toEqual({ state: "on", url: "https://claude.ai/code?environment=env_01abc", message: null });
  });

  it("reads the one-time enable question and the spawn-mode question as needing an answer", () => {
    for (const question of ["Enable Remote Control? (y/n) ", "Spawn mode for this project:\r\n  1. same-dir\r\n"]) {
      const scanner = createRemoteControlScanner();
      expect(scanner.scan(question)?.state).toBe("needs-input");
    }
  });

  it("keeps the CLI's own error line when it refuses to start", () => {
    const scanner = createRemoteControlScanner();
    const scan = scanner.scan(
      "Error: You must be logged in to use Remote Control.\r\nRemote Control is only available with claude.ai subscriptions.\r\n",
    );
    expect(scan?.state).toBe("error");
    expect(scan?.message).toContain("You must be logged in");
  });

  it("reports a second server in the same folder as an error", () => {
    const scanner = createRemoteControlScanner();
    expect(scanner.scan("Remote Control is already running in this directory. Use that one, or stop it first.\r\n")?.state).toBe(
      "error",
    );
  });

  it("matches a URL split across chunks and reports nothing when a redraw changes nothing", () => {
    const scanner = createRemoteControlScanner();
    expect(scanner.scan("https://claude.ai/co")).toBeNull();
    expect(scanner.scan("de/session_01xyz \r\n")).toEqual({ state: "on", url: "https://claude.ai/code/session_01xyz", message: null });
    expect(scanner.scan(`${ESC}[1;1H${ESC}[K`)).toBeNull();
  });

  it("goes back to an error when one is printed after the server was up", () => {
    const scanner = createRemoteControlScanner();
    scanner.scan("Remote Control v2.1.346\r\nhttps://claude.ai/code?environment=env_1\r\n");
    const scan = scanner.scan("Remote Control did not start: network unreachable\r\n");
    expect(scan).toMatchObject({ state: "error", url: null });
  });
});
