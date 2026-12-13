import type { MultiCliWorkApi } from "@shared/api-types";
import { emptyDriveStatus, type CrossPcClaim } from "@shared/cross-pc-types";
import { emptyLocalHandoffSnapshot, type LocalHandoffSnapshot, type LocalSessionRecord } from "@shared/handoff-types";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useResumeClaims } from "./use-resume-claims";

function claimOf(overrides: Partial<CrossPcClaim> = {}): CrossPcClaim {
  return {
    sourceHostId: "office",
    sourceSessionId: "s1",
    claimedAt: "2026-12-01T12:03:00.000Z",
    sourceLastActivityAt: "2026-12-01T10:00:00.000Z",
    byHostId: "home",
    byPcName: "집-데스크톱",
    ...overrides,
  };
}

function record(sessionId: string, times: { prompt?: string; reply?: string; updated: string }): LocalSessionRecord {
  return {
    sessionId,
    kind: "claude",
    provider: "claude",
    label: sessionId,
    status: "idle",
    cwd: "C:\\work",
    projectId: null,
    providerConversationId: null,
    lastPrompt: times.prompt ? { text: "요청", at: times.prompt, turnKey: null, truncated: false } : null,
    lastReply: times.reply ? { text: "답변", at: times.reply, event: "stop", turnKey: null, truncated: false } : null,
    replyMatchesPrompt: true,
    git: null,
    updatedAt: times.updated,
    closedAt: null,
  };
}

interface Installed {
  claims: ReturnType<typeof vi.fn>;
  local: ReturnType<typeof vi.fn>;
  pcsChanged(): void;
  localChanged(): void;
  unsubscribe: ReturnType<typeof vi.fn>;
}

function install(claims: CrossPcClaim[][], hostId: string | null, local: LocalHandoffSnapshot = emptyLocalHandoffSnapshot()): Installed {
  const installed: Installed = {
    claims: vi.fn(),
    local: vi.fn().mockResolvedValue(local),
    pcsChanged: () => undefined,
    localChanged: () => undefined,
    unsubscribe: vi.fn(),
  };
  for (const list of claims) installed.claims.mockResolvedValueOnce(list);
  installed.claims.mockResolvedValue(claims[claims.length - 1] ?? []);
  window.multiCliWork = {
    handoff: {
      claims: installed.claims,
      local: installed.local,
      onChanged: vi.fn((listener: () => void) => {
        installed.localChanged = listener;
        return installed.unsubscribe;
      }),
      driveStatus: vi.fn().mockResolvedValue({ ...emptyDriveStatus(), hostId }),
      onDriveStatusChanged: vi.fn(() => installed.unsubscribe),
      onPcsChanged: vi.fn((listener: () => void) => {
        installed.pcsChanged = listener;
        return installed.unsubscribe;
      }),
    },
  } as unknown as MultiCliWorkApi;
  return installed;
}

afterEach(() => {
  delete (window as { multiCliWork?: unknown }).multiCliWork;
});

describe("useResumeClaims", () => {
  it("loads every PC's claims and this PC's id, and reloads the claims when PCs change", async () => {
    const first = [claimOf()];
    const second = [claimOf(), claimOf({ sourceSessionId: "s2" })];
    const api = install([first, second], "home");
    const { result, unmount } = renderHook(() => useResumeClaims());
    await waitFor(() => expect(result.current.claims).toEqual(first));
    await waitFor(() => expect(result.current.ownHostId).toBe("home"));
    await act(async () => api.pcsChanged());
    await waitFor(() => expect(result.current.claims).toEqual(second));
    unmount();
    expect(api.unsubscribe).toHaveBeenCalled();
  });

  it("reads this PC's session activity only when another PC resumed one of them", async () => {
    const api = install([[claimOf()]], "home");
    const { result } = renderHook(() => useResumeClaims());
    await waitFor(() => expect(result.current.ownHostId).toBe("home"));
    await act(async () => undefined);
    expect(api.local).not.toHaveBeenCalled();
    expect(result.current.ownActivity).toEqual({});
  });

  it("maps this PC's sessions to their last activity, the same rule the published summary uses", async () => {
    const local: LocalHandoffSnapshot = {
      ...emptyLocalHandoffSnapshot(),
      sessions: [
        record("mine", { prompt: "2026-12-01T10:00:00.000Z", reply: "2026-12-01T11:00:00.000Z", updated: "2026-12-01T12:00:00.000Z" }),
        record("quiet", { updated: "2026-12-01T09:00:00.000Z" }),
      ],
    };
    const api = install([[claimOf({ sourceHostId: "office", sourceSessionId: "mine" })]], "office", local);
    const { result } = renderHook(() => useResumeClaims());
    await waitFor(() =>
      expect(result.current.ownActivity).toEqual({ mine: "2026-12-01T11:00:00.000Z", quiet: "2026-12-01T09:00:00.000Z" }),
    );
    api.local.mockResolvedValue({
      ...local,
      sessions: [record("mine", { prompt: "2026-12-01T13:00:00.000Z", updated: "2026-12-01T13:00:00.000Z" })],
    });
    await act(async () => api.localChanged());
    await waitFor(() => expect(result.current.ownActivity).toEqual({ mine: "2026-12-01T13:00:00.000Z" }));
  });

  it("keeps empty values without the preload API or when a read fails", async () => {
    window.multiCliWork = {} as unknown as MultiCliWorkApi;
    const { result, unmount } = renderHook(() => useResumeClaims());
    expect(result.current).toEqual({ claims: [], ownHostId: null, ownActivity: {} });
    unmount();
    const api = install([], null);
    api.claims.mockRejectedValue(new Error("ipc"));
    const second = renderHook(() => useResumeClaims());
    await act(async () => undefined);
    expect(second.result.current.claims).toEqual([]);
  });
});
