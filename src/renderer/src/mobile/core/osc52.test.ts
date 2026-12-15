import { describe, expect, it } from "vitest";
import { parseOsc52 } from "./osc52";

describe("parseOsc52", () => {
  it("decodes the UTF-8 text a program asks to put on the clipboard", () => {
    // "한글\nabc"
    expect(parseOsc52("c;7ZWc6riACmFiYw==")).toBe("한글\nabc");
  });

  it.each([
    ["a request to read the clipboard", "c;?"],
    ["an empty payload", "c;"],
    ["a payload without a target", "aGk="],
    ["a target other than the clipboard", "p;aGk="],
    ["broken base64", "c;!!!!"],
    // 0xff 0xfe
    ["bytes that are not UTF-8", "c;//4="],
  ])("ignores %s", (_name, data) => {
    expect(parseOsc52(data)).toBeNull();
  });

  it("accepts 1 MiB and ignores anything larger", () => {
    const mebibyte = 1024 * 1024;
    expect(parseOsc52(`c;${btoa("a".repeat(mebibyte))}`)).toHaveLength(mebibyte);
    expect(parseOsc52(`c;${btoa("a".repeat(mebibyte + 1))}`)).toBeNull();
  });
});
