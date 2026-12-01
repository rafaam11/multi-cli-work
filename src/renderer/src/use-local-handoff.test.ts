import type { MultiCliWorkApi } from "@shared/api-types";
import { emptyLocalHandoffSnapshot, type LocalHandoffSnapshot, type LocalSessionRecord } from "@shared/handoff-types";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLocalHandoff } from "./use-local-handoff";

function record(sessionId: string, text: string | null): LocalSessionRecord {
  return {
    sessionId,
    kind: "claude",
    provider: "claude",
    label: sessionId,
    status: "idle",
    cwd: "C:\\work",
    projectId: null,
    providerConversationId: null,
    lastPrompt: text === null ? null : { text, at: "2026-12-01T00:00:00.000Z", turnKey: null, truncated: false },
    lastReply: null,
    replyMatchesPrompt: false,
    git: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    closedAt: null,
  };
}

function snapshot(...sessions: LocalSessionRecord[]): LocalHandoffSnapshot {
  return { ...emptyLocalHandoffSnapshot(), sessions };
}

afterEach(() => {
  delete (window as { multiCliWork?: unknown }).multiCliWork;
});

describe("useLocalHandoff", () => {
  it("maps records to their last prompt and reloads on change", async () => {
    let changed: () => void = () => undefined;
    const unsubscribe = vi.fn();
    const local = vi
      .fn<() => Promise<LocalHandoffSnapshot>>()
      .mockResolvedValueOnce(snapshot(record("s1", "요청 1"), record("s2", null)))
      .mockResolvedValueOnce(snapshot(record("s1", "요청 2"), record("s2", null)));
    window.multiCliWork = {
      handoff: {
        local,
        onChanged: vi.fn((listener: () => void) => {
          changed = listener;
          return unsubscribe;
        }),
      },
    } as unknown as MultiCliWorkApi;

    const { result, unmount } = renderHook(() => useLocalHandoff());
    await waitFor(() => expect(result.current).toEqual({ s1: "요청 1" }));

    await act(async () => changed());
    await waitFor(() => expect(result.current).toEqual({ s1: "요청 2" }));

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("ignores a read that resolves after unmount", async () => {
    let resolve: (value: LocalHandoffSnapshot) => void = () => undefined;
    const local = vi.fn(() => new Promise<LocalHandoffSnapshot>((r) => (resolve = r)));
    window.multiCliWork = {
      handoff: { local, onChanged: vi.fn(() => () => undefined) },
    } as unknown as MultiCliWorkApi;

    const { result, unmount } = renderHook(() => useLocalHandoff());
    unmount();
    await act(async () => resolve(snapshot(record("s1", "late"))));
    expect(result.current).toEqual({});
  });

  it("returns an empty map when the preload has no handoff API", () => {
    window.multiCliWork = {} as unknown as MultiCliWorkApi;
    const { result } = renderHook(() => useLocalHandoff());
    expect(result.current).toEqual({});
  });
});
