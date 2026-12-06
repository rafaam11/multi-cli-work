import { beforeEach, describe, expect, it } from "vitest";
import { DESK_FONT_SIZES, loadDeskPrefs, saveDeskPref, stepDeskFont } from "./desk-prefs";

beforeEach(() => window.localStorage.clear());

describe("desk prefs", () => {
  it("defaults to 13px, an open list and no pin, and clamps a stored font to the steps", () => {
    expect(loadDeskPrefs()).toEqual({ fontSize: 13, listCollapsed: false, pinned: false });

    const stored = (value: string) => {
      window.localStorage.setItem("mcw.remote.desk.fontSize.v1", value);
      return loadDeskPrefs().fontSize;
    };
    expect(stored("40")).toBe(18);
    expect(stored("3")).toBe(10);
    expect(stored("12.6")).toBe(13);
    expect(stored("17")).toBe(16);
    expect(stored("abc")).toBe(13);
    expect(stored("")).toBe(13);
  });

  it("saves each pref under its own key and reads it back", () => {
    saveDeskPref("fontSize", 15);
    saveDeskPref("listCollapsed", true);
    saveDeskPref("pinned", true);
    expect(window.localStorage.getItem("mcw.remote.desk.fontSize.v1")).toBe("15");
    expect(window.localStorage.getItem("mcw.remote.desk.listCollapsed.v1")).toBe("1");
    expect(window.localStorage.getItem("mcw.remote.desk.pinned.v1")).toBe("1");
    expect(loadDeskPrefs()).toEqual({ fontSize: 15, listCollapsed: true, pinned: true });
    saveDeskPref("pinned", false);
    expect(loadDeskPrefs().pinned).toBe(false);
  });

  it("steps the font along the steps and resets to 13", () => {
    expect(DESK_FONT_SIZES).toEqual([10, 11, 12, 13, 14, 15, 16, 18]);
    expect(stepDeskFont(13, 1)).toBe(14);
    expect(stepDeskFont(16, 1)).toBe(18);
    expect(stepDeskFont(18, 1)).toBe(18);
    expect(stepDeskFont(10, -1)).toBe(10);
    expect(stepDeskFont(11, -1)).toBe(10);
    expect(stepDeskFont(18, 0)).toBe(13);
  });
});
