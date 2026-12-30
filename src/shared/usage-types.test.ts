import { describe, expect, it } from "vitest";
import { barWindows, type UsageWindow } from "./usage-types";

const window = (kind: UsageWindow["kind"], usedPercent: number, group?: string): UsageWindow => ({
  kind,
  usedPercent,
  resetsAt: null,
  ...(group ? { group } : {}),
});

describe("barWindows", () => {
  it("keeps only the five-hour window while the week is calm", () => {
    expect(barWindows([window("weekly", 59.9), window("5h", 10)])).toEqual([window("5h", 10)]);
  });

  it("brings the week back once it reaches the warning level", () => {
    expect(barWindows([window("5h", 10), window("weekly", 60)])).toEqual([window("5h", 10), window("weekly", 60)]);
  });

  it("shows the tightest window of a provider that has no five-hour window", () => {
    expect(barWindows([window("weekly", 20), window("other", 35)])).toEqual([window("other", 35)]);
    expect(barWindows([])).toEqual([]);
  });

  it("picks the tightest quota group per window before deciding", () => {
    expect(
      barWindows([window("weekly", 70, "Gemini"), window("5h", 5, "Gemini"), window("5h", 40, "Claude·GPT"), window("weekly", 10, "Claude·GPT")]),
    ).toEqual([window("5h", 40, "Claude·GPT"), window("weekly", 70, "Gemini")]);
  });
});
