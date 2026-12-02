import { describe, expect, it } from "vitest";
import { cutUtf16 } from "./text-cut";

describe("cutUtf16", () => {
  it("never splits a surrogate pair", () =>
    expect(cutUtf16("a".repeat(299) + "😀", 300)).toEqual({ text: "a".repeat(299), truncated: true }));
  it("keeps short text", () => expect(cutUtf16("a  b", 300)).toEqual({ text: "a  b", truncated: false }));
  it("cuts plain text at the limit", () =>
    expect(cutUtf16("abcdef", 3)).toEqual({ text: "abc", truncated: true }));
});
