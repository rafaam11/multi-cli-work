import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PcClaim } from "../../shared/cross-pc-types";
import { ClaimStore } from "./claim-store";
import { DriveStore } from "./drive-store";

const NOW = Date.parse("2026-12-07T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function claim(sourceSessionId: string, claimedAtMs: number, sourceHostId = "office"): PcClaim {
  return {
    sourceHostId,
    sourceSessionId,
    claimedAt: new Date(claimedAtMs).toISOString(),
    sourceLastActivityAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("ClaimStore", () => {
  let base: string;
  let drive: DriveStore;
  let log: ReturnType<typeof vi.fn>;
  let claims: ClaimStore;
  beforeEach(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), "claim-store-"));
    drive = new DriveStore({ base, hostId: "home" });
    log = vi.fn();
    claims = new ClaimStore({ now: () => NOW, log });
  });
  afterEach(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  async function written(): Promise<unknown> {
    return JSON.parse(await fs.readFile(path.join(base, "pcs", "home", "claims.json"), "utf8"));
  }

  async function seed(list: PcClaim[]): Promise<void> {
    await drive.write(
      "claims.json",
      JSON.stringify({ format: "multi-cli-work-claims", version: 1, hostId: "home", writtenAt: "x", claims: list }),
    );
  }

  it("writes claims.json in its own folder with ids and times only", async () => {
    expect(await claims.record({ store: drive, hostId: "home" }, claim("s-1", NOW))).toBe(true);
    expect(await written()).toEqual({
      format: "multi-cli-work-claims",
      version: 1,
      hostId: "home",
      writtenAt: "2026-12-07T12:00:00.000Z",
      claims: [
        {
          sourceHostId: "office",
          sourceSessionId: "s-1",
          claimedAt: "2026-12-07T12:00:00.000Z",
          sourceLastActivityAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
  });

  it("keeps only the newest claim per source session, newest first", async () => {
    await seed([claim("s-1", NOW - 2 * DAY), claim("s-2", NOW - DAY), claim("s-1", NOW - 3 * DAY, "laptop")]);
    await claims.record({ store: drive, hostId: "home" }, claim("s-1", NOW));
    const file = (await written()) as { claims: PcClaim[] };
    expect(file.claims.map((c) => [c.sourceHostId, c.sourceSessionId, c.claimedAt])).toEqual([
      ["office", "s-1", "2026-12-07T12:00:00.000Z"],
      ["office", "s-2", "2026-12-06T12:00:00.000Z"],
      ["laptop", "s-1", "2026-12-04T12:00:00.000Z"],
    ]);
  });

  it("drops claims older than 30 days", async () => {
    await seed([claim("old", NOW - 31 * DAY), claim("edge", NOW - 30 * DAY), { ...claim("bad", NOW), claimedAt: "not a date" }]);
    await claims.record({ store: drive, hostId: "home" }, claim("s-1", NOW));
    const file = (await written()) as { claims: PcClaim[] };
    expect(file.claims.map((c) => c.sourceSessionId)).toEqual(["s-1", "edge"]);
  });

  it("keeps at most 200 claims, dropping the oldest", async () => {
    await seed(Array.from({ length: 200 }, (_, i) => claim(`s-${i}`, NOW - (i + 1) * 60_000)));
    await claims.record({ store: drive, hostId: "home" }, claim("new", NOW));
    const file = (await written()) as { claims: PcClaim[] };
    expect(file.claims).toHaveLength(200);
    expect(file.claims[0].sourceSessionId).toBe("new");
    expect(file.claims[199].sourceSessionId).toBe("s-198");
  });

  it("starts again from an empty list when the file is broken", async () => {
    await fs.mkdir(path.join(base, "pcs", "home"), { recursive: true });
    await fs.writeFile(path.join(base, "pcs", "home", "claims.json"), "{broken");
    expect(await claims.record({ store: drive, hostId: "home" }, claim("s-1", NOW))).toBe(true);
    const file = (await written()) as { claims: PcClaim[] };
    expect(file.claims.map((c) => c.sourceSessionId)).toEqual(["s-1"]);
  });

  it("keeps both of two claims recorded at once", async () => {
    const target = { store: drive, hostId: "home" };
    await Promise.all([claims.record(target, claim("s-1", NOW - 1_000)), claims.record(target, claim("s-2", NOW))]);
    const file = (await written()) as { claims: PcClaim[] };
    expect(file.claims.map((c) => c.sourceSessionId)).toEqual(["s-2", "s-1"]);
  });

  it("logs a failed write and resolves false", async () => {
    const failing = {
      readOwnClaims: async () => [],
      write: async () => {
        throw new Error("drive offline");
      },
    };
    expect(await claims.record({ store: failing, hostId: "home" }, claim("s-1", NOW))).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    // the chain survives a failure
    expect(await claims.record({ store: drive, hostId: "home" }, claim("s-2", NOW))).toBe(true);
  });
});
