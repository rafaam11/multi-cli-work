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

  // CLI 2.1.346 on Windows, starting a second server in a folder that already has one: the saved
  // spawn-mode line comes before the duplicate check, so it must not read as on.
  it("stays starting on the saved spawn-mode line and then reads the duplicate-server refusal as an error", () => {
    const scanner = createRemoteControlScanner();
    expect(scanner.scan(`Spawn${ESC}[1Cmode:${ESC}[1Csame-dir (saved for this folder) · w to change\r\n`)).toBeNull();
    expect(scanner.current().state).toBe("starting");
    const refused = scanner.scan(
      `${ESC}[31mError: This folder is already served by a terminal \`claude remote-control\` on this device. Stop it first.${ESC}[0m\r\n`,
    );
    expect(refused).toMatchObject({ state: "error", url: null });
    expect(refused?.message).toContain("already served by a terminal");
  });

  it("reads the connected screen of CLI 2.1.346 as on, even before its address line arrives", () => {
    const scanner = createRemoteControlScanner();
    scanner.scan("Spawn mode: same-dir (saved for this folder) · w to change\r\n\r\n");
    expect(scanner.scan(`${ESC}[32m·✔︎·${ESC}[0m Connected · sample-project · main\r\n`)).toEqual({ state: "on", url: null, message: null });
    expect(scanner.scan("    Capacity: 1/32 · New sessions will be created in the current directory\r\n")).toBeNull();
    expect(scanner.scan("Continue coding in the Claude mobile app or https://claude.ai/code?environment=env_01abc\r\n")).toEqual({
      state: "on",
      url: "https://claude.ai/code?environment=env_01abc",
      message: null,
    });
  });

  it("does not fall back to needing input when a redraw repeats questions already answered", () => {
    const scanner = createRemoteControlScanner();
    scanner.scan("Trust C:\\work\\atlas? [y/N] y\r\nSpawn mode for this project:\r\nChoose [1/2] (default: 1): 1\r\n");
    expect(scanner.current().state).toBe("needs-input");
    scanner.scan("·✔︎· Connected · atlas · main\r\nhttps://claude.ai/code?environment=env_1\r\n");
    expect(scanner.current().state).toBe("on");
    // A resize makes ConPTY repaint the whole screen; this chunk ends before the connected lines.
    expect(scanner.scan(`${ESC}[2J${ESC}[1;1HTrust C:\\work\\atlas? [y/N] y${ESC}[2;1HSpawn mode for this project:`)).toBeNull();
    expect(scanner.current().state).toBe("on");
    expect(scanner.scan("\r\nError: connection to claude.ai lost\r\n")).toMatchObject({ state: "error" });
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
