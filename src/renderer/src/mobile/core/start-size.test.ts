import { describe, expect, it } from "vitest";
import { startSize } from "./start-size";

describe("startSize", () => {
  it("prefers a measured size", () => {
    expect(
      startSize({ measured: { cols: 90, rows: 28 }, area: { width: 800, height: 500 }, fontSize: 13, lineHeight: 1.25 }),
    ).toEqual({ cols: 90, rows: 28 });
  });

  it("estimates from the area and font when nothing was measured", () => {
    const size = startSize({ measured: null, area: { width: 800, height: 500 }, fontSize: 13, lineHeight: 1.25 });
    expect(size).toEqual({ cols: Math.floor(800 / (13 * 0.6)), rows: Math.floor(500 / Math.ceil(13 * 1.25)) });
  });

  it("returns null for an area too small", () => {
    expect(startSize({ measured: null, area: { width: 6, height: 500 }, fontSize: 13, lineHeight: 1.25 })).toBeNull();
    expect(startSize({ measured: null, area: { width: 800, height: 10 }, fontSize: 13, lineHeight: 1.25 })).toBeNull();
    expect(startSize({ measured: null, area: null, fontSize: 13, lineHeight: 1.25 })).toBeNull();
  });
});
