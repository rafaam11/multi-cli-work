import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFitScheduler } from "./terminal-fit";

interface MqlStub {
  media: string;
  listeners: Set<() => void>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
}

let observerCallback: (() => void) | null = null;
const disconnect = vi.fn();
let mqls: MqlStub[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  observerCallback = null;
  disconnect.mockClear();
  mqls = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
    setTimeout(() => cb(0), 16) as unknown as number,
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        observerCallback = cb;
      }
      observe(): void {}
      disconnect = disconnect;
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn((media: string) => {
      const listeners = new Set<() => void>();
      const mql: MqlStub = {
        media,
        listeners,
        addEventListener: vi.fn((_: string, l: () => void) => listeners.add(l)),
        removeEventListener: vi.fn((_: string, l: () => void) => listeners.delete(l)),
      };
      mqls.push(mql);
      return mql;
    }),
  );
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true, writable: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("createFitScheduler", () => {
  it("runs once for a burst of resize observations", () => {
    const run = vi.fn();
    const fit = createFitScheduler({ target: document.createElement("div"), run });
    observerCallback?.();
    observerCallback?.();
    observerCallback?.();
    fit.schedule();
    fit.schedule();
    vi.advanceTimersByTime(16);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    expect(run).toHaveBeenCalledTimes(1);
    fit.dispose();
  });

  it("runs when the device pixel ratio changes", () => {
    const run = vi.fn();
    const fit = createFitScheduler({ target: document.createElement("div"), run });
    expect(mqls).toHaveLength(1);
    expect(mqls[0].media).toBe("(resolution: 1dppx)");

    (window as { devicePixelRatio: number }).devicePixelRatio = 2;
    mqls[0].listeners.forEach((l) => l());
    expect(mqls[0].removeEventListener).toHaveBeenCalled();
    expect(mqls).toHaveLength(2);
    expect(mqls[1].media).toBe("(resolution: 2dppx)");
    expect(mqls[1].listeners.size).toBe(1);

    vi.advanceTimersByTime(16 + 40);
    expect(run).toHaveBeenCalledTimes(1);
    fit.dispose();
  });

  it("never runs after dispose", () => {
    const run = vi.fn();
    const fit = createFitScheduler({ target: document.createElement("div"), run });
    fit.schedule();
    fit.dispose();
    vi.advanceTimersByTime(1000);
    expect(run).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalled();
    expect(mqls[0].listeners.size).toBe(0);
    fit.schedule();
    vi.advanceTimersByTime(1000);
    expect(run).not.toHaveBeenCalled();
  });
});
