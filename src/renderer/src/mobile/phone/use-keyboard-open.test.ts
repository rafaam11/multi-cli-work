import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeyboardOpen } from "./use-keyboard-open";

/** Android WebView처럼 키보드가 뜨면 높이가, 접고 펴면 폭이 바뀌는 visual viewport. */
class FakeViewport extends EventTarget {
  constructor(
    public width: number,
    public height: number,
  ) {
    super();
  }
  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    act(() => {
      this.dispatchEvent(new Event("resize"));
    });
  }
}

let viewport: FakeViewport;

beforeEach(() => {
  viewport = new FakeViewport(475, 489);
  vi.stubGlobal("visualViewport", viewport);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useKeyboardOpen", () => {
  it("is open when the visual viewport loses more than 15% of its height at the same width", () => {
    const { result } = renderHook(() => useKeyboardOpen());
    expect(result.current).toBe(false);
    // 주소창·안내 막대 정도로 조금 줄어든 것은 키보드가 아니다.
    viewport.resize(475, 420);
    expect(result.current).toBe(false);
    viewport.resize(475, 280);
    expect(result.current).toBe(true);
    viewport.resize(475, 489);
    expect(result.current).toBe(false);
  });

  it("re-bases when the width changes (fold or unfold)", () => {
    const { result } = renderHook(() => useKeyboardOpen());
    // 펴면 폭과 높이가 함께 바뀐다 — 새 기준이다.
    viewport.resize(932, 492);
    expect(result.current).toBe(false);
    viewport.resize(932, 300);
    expect(result.current).toBe(true);
    viewport.resize(932, 492);
    expect(result.current).toBe(false);
    // 다시 접으면 접은 높이가 기준이다 — 펼친 높이와 비교해 키보드로 읽지 않는다.
    viewport.resize(475, 400);
    expect(result.current).toBe(false);
    viewport.resize(475, 330);
    expect(result.current).toBe(true);
  });

  it("stays closed without a visual viewport", () => {
    vi.stubGlobal("visualViewport", undefined);
    const { result } = renderHook(() => useKeyboardOpen());
    expect(result.current).toBe(false);
  });
});
