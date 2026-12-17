import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { RemoteAssistantSnapshot } from "@shared/remote-assistant-types";
import { fakeClient } from "../core/test-fakes";
import { useAssistantFeed } from "./use-assistant-feed";

afterEach(cleanup);

const snapshot = (run: string): RemoteAssistantSnapshot => ({
  state: "ready",
  writable: true,
  checkedAt: "2026-12-17T00:00:00.000Z",
  mails: [],
  broken: 0,
  run,
});

function setup(active: boolean) {
  const fake = fakeClient();
  const view = renderHook(({ active }) => useAssistantFeed(fake.client, active), { initialProps: { active } });
  return { ...fake, view };
}

describe("useAssistantFeed", () => {
  it("subscribes while active and again after a reconnect", () => {
    const { view, sentOf, changeState } = setup(false);
    expect(sentOf("assistants-subscribe")).toHaveLength(0);
    expect(sentOf("assistants-unsubscribe")).toHaveLength(0);

    view.rerender({ active: true });
    expect(sentOf("assistants-subscribe")).toHaveLength(1);

    act(() => changeState("reconnecting"));
    act(() => changeState("open"));
    expect(sentOf("assistants-subscribe")).toHaveLength(2);

    view.rerender({ active: false });
    expect(sentOf("assistants-unsubscribe")).toHaveLength(1);
  });

  it("keeps the last list but is not ready until the new connection sends one", () => {
    const { view, deliver, changeState } = setup(true);
    expect(view.result.current).toEqual({ snapshot: null, ready: false });
    act(() => deliver({ type: "assistants", assistants: snapshot("run-1") }));
    expect(view.result.current).toEqual({ snapshot: snapshot("run-1"), ready: true });

    act(() => changeState("reconnecting"));
    expect(view.result.current).toEqual({ snapshot: snapshot("run-1"), ready: false });
    act(() => changeState("open"));
    expect(view.result.current).toEqual({ snapshot: snapshot("run-1"), ready: false });
    act(() => deliver({ type: "assistants", assistants: snapshot("run-2") }));
    expect(view.result.current).toEqual({ snapshot: snapshot("run-2"), ready: true });
  });

  it("is not ready again until a list arrives after it was closed", () => {
    const { view, deliver } = setup(true);
    act(() => deliver({ type: "assistants", assistants: snapshot("run-1") }));
    view.rerender({ active: false });
    view.rerender({ active: true });
    expect(view.result.current).toEqual({ snapshot: snapshot("run-1"), ready: false });
  });
});
