import { describe, expect, it } from "vitest";
import { PHONE_FONT_INDEX, PHONE_FONT_SIZES, pinchFontIndex } from "./pinch";

describe("pinchFontIndex", () => {
  it("steps once per 15% of spread and clamps to the font steps", () => {
    expect(pinchFontIndex(2, 100, 116)).toBe(3);
    expect(pinchFontIndex(2, 100, 132)).toBe(4);
    expect(pinchFontIndex(2, 100, 86)).toBe(1);
    expect(pinchFontIndex(0, 100, 50)).toBe(0);
    expect(pinchFontIndex(6, 100, 300)).toBe(6);
  });

  it("keeps the step for no spread change or an unusable distance", () => {
    expect(pinchFontIndex(2, 100, 100)).toBe(2);
    expect(pinchFontIndex(2, 0, 120)).toBe(2);
    expect(pinchFontIndex(2, 100, 0)).toBe(2);
  });

  it("starts at 11px on the 9 to 16 steps", () => {
    expect(PHONE_FONT_SIZES).toEqual([9, 10, 11, 12, 13, 14, 16]);
    expect(PHONE_FONT_SIZES[PHONE_FONT_INDEX]).toBe(11);
  });
});
