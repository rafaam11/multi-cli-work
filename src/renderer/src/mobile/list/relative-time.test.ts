import { describe, expect, it } from "vitest";
import { relativeTime } from "./relative-time";
import { SHORT_STATUS } from "./short-status";

const now = Date.parse("2026-12-06T12:00:00Z");
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

describe("relativeTime", () => {
  it("says 방금 under a minute, then minutes, hours and days", () => {
    expect(relativeTime(ago(30), now)).toBe("방금");
    expect(relativeTime(ago(5 * 60), now)).toBe("5분");
    expect(relativeTime(ago(3 * 3600), now)).toBe("3시간");
    expect(relativeTime(ago(2 * 86400), now)).toBe("2일");
  });
  it("is empty for an unreadable time", () => {
    expect(relativeTime("", now)).toBe("");
    expect(relativeTime("nope", now)).toBe("");
  });
});

describe("SHORT_STATUS", () => {
  it("names every status in two syllables", () => {
    expect(SHORT_STATUS).toEqual({
      starting: "시작",
      working: "작업",
      "awaiting-input": "입력",
      "awaiting-approval": "승인",
      idle: "쉼",
      exited: "끝남",
      error: "오류",
    });
  });
});
