import { describe, expect, it } from "vitest";
import type { RemoteQuestion } from "../../shared/remote-types";
import { planKeys, questionKeys } from "./dialog-keys";

const question = (count: number, multiSelect = false): RemoteQuestion => ({
  question: "Q",
  header: "H",
  multiSelect,
  options: Array.from({ length: count }, (_, index) => ({ label: `o${index + 1}`, description: "" })),
});
const DOWN = "\x1b[B";

describe("questionKeys", () => {
  it("picks one option of a single question with its number alone", () => {
    expect(questionKeys([question(3)], [{ picks: [2] }])).toEqual(["2"]);
  });

  it("types a free answer after the number past the last option", () => {
    expect(questionKeys([question(3)], [{ text: "purple" }])).toEqual(["4", "purple", "\r"]);
  });

  it("ticks several options, walks down to Submit and confirms", () => {
    expect(questionKeys([question(3, true)], [{ picks: [1, 3] }])).toEqual(["1", "3", DOWN, DOWN, DOWN, DOWN, "\r"]);
  });

  it("answers each question in turn and confirms the review at the end", () => {
    expect(questionKeys([question(2, true), question(2)], [{ picks: [2] }, { picks: [1] }])).toEqual(["2", DOWN, DOWN, DOWN, "\r", "1", "\r"]);
    expect(questionKeys([question(2), question(2)], [{ text: "teal" }, { picks: [2] }])).toEqual(["3", "teal", "\r", "2", "\r"]);
  });

  it("refuses answers that do not fit the questions", () => {
    expect(questionKeys([question(2)], [{ picks: [1] }, { picks: [1] }])).toBeNull();
    expect(questionKeys([question(3)], [{ picks: [1, 2] }])).toBeNull();
    expect(questionKeys([question(3)], [{ picks: [4] }])).toBeNull();
    expect(questionKeys([question(3, true)], [{ text: "x" }])).toBeNull();
  });
});

describe("planKeys", () => {
  it("answers a plan with its choice, and types the change for choice 3", () => {
    expect(planKeys(1, undefined)).toEqual(["1"]);
    expect(planKeys(2, undefined)).toEqual(["2"]);
    expect(planKeys(3, "짧게")).toEqual(["3", "짧게", "\r"]);
  });

  it("refuses a change without text and text without choice 3", () => {
    expect(planKeys(3, undefined)).toBeNull();
    expect(planKeys(2, "x")).toBeNull();
  });
});
