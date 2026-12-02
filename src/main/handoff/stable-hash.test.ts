import { describe, expect, it } from "vitest";
import { stableHash, stableStringify } from "./stable-hash";

describe("stableHash", () => {
  it("ignores key order", () =>
    expect(stableHash({ a: 1, b: { c: 2, d: 3 } })).toBe(stableHash({ b: { d: 3, c: 2 }, a: 1 })));
  it("keeps array order significant", () =>
    expect(stableHash([1, 2])).not.toBe(stableHash([2, 1])));
  it("sorts keys inside arrays", () =>
    expect(stableStringify([{ b: 1, a: 2 }])).toBe('[{"a":2,"b":1}]'));
});
