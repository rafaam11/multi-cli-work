// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createWindowBoundsStore, fitsOnScreen, type SavedWindowBounds } from "./remote-window-bounds";

function tmpFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "remote-bounds-")), "remote-windows.json");
}

const A: SavedWindowBounds = { x: 10, y: 20, width: 1000, height: 700, maximized: false };
const B: SavedWindowBounds = { x: -50, y: 0, width: 900, height: 600, maximized: true };

describe("createWindowBoundsStore", () => {
  it("round-trips bounds per host through the file", () => {
    const file = tmpFile();
    const store = createWindowBoundsStore(file);
    expect(store.get("h1")).toBeNull();
    store.set("h1", A);
    store.set("h2", B);
    const reopened = createWindowBoundsStore(file);
    expect(reopened.get("h1")).toEqual(A);
    expect(reopened.get("h2")).toEqual(B);
    expect(reopened.get("h3")).toBeNull();
  });

  it("ignores a broken file", () => {
    const file = tmpFile();
    fs.writeFileSync(file, "{not json", "utf8");
    const store = createWindowBoundsStore(file);
    expect(store.get("h1")).toBeNull();
    store.set("h1", A);
    expect(createWindowBoundsStore(file).get("h1")).toEqual(A);
    fs.writeFileSync(file, JSON.stringify({ h1: { x: "a" } }), "utf8");
    expect(createWindowBoundsStore(file).get("h1")).toBeNull();
  });
});

describe("fitsOnScreen", () => {
  const main = { x: 0, y: 0, width: 1920, height: 1040 };
  const second = { x: 1920, y: 0, width: 1280, height: 1000 };

  it("accepts bounds whose title bar is on a work area and rejects ones left on a removed monitor", () => {
    expect(fitsOnScreen(A, [main])).toBe(true);
    // 두 번째 모니터에 있던 창.
    const onSecond = { ...A, x: 2200, y: 100 };
    expect(fitsOnScreen(onSecond, [main, second])).toBe(true);
    expect(fitsOnScreen(onSecond, [main])).toBe(false);
    // 위쪽 가운데 띠가 작업 영역 밖이면(제목 표시줄이 화면 위로 빠짐) 거절한다.
    expect(fitsOnScreen({ ...A, y: -300 }, [main])).toBe(false);
    // 몸통만 걸치고 가운데 띠는 밖이면 거절한다.
    expect(fitsOnScreen({ ...A, x: 1800, width: 1000 }, [main])).toBe(false);
  });
});
