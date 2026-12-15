import { describe, expect, it } from "vitest";
import { ASSISTANT_IDS } from "@shared/assistant-types";
import { dialPoint, layoutStage, letterPoint, linkPath, pointOnLink, STAGE_HEIGHT } from "./orchestra-layout";

describe("layoutStage", () => {
  it("keeps every logo and its ring inside the stage at any width", () => {
    for (const width of [460, 560, 700, 819, 820, 1000, 1120]) {
      const { points } = layoutStage(width);
      for (const id of ASSISTANT_IDS) {
        const [x, y] = points[id];
        // 로고 둘레(63)를 도는 편지의 반폭(11)까지.
        expect(x, `${id} at ${width}`).toBeGreaterThanOrEqual(74);
        expect(x, `${id} at ${width}`).toBeLessThanOrEqual(width - 74);
        expect(y).toBeGreaterThanOrEqual(63);
        expect(y).toBeLessThanOrEqual(STAGE_HEIGHT - 63);
      }
    }
  });

  it("puts me in the middle of the four", () => {
    const { points, small } = layoutStage(1000);
    expect(small).toBe(false);
    expect(points.pickle[0]).toBe(points.me[0]);
    expect(points.me[0] - points.muse[0]).toBe(points.duet[0] - points.me[0]);
    expect(layoutStage(600).small).toBe(true);
  });
});

describe("links", () => {
  const layout = layoutStage(1000);

  it("runs the same curve from either end", () => {
    const [x1, y1] = pointOnLink(layout, "muse", "duet", 0.25);
    const [x2, y2] = pointOnLink(layout, "duet", "muse", 0.75);
    expect(x1).toBeCloseTo(x2);
    expect(y1).toBeCloseTo(y2);
    expect(linkPath(layout, "muse", "duet")).toMatch(/^M\d+,\d+ Q\d+,\d+ \d+,\d+$/);
  });

  it("goes around me instead of through me", () => {
    const [mx, my] = layout.points.me;
    for (const [a, b] of [["pickle", "dots"], ["muse", "duet"]] as const) {
      for (let t = 0; t <= 1; t += 0.05) {
        const [x, y] = pointOnLink(layout, a, b, t);
        expect(Math.hypot(x - mx, y - my), `${a}-${b} at ${t.toFixed(2)}`).toBeGreaterThan(58);
      }
    }
  });
});

describe("letterPoint", () => {
  const layout = layoutStage(1000);

  it("fans the letters that wait for me above me", () => {
    const left = letterPoint(layout, { place: "me", from: "muse", to: "duet", index: 0, count: 2 });
    const right = letterPoint(layout, { place: "me", from: "muse", to: "duet", index: 1, count: 2 });
    expect(left[1]).toBeCloseTo(right[1]);
    expect(left[1]).toBeLessThan(layout.points.me[1] - 58);
    expect(right[0] - left[0]).toBeGreaterThan(30);
  });

  it("keeps a crowd above me within reach of me", () => {
    for (let index = 0; index < 12; index += 1) {
      const [, y] = letterPoint(layout, { place: "me", from: "muse", to: "duet", index, count: 12 });
      expect(y).toBeLessThan(layout.points.me[1] + 1);
    }
  });

  it("stops a blocked letter on its line, nearer the receiver, and apart from the next one", () => {
    const first = letterPoint(layout, { place: "line", from: "muse", to: "duet", index: 0, count: 2 });
    const second = letterPoint(layout, { place: "line", from: "muse", to: "duet", index: 1, count: 2 });
    expect(first[0]).toBeGreaterThan(layout.points.me[0]);
    expect(Math.hypot(first[0] - second[0], first[1] - second[1])).toBeGreaterThan(30);
  });

  it("stops a blocked letter from a stranger between me and the receiver", () => {
    const [x] = letterPoint(layout, { place: "line", from: null, to: "duet", index: 0, count: 1 });
    expect(x).toBeGreaterThan(layout.points.me[0]);
    expect(x).toBeLessThan(layout.points.duet[0]);
  });
});

describe("dialPoint", () => {
  it("puts midnight at the top and six at the right", () => {
    const { points } = layoutStage(1000);
    const layout = layoutStage(1000);
    expect(dialPoint(layout, 0)[0]).toBeCloseTo(points.me[0]);
    expect(dialPoint(layout, 0)[1]).toBeLessThan(points.me[1]);
    expect(dialPoint(layout, 360)[0]).toBeGreaterThan(points.me[0]);
  });
});
