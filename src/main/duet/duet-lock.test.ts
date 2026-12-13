import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDuetLock } from "./duet-lock";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "duet-lock-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("createDuetLock", () => {
  it("runs inside the lock and releases it afterwards", async () => {
    const withLock = createDuetLock(dir, "linux", 200);
    let ran = 0;
    expect(await withLock("/r/app", async () => void (ran += 1))).toBe(true);
    expect(await withLock("/r/app", async () => void (ran += 1))).toBe(true);
    expect(ran).toBe(2);
  });

  it("gives up when the same repo is already locked", async () => {
    const withLock = createDuetLock(dir, "linux", 200);
    let inner: boolean | null = null;
    await withLock("/r/app", async () => {
      inner = await withLock("/r/app", async () => undefined);
    });
    expect(inner).toBe(false);
  });

  it("does not block other repos", async () => {
    const withLock = createDuetLock(dir, "linux", 200);
    let inner: boolean | null = null;
    await withLock("/r/app", async () => {
      inner = await withLock("/r/other", async () => undefined);
    });
    expect(inner).toBe(true);
  });
});
