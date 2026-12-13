import type { CrossPcClaim, CrossPcEntry, PcSessionSummary } from "@shared/cross-pc-types";
import type { RemoteHostLink, RemoteHostView } from "@shared/remote-types";
import { describe, expect, it } from "vitest";
import { buildCrossPcView, claimBadge, latestClaim, projectKey } from "./cross-pc-model";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function iso(offsetMs: number): string {
  return new Date(NOW + offsetMs).toISOString();
}

function session(overrides: Partial<PcSessionSummary> & { path?: string; name?: string } = {}): PcSessionSummary {
  const { path = "D:\\dev\\app", name = "app", ...rest } = overrides;
  return {
    sessionId: "s1",
    kind: "claude",
    provider: null,
    label: "Claude",
    status: "idle",
    lastActivityAt: iso(-HOUR),
    closedAt: null,
    project: { name, path, pathKind: "absolute" },
    workProject: null,
    git: null,
    lastPrompt: null,
    lastReplyAt: null,
    ...rest,
  };
}

function entry(overrides: Partial<CrossPcEntry> = {}): CrossPcEntry {
  return {
    hostId: "host-a",
    pcName: "회사-데스크톱",
    appVersion: "1.66.0",
    online: true,
    writtenAt: iso(-MIN),
    sessions: [session()],
    ...overrides,
  };
}

function host(hostId: string, link: RemoteHostLink): RemoteHostView {
  return { hostId, link, awaiting: 0 } as unknown as RemoteHostView;
}

describe("buildCrossPcView", () => {
  it("shows a PC with a future writtenAt as on and just now", () => {
    const [pc] = buildCrossPcView(
      [entry({ writtenAt: iso(5 * MIN), sessions: [session({ lastActivityAt: iso(5 * MIN) })] })],
      [],
      NOW,
    );
    expect(pc.status).toBe("on");
    expect(pc.statusLabel).toBe("켜져 있음");
  });

  it("groups paths that differ only in case and separators", () => {
    const [pc] = buildCrossPcView(
      [
        entry({
          sessions: [
            session({ sessionId: "a", path: "D:\\Dev\\x", lastActivityAt: iso(-MIN) }),
            session({ sessionId: "b", path: "d:/dev/x", lastActivityAt: iso(-HOUR) }),
          ],
        }),
      ],
      [],
      NOW,
    );
    expect(pc.projects).toHaveLength(1);
    expect(pc.projects[0].summary.sessionId).toBe("a");
    expect(pc.projects[0].others.map((s) => s.sessionId)).toEqual(["b"]);
    expect(projectKey({ name: "x", path: "D:\\Dev\\x", pathKind: "absolute" })).toBe("absolute:d:/dev/x");
  });

  it("labels on, stale and off", () => {
    const [on, stale, off] = buildCrossPcView(
      [
        entry({ hostId: "a", writtenAt: iso(-14 * MIN) }),
        entry({ hostId: "b", writtenAt: iso(-16 * MIN) }),
        entry({ hostId: "c", online: false, writtenAt: iso(-3 * HOUR) }),
      ],
      [],
      NOW,
    );
    expect([on.status, on.statusLabel]).toEqual(["on", "켜져 있음"]);
    expect([stale.status, stale.statusLabel]).toEqual(["stale", "응답 없음 (16분 전)"]);
    expect([off.status, off.statusLabel]).toEqual(["off", "꺼짐 (3시간 전)"]);
  });

  it("treats an open remote link as on and flags registration", () => {
    const [open, registered] = buildCrossPcView(
      [
        entry({ hostId: "a", online: false, writtenAt: iso(-3 * HOUR) }),
        entry({ hostId: "b", online: false, writtenAt: iso(-3 * HOUR) }),
      ],
      [host("a", "open"), host("b", "off")],
      NOW,
    );
    expect(open.status).toBe("on");
    expect(open.remoteConnected).toBe(true);
    expect(open.remoteRegistered).toBe(true);
    expect(registered.status).toBe("off");
    expect(registered.remoteRegistered).toBe(true);
    expect(registered.remoteConnected).toBe(false);
  });

  it("keeps only the last seven days and the newest session per project", () => {
    const [pc] = buildCrossPcView(
      [
        entry({
          sessions: [
            session({ sessionId: "old", path: "D:\\old", lastActivityAt: iso(-7 * DAY - MIN) }),
            session({ sessionId: "edge", path: "D:\\edge", lastActivityAt: iso(-7 * DAY) }),
            session({ sessionId: "n1", path: "D:\\p", lastActivityAt: iso(-2 * HOUR) }),
            session({ sessionId: "n2", path: "D:\\p", lastActivityAt: iso(-HOUR) }),
          ],
        }),
      ],
      [],
      NOW,
    );
    expect(pc.projects.map((p) => p.summary.sessionId)).toEqual(["n2", "edge"]);
    expect(pc.projects[0].others.map((s) => s.sessionId)).toEqual(["n1"]);
  });

  it("sorts PCs and projects by latest activity", () => {
    const view = buildCrossPcView(
      [
        entry({
          hostId: "a",
          pcName: "A",
          sessions: [
            session({ sessionId: "a1", path: "D:\\a1", lastActivityAt: iso(-5 * HOUR) }),
            session({ sessionId: "a2", path: "D:\\a2", lastActivityAt: iso(-3 * HOUR) }),
          ],
        }),
        entry({ hostId: "b", pcName: "B", sessions: [session({ sessionId: "b1", path: "D:\\b1", lastActivityAt: iso(-HOUR) })] }),
      ],
      [],
      NOW,
    );
    expect(view.map((pc) => pc.hostId)).toEqual(["b", "a"]);
    expect(view[1].projects.map((p) => p.summary.sessionId)).toEqual(["a2", "a1"]);
  });

  it("shows five projects per PC and counts the rest", () => {
    const sessions = Array.from({ length: 7 }, (_, i) =>
      session({ sessionId: `s${i}`, path: `D:\\p${i}`, lastActivityAt: iso(-(i + 1) * HOUR) }),
    );
    const [pc] = buildCrossPcView([entry({ sessions })], [], NOW);
    expect(pc.projects).toHaveLength(5);
    expect(pc.hiddenCount).toBe(2);
  });

  it("returns the hidden projects in order", () => {
    const sessions = Array.from({ length: 7 }, (_, i) =>
      session({ sessionId: `s${i}`, path: `D:\\p${i}`, lastActivityAt: iso(-(i + 1) * HOUR) }),
    );
    const [pc] = buildCrossPcView([entry({ sessions })], [], NOW);
    expect(pc.hiddenProjects.map((p) => p.summary.sessionId)).toEqual(["s5", "s6"]);
    expect(pc.hiddenCount).toBe(pc.hiddenProjects.length);
  });

  it("drops PCs without recent work and returns empty", () => {
    expect(buildCrossPcView([entry({ sessions: [session({ lastActivityAt: iso(-8 * DAY) })] })], [], NOW)).toEqual([]);
    expect(buildCrossPcView([entry({ sessions: [] })], [], NOW)).toEqual([]);
    expect(buildCrossPcView([], [], NOW)).toEqual([]);
  });

  it("never renders NaN for unparseable times", () => {
    const view = buildCrossPcView(
      [
        entry({
          hostId: "a",
          writtenAt: "garbage",
          sessions: [session({ sessionId: "bad", lastActivityAt: "garbage", path: "D:\\bad" }), session({ sessionId: "ok", path: "D:\\ok" })],
        }),
        entry({ hostId: "b", online: false, writtenAt: "garbage" }),
      ],
      [],
      NOW,
    );
    const a = view.find((pc) => pc.hostId === "a")!;
    const b = view.find((pc) => pc.hostId === "b")!;
    expect(a.projects.map((p) => p.summary.sessionId)).toEqual(["ok"]);
    expect(a.status).toBe("stale");
    expect(a.statusLabel).toBe("응답 없음");
    expect(b.status).toBe("off");
    expect(b.statusLabel).toBe("꺼짐");
  });
});

function claimOf(overrides: Partial<CrossPcClaim> = {}): CrossPcClaim {
  return {
    sourceHostId: "office",
    sourceSessionId: "s1",
    // Local time, so the expected "M/D HH:mm" does not depend on the test machine's time zone.
    claimedAt: new Date(2026, 11, 1, 21, 3).toISOString(),
    sourceLastActivityAt: "2026-12-01T10:00:00.000Z",
    byHostId: "home",
    byPcName: "집-데스크톱",
    ...overrides,
  };
}

describe("latestClaim", () => {
  it("picks the newest claim of the given source session", () => {
    const older = claimOf({ claimedAt: new Date(2026, 10, 30, 9, 0).toISOString(), byPcName: "노트북" });
    const newer = claimOf();
    const other = claimOf({ sourceSessionId: "s2", claimedAt: new Date(2026, 11, 2, 9, 0).toISOString() });
    const otherHost = claimOf({ sourceHostId: "lab", claimedAt: new Date(2026, 11, 3, 9, 0).toISOString() });
    expect(latestClaim([older, other, newer, otherHost], "office", "s1")).toBe(newer);
    expect(latestClaim([older, other], "office", "s3")).toBeNull();
  });

  it("ranks an unparseable claimedAt below any real one", () => {
    const broken = claimOf({ claimedAt: "not a date", byPcName: "고장" });
    const real = claimOf();
    expect(latestClaim([broken, real], "office", "s1")).toBe(real);
    expect(latestClaim([real, broken], "office", "s1")).toBe(real);
  });
});

describe("claimBadge", () => {
  it("names the PC and the local time it resumed", () => {
    expect(claimBadge(claimOf(), "2026-12-01T10:00:00.000Z")).toBe("집-데스크톱에서 12/1 21:03 이어받음");
  });

  it("adds 이후 갱신됨 when the source moved on after the resume", () => {
    expect(claimBadge(claimOf(), "2026-12-01T10:00:01.000Z")).toBe("집-데스크톱에서 12/1 21:03 이어받음 · 이후 갱신됨");
  });

  it("does not claim an update when a time is unknown or unparseable", () => {
    expect(claimBadge(claimOf(), null)).toBe("집-데스크톱에서 12/1 21:03 이어받음");
    expect(claimBadge(claimOf(), "not a date")).toBe("집-데스크톱에서 12/1 21:03 이어받음");
    expect(claimBadge(claimOf({ sourceLastActivityAt: "not a date" }), "2026-12-02T00:00:00.000Z")).toBe(
      "집-데스크톱에서 12/1 21:03 이어받음",
    );
  });

  it("leaves the time out when claimedAt cannot be read", () => {
    expect(claimBadge(claimOf({ claimedAt: "not a date" }), null)).toBe("집-데스크톱에서 이어받음");
  });

  it("pads hours and minutes", () => {
    expect(claimBadge(claimOf({ claimedAt: new Date(2026, 0, 5, 7, 4).toISOString() }), null)).toBe(
      "집-데스크톱에서 1/5 07:04 이어받음",
    );
  });
});
