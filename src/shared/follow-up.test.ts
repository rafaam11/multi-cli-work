import { describe, expect, it } from "vitest";
import { followUpFirst, isSessionFollowUp, type SessionFollowUp } from "./follow-up";

describe("follow-up", () => {
  it("puts 🔒 items first and keeps every other item in its order", () => {
    const items: { id: string; followUp?: SessionFollowUp }[] = [
      { id: "a" }, { id: "b", followUp: "done" }, { id: "c", followUp: "continue" }, { id: "d", followUp: "continue" },
    ];
    expect(followUpFirst(items).map(item => item.id)).toEqual(["c", "d", "a", "b"]);
    expect(items.map(item => item.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("recognizes only continue and done", () => {
    expect(isSessionFollowUp("continue")).toBe(true);
    expect(isSessionFollowUp("done")).toBe(true);
    for (const value of [null, undefined, "Done", "later"]) expect(isSessionFollowUp(value)).toBe(false);
  });
});
