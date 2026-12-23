import type { SessionControlView } from "@shared/session-control";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSessionControl } from "./use-session-control";

afterEach(cleanup);

function install() {
  let emit: (view: SessionControlView) => void = () => undefined;
  let resolve: (views: SessionControlView[]) => void = () => undefined;
  const unsubscribe = vi.fn();
  window.multiCliWork = {
    terminals: {
      controls: () => new Promise<SessionControlView[]>((done) => (resolve = done)),
      onControl: (listener: typeof emit) => {
        emit = listener;
        return unsubscribe;
      },
    },
  } as unknown as typeof window.multiCliWork;
  return {
    unsubscribe,
    emit: (view: SessionControlView) => act(() => emit(view)),
    list: (views: SessionControlView[]) => act(async () => resolve(views)),
  };
}

describe("useSessionControl", () => {
  it("starts from the list and drops a session once nobody controls it", async () => {
    const api = install();
    const { result, unmount } = renderHook(() => useSessionControl());
    await api.list([
      { sessionId: "a", holder: { kind: "local" } },
      { sessionId: "b", holder: { kind: "remote", deviceId: "phone", name: "폰" } },
    ]);
    api.emit({ sessionId: "a", holder: null });
    expect(result.current).toEqual({ b: { kind: "remote", deviceId: "phone", name: "폰" } });
    unmount();
    expect(api.unsubscribe).toHaveBeenCalled();
  });

  it("does not let a late list overwrite newer events", async () => {
    const api = install();
    const { result } = renderHook(() => useSessionControl());
    api.emit({ sessionId: "a", holder: { kind: "local" } });
    api.emit({ sessionId: "b", holder: null });
    await api.list([
      { sessionId: "a", holder: { kind: "remote", deviceId: "phone", name: "폰" } },
      { sessionId: "b", holder: { kind: "local" } },
      { sessionId: "c", holder: { kind: "local" } },
    ]);
    expect(result.current).toEqual({ a: { kind: "local" }, c: { kind: "local" } });
  });
});
