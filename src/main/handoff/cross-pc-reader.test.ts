import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PcClaim, PcSnapshot } from "../../shared/cross-pc-types";
import { CrossPcReader, READ_INTERVAL_MS } from "./cross-pc-reader";
import type { ClaimsRead, OtherPcRead, PcStamp } from "./drive-store";

function snapshot(hostId: string, writtenAt = "2026-12-01T10:00:00.000Z"): PcSnapshot {
  return {
    format: "multi-cli-work-pc",
    version: 1,
    hostId,
    pcName: `pc-${hostId}`,
    appVersion: "1.0.0",
    online: true,
    writtenAt,
    sessions: [],
  };
}

function stamp(n: number): PcStamp {
  return { mtimeMs: n, size: n };
}

function read(hostId: string, n = 1, writtenAt?: string): OtherPcRead {
  return { hostId, status: "read", stamp: stamp(n), snapshot: snapshot(hostId, writtenAt) };
}

type ListFn = (known: ReadonlyMap<string, PcStamp>) => Promise<OtherPcRead[]>;
type ClaimsFn = (known: ReadonlyMap<string, PcStamp>) => Promise<ClaimsRead[]>;

function claim(sourceSessionId: string): PcClaim {
  return {
    sourceHostId: "office",
    sourceSessionId,
    claimedAt: "2026-12-02T10:00:00.000Z",
    sourceLastActivityAt: "2026-12-02T09:00:00.000Z",
  };
}

function claimsRead(hostId: string, n: number, claims: PcClaim[]): ClaimsRead {
  return { hostId, status: "read", stamp: stamp(n), claims };
}

function setup(results: ListFn | OtherPcRead[][] = [], claimResults: ClaimsRead[][] = []) {
  let index = 0;
  let claimIndex = 0;
  const listOtherPcs = vi.fn<ListFn>(
    typeof results === "function"
      ? results
      : async () => results[Math.min(index++, results.length - 1)] ?? [],
  );
  const listClaims = vi.fn<ClaimsFn>(async () => claimResults[Math.min(claimIndex++, claimResults.length - 1)] ?? []);
  const onChange = vi.fn();
  const log = vi.fn();
  const current: { store: { listOtherPcs: typeof listOtherPcs; listClaims: typeof listClaims } | null } = {
    store: { listOtherPcs, listClaims },
  };
  const reader = new CrossPcReader({ store: () => current.store, onChange, log });
  return { reader, listOtherPcs, listClaims, onChange, log, current };
}

function knownOf(call: unknown[]): Map<string, PcStamp> {
  return new Map(call[0] as Map<string, PcStamp>);
}

describe("CrossPcReader", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("adds a read PC and notifies once", async () => {
    const { reader, onChange } = setup([[read("a")]]);
    await reader.refresh();
    expect(reader.list().map((e) => e.hostId)).toEqual(["a"]);
    expect(reader.list()[0]).toMatchObject({ pcName: "pc-a", appVersion: "1.0.0", online: true });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("passes known stamps and stays quiet when unchanged", async () => {
    const { reader, listOtherPcs, onChange } = setup([
      [read("a", 5)],
      [{ hostId: "a", status: "unchanged", stamp: stamp(5) }],
    ]);
    await reader.refresh();
    await reader.refresh();
    expect(listOtherPcs.mock.calls[0][0].size).toBe(0);
    expect(knownOf(listOtherPcs.mock.calls[1]).get("a")).toEqual(stamp(5));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(reader.list()).toHaveLength(1);
  });

  it("keeps the last good snapshot when pc.json breaks", async () => {
    const { reader, listOtherPcs, onChange } = setup([
      [read("a", 5)],
      [{ hostId: "a", status: "broken", stamp: stamp(6) }],
      [{ hostId: "a", status: "broken", stamp: stamp(6) }],
    ]);
    await reader.refresh();
    await reader.refresh();
    await reader.refresh();
    expect(reader.list().map((e) => e.hostId)).toEqual(["a"]);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(knownOf(listOtherPcs.mock.calls[2]).get("a")).toEqual(stamp(5));
  });

  it("adds nothing and records no stamp for a broken PC without a prior entry", async () => {
    const { reader, listOtherPcs, onChange } = setup([
      [{ hostId: "a", status: "broken", stamp: stamp(6) }],
      [{ hostId: "a", status: "broken", stamp: stamp(6) }],
    ]);
    await reader.refresh();
    await reader.refresh();
    expect(reader.list()).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
    expect(listOtherPcs.mock.calls[1][0].size).toBe(0);
  });

  it("treats every re-parse as a change", async () => {
    const { reader, onChange } = setup([[read("a", 1)], [read("a", 2)]]);
    await reader.refresh();
    await reader.refresh();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("drops skipped and vanished PCs", async () => {
    const { reader, onChange } = setup([
      [read("a"), read("b")],
      [read("a"), { hostId: "b", status: "skip", stamp: stamp(2) }].map((r) =>
        r.status === "read" ? { ...r, status: "unchanged" as const } : r,
      ) as OtherPcRead[],
      [],
    ]);
    await reader.refresh();
    expect(onChange).toHaveBeenCalledTimes(1);
    await reader.refresh();
    expect(reader.list().map((e) => e.hostId)).toEqual(["a"]);
    expect(onChange).toHaveBeenCalledTimes(2);
    await reader.refresh();
    expect(reader.list()).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("keeps the list when the Drive read fails", async () => {
    const { reader, onChange, log, listOtherPcs } = setup([[read("a")]]);
    await reader.refresh();
    listOtherPcs.mockRejectedValueOnce(new Error("drive offline"));
    await reader.refresh();
    expect(reader.list()).toHaveLength(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("clears when the store goes away", async () => {
    const { reader, onChange, current } = setup([[read("a")]]);
    await reader.refresh();
    current.store = null;
    await reader.refresh();
    expect(reader.list()).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(2);
    await reader.refresh();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("sorts by writtenAt, newest first, unparseable last", async () => {
    const { reader } = setup([
      [
        read("old", 1, "2026-12-01T09:00:00.000Z"),
        read("bad", 1, "not a date"),
        read("new", 1, "2026-12-01T11:00:00.000Z"),
      ],
    ]);
    await reader.refresh();
    expect(reader.list().map((e) => e.hostId)).toEqual(["new", "old", "bad"]);
  });

  it("returns copies that cannot mutate the cache", async () => {
    const { reader } = setup([[read("a")]]);
    await reader.refresh();
    reader.list()[0].pcName = "changed";
    reader.list().pop();
    expect(reader.list()[0].pcName).toBe("pc-a");
  });

  it("polls every sixty seconds", async () => {
    const { reader, listOtherPcs } = setup([[]]);
    reader.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(listOtherPcs).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(READ_INTERVAL_MS - 1);
    expect(listOtherPcs).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(listOtherPcs).toHaveBeenCalledTimes(2);
    reader.stop();
  });

  it("reset clears the cache and reads again", async () => {
    const { reader, listOtherPcs, onChange } = setup([[read("a", 5)]]);
    await reader.refresh();
    reader.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(listOtherPcs).toHaveBeenCalledTimes(2);
    expect(listOtherPcs.mock.calls[1][0].size).toBe(0);
    expect(reader.list()).toHaveLength(1);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("announces a list cleared by reset when the store is gone", async () => {
    const { reader, onChange, current } = setup([[read("a", 5)]]);
    await reader.refresh();
    expect(onChange).toHaveBeenCalledTimes(1);
    current.store = null;
    reader.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.list()).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(2);
    await reader.refresh();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("announces a list cleared by reset when the read fails", async () => {
    let calls = 0;
    const { reader, onChange, log } = setup(async () => {
      calls += 1;
      if (calls === 1) return [read("a", 5)];
      throw new Error("drive gone");
    });
    await reader.refresh();
    reader.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.list()).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalled();
    await reader.refresh();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("runs exactly one follow-up refresh for calls made during a refresh", async () => {
    let release: (() => void) | undefined;
    let calls = 0;
    const { reader, listOtherPcs } = setup(async () => {
      calls += 1;
      if (calls === 1) await new Promise<void>((resolve) => (release = resolve));
      return [];
    });
    const first = reader.refresh();
    await vi.advanceTimersByTimeAsync(0);
    const second = reader.refresh();
    const third = reader.refresh();
    expect(listOtherPcs).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.all([first, second, third]);
    expect(listOtherPcs).toHaveBeenCalledTimes(2);
  });

  it("does not let a refresh that started before reset write stale entries", async () => {
    let release: (() => void) | undefined;
    let calls = 0;
    const { reader } = setup(async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => (release = resolve));
        return [read("stale")];
      }
      return [read("fresh")];
    });
    const first = reader.refresh();
    await vi.advanceTimersByTimeAsync(0);
    reader.reset();
    release?.();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(reader.list().map((e) => e.hostId)).toEqual(["fresh"]);
  });

  it("stops polling, ignores refresh and discards in-flight results after stop", async () => {
    let release: (() => void) | undefined;
    let calls = 0;
    const { reader, listOtherPcs, onChange } = setup(async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => (release = resolve));
        return [read("late")];
      }
      return [];
    });
    reader.start();
    await vi.advanceTimersByTimeAsync(0);
    reader.stop();
    release?.();
    await vi.advanceTimersByTimeAsync(READ_INTERVAL_MS * 3);
    await reader.refresh();
    expect(listOtherPcs).toHaveBeenCalledTimes(1);
    expect(reader.list()).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reads claims with known stamps and notifies only when they change", async () => {
    const { reader, listClaims, onChange } = setup(
      [[]],
      [[claimsRead("home", 3, [claim("s-1")])], [{ hostId: "home", status: "unchanged", stamp: stamp(3) }], []],
    );
    await reader.refresh();
    expect(reader.claims()).toEqual([{ hostId: "home", claims: [claim("s-1")] }]);
    expect(onChange).toHaveBeenCalledTimes(1);

    await reader.refresh();
    expect(knownOf(listClaims.mock.calls[1]).get("home")).toEqual(stamp(3));
    expect(reader.claims()).toEqual([{ hostId: "home", claims: [claim("s-1")] }]);
    expect(onChange).toHaveBeenCalledTimes(1);

    await reader.refresh();
    expect(reader.claims()).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good claims when claims.json breaks and drops skipped ones", async () => {
    const { reader } = setup(
      [[]],
      [
        [claimsRead("a", 1, [claim("s-1")]), claimsRead("b", 1, [claim("s-2")])],
        [
          { hostId: "a", status: "broken", stamp: stamp(2) },
          { hostId: "b", status: "skip", stamp: stamp(2) },
        ],
      ],
    );
    await reader.refresh();
    await reader.refresh();
    expect(reader.claims()).toEqual([{ hostId: "a", claims: [claim("s-1")] }]);
  });

  it("still reads claims when reading the PCs fails", async () => {
    const { reader, listOtherPcs } = setup([[]], [[claimsRead("a", 1, [claim("s-1")])]]);
    listOtherPcs.mockRejectedValueOnce(new Error("drive busy"));
    await reader.refresh();
    expect(reader.claims()).toEqual([{ hostId: "a", claims: [claim("s-1")] }]);
  });

  it("clears claims when the store goes away", async () => {
    const { reader, current, onChange } = setup([[]], [[claimsRead("a", 1, [claim("s-1")])]]);
    await reader.refresh();
    current.store = null;
    await reader.refresh();
    expect(reader.claims()).toEqual([]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("logs an onChange that throws and keeps polling", async () => {
    const { reader, listOtherPcs, onChange, log } = setup([[read("a", 1)], [read("a", 2)]]);
    onChange.mockImplementation(() => {
      throw new Error("listener broke");
    });
    reader.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(READ_INTERVAL_MS);
    expect(listOtherPcs).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
    reader.stop();
  });
});
