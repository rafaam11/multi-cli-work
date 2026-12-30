import { describe, expect, it } from "vitest";
import { buildBusSnapshot, type BusSnapshotSources } from "./bus-snapshot";
import type { PeerCard } from "./peer-directory";

const card = (sessionId: string, label: string): PeerCard => ({
  sessionId, label, kind: "claude", status: "working", projectId: "p", folder: "repo", doing: "일", since: "2026-12-30T10:00:00.000Z",
});

function sources(overrides: Partial<BusSnapshotSources> = {}): BusSnapshotSources {
  return {
    enabled: () => true,
    cards: async () => [
      { card: card("a", "빌더"), scope: { key: "wp", name: "P" } },
      { card: card("b", "리뷰어"), scope: null },
    ],
    waitingOn: (sessionId) => (sessionId === "a" ? ["b", "gone-session-id"] : []),
    subscriptions: (sessionId) => (sessionId === "b" ? [{ id: "s1", pattern: "note/build", once: true }] : []),
    overlaps: (sessionId) => (sessionId === "a" ? [{ path: "x.ts", with: "리뷰어" }] : []),
    notes: () => [
      { topic: "note/old", value: { text: "먼저", from: "빌더", sessionId: "a" }, at: 1000 },
      { topic: "note/new", value: "그냥 글", at: 2000 },
    ],
    ...overrides,
  };
}

describe("buildBusSnapshot", () => {
  it("lays out each session with whom it waits on (by label), its subscriptions and shared files", async () => {
    const snapshot = await buildBusSnapshot(sources());
    expect(snapshot.sessions).toEqual([
      {
        sessionId: "a", label: "빌더", kind: "claude", status: "working", scopeKey: "wp", scopeName: "P", folder: "repo",
        doing: "일", since: "2026-12-30T10:00:00.000Z",
        waitingOn: [{ sessionId: "b", label: "리뷰어" }, { sessionId: "gone-session-id", label: "gone-ses" }],
        subscriptions: [], overlaps: [{ path: "x.ts", with: "리뷰어" }],
      },
      expect.objectContaining({ sessionId: "b", scopeKey: null, scopeName: null, subscriptions: [{ id: "s1", pattern: "note/build", once: true }] }),
    ]);
    // Latest note first; a note that is not the usual shape still shows.
    expect(snapshot.notes).toEqual([
      { topic: "note/new", text: '"그냥 글"', from: null, at: new Date(2000).toISOString() },
      { topic: "note/old", text: "먼저", from: "빌더", at: new Date(1000).toISOString() },
    ]);
  });

  it("is empty and says so when the setting is off", async () => {
    expect(await buildBusSnapshot(sources({ enabled: () => false }))).toEqual({ enabled: false, sessions: [], notes: [] });
  });
});
