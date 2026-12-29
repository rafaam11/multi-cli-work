// @vitest-environment node

import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DRIVE_BASE_RETRY_MS, DriveBase, resolveDriveBase } from "./drive-base";

const yes = async () => true;

describe("resolveDriveBase", () => {
  it("uses the override before anything else, even in a dev run", async () => {
    const base = await resolveDriveBase({
      env: { MULTI_CLI_WORK_HANDOFF_DIR: " D:\\tmp\\base " },
      isPackaged: false,
      driveRoot: null,
      isDirectory: async () => false,
    });
    expect(base).toBe("D:\\tmp\\base");
  });

  it("looks under the Drive root only in a packaged run that is not isolated", async () => {
    const drive = path.join("G:", "My Drive");
    const expected = path.join(drive, "_config", "multi-cli-work");
    expect(await resolveDriveBase({ env: {}, isPackaged: true, driveRoot: drive, isDirectory: yes })).toBe(expected);
    expect(await resolveDriveBase({ env: {}, isPackaged: false, driveRoot: drive, isDirectory: yes })).toBeNull();
    expect(
      await resolveDriveBase({ env: { MULTI_CLI_WORK_USER_DATA: "x" }, isPackaged: true, driveRoot: drive, isDirectory: yes }),
    ).toBeNull();
  });

  it("gives nothing when the Drive root is unknown or not a folder", async () => {
    expect(await resolveDriveBase({ env: {}, isPackaged: true, driveRoot: null, isDirectory: yes })).toBeNull();
    expect(await resolveDriveBase({ env: {}, isPackaged: true, driveRoot: "G:\\gone", isDirectory: async () => false })).toBeNull();
  });
});

describe("DriveBase", () => {
  it("picks up a changed root on refresh", async () => {
    let drive: string | null = null;
    const base = new DriveBase({ env: {}, isPackaged: true, driveRoot: () => drive, isDirectory: yes, now: () => 0 });
    await base.refresh();
    expect(base.current()).toBeNull();
    drive = "G:\\Drive";
    await base.refresh();
    expect(base.current()).toBe(path.join("G:\\Drive", "_config", "multi-cli-work"));
  });

  it("looks again by itself while the Drive is missing, but not more often than the retry interval", async () => {
    let drive: string | null = null;
    let now = 0;
    const redetect = vi.fn(() => {
      if (now >= DRIVE_BASE_RETRY_MS) drive = "G:\\Drive";
    });
    const base = new DriveBase({ env: {}, isPackaged: true, driveRoot: () => drive, redetect, isDirectory: yes, now: () => now });
    await base.refresh();

    now = DRIVE_BASE_RETRY_MS - 1;
    expect(base.current()).toBeNull();
    expect(redetect).not.toHaveBeenCalled();

    now = DRIVE_BASE_RETRY_MS;
    expect(base.current()).toBeNull();
    await base.refresh();
    expect(redetect).toHaveBeenCalledTimes(1);
    expect(base.current()).toBe(path.join("G:\\Drive", "_config", "multi-cli-work"));
  });

  it("never retries by itself in a dev run", async () => {
    const redetect = vi.fn();
    let now = 0;
    const base = new DriveBase({ env: {}, isPackaged: false, driveRoot: () => null, redetect, isDirectory: yes, now: () => now });
    await base.refresh();
    now = DRIVE_BASE_RETRY_MS * 10;
    expect(base.current()).toBeNull();
    expect(redetect).not.toHaveBeenCalled();
  });

  it("keeps the last base when resolving throws", async () => {
    let fail = false;
    const log = vi.fn();
    const base = new DriveBase({
      env: {},
      isPackaged: true,
      driveRoot: () => "G:\\Drive",
      isDirectory: async () => {
        if (fail) throw new Error("io");
        return true;
      },
      now: () => 0,
      log,
    });
    await base.refresh();
    const first = base.current();
    fail = true;
    await base.refresh();
    expect(base.current()).toBe(first);
    expect(log).toHaveBeenCalled();
  });
});
