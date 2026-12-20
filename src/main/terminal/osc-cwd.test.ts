// @vitest-environment node

import { describe, expect, it } from "vitest";
import { createOscCwdScanner } from "./osc-cwd";

describe("createOscCwdScanner", () => {
  it("parses ConEmu OSC 9;9 with BEL and ST terminators, including chunked output", () => {
    const scanner = createOscCwdScanner();
    expect(scanner.scan("prompt \u001b]9;9;C:\\dev\\repo\\sub\u0007PS> ")).toEqual(["C:\\dev\\repo\\sub"]);
    expect(scanner.scan("\u001b]9;9;C:\\dev\\repo\\docs\u001b\\")).toEqual(["C:\\dev\\repo\\docs"]);

    // Split across two chunks mid-prefix and mid-payload.
    expect(scanner.scan("hello \u001b]9;")).toEqual([]);
    expect(scanner.scan("9;C:\\dev\\split")).toEqual([]);
    expect(scanner.scan("\\dir\u0007rest")).toEqual(["C:\\dev\\split\\dir"]);
  });

  it("parses OSC 7 file URIs for both Windows and POSIX paths and ignores invalid URIs", () => {
    const scanner = createOscCwdScanner();
    expect(scanner.scan("\u001b]7;file:///C:/dev/my%20repo/src\u0007")).toEqual(["C:\\dev\\my repo\\src"]);
    expect(scanner.scan("\u001b]7;file://myhost/home/user/project\u001b\\")).toEqual(["/home/user/project"]);
    expect(scanner.scan("\u001b]7;https://example.com/not-file\u0007")).toEqual([]);
    expect(scanner.scan("\u001b]7;not a url\u0007")).toEqual([]);
  });
});
