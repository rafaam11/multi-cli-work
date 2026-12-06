import { describe, expect, it } from "vitest";
import * as wideLayout from "./wide-layout";
import { sessionHash, sessionIdFromHash } from "./wide-layout";

describe("session hash", () => {
  it("keeps only the hash helpers — the apps choose their layout themselves", () => {
    expect(Object.keys(wideLayout).sort()).toEqual(["sessionHash", "sessionIdFromHash"]);
  });

  it("reads the session a link points at", () => {
    expect(sessionIdFromHash("#session=abc-123")).toBe("abc-123");
    expect(sessionIdFromHash("#session=a%20b")).toBe("a b");
    expect(sessionIdFromHash("#other=1&session=s2")).toBe("s2");
    // 셸은 같은 세션을 다시 가리킬 때 주소가 달라지도록 번호를 덧붙인다.
    expect(sessionIdFromHash("#session=s2&n=7")).toBe("s2");
    expect(sessionIdFromHash("")).toBeNull();
    expect(sessionIdFromHash("#session=")).toBeNull();
    expect(sessionIdFromHash("#terminal")).toBeNull();
  });

  it("writes a hash that reads back as the same session", () => {
    for (const id of ["abc-123", "a b", "s&n=1"]) expect(sessionIdFromHash(sessionHash(id))).toBe(id);
  });
});
