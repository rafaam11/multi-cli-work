import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveMailbox } from "./mailbox-path";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-mailbox-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const MAIL = "2026-12-14-muse-to-duet-x.md";
async function folder(...parts: string[]): Promise<string> {
  const target = path.join(root, ...parts);
  await fs.mkdir(target, { recursive: true });
  return target;
}

describe("resolveMailbox", () => {
  it("takes the environment variable before the setting, and the setting before the search", async () => {
    const env = await folder("env");
    const configured = await folder("configured");
    await folder("drive", "_config", "Handoff");
    const driveRoot = path.join(root, "drive");
    const base = { isPackaged: true, configured, driveRoot };
    await expect(resolveMailbox({ ...base, env: { MULTI_CLI_WORK_ASSISTANT_MAILBOX: env } })).resolves.toBe(env);
    await expect(resolveMailbox({ ...base, env: {} })).resolves.toBe(configured);
    await expect(resolveMailbox({ ...base, env: {}, configured: null })).resolves.toBe(path.join(driveRoot, "_config", "Handoff"));
  });

  it("reports a configured folder that is gone as missing instead of searching elsewhere", async () => {
    await folder("drive", "Handoff");
    await expect(
      resolveMailbox({ env: {}, isPackaged: true, configured: path.join(root, "gone"), driveRoot: path.join(root, "drive") }),
    ).resolves.toBeNull();
  });

  it("never searches the real Drive from a development or isolated run", async () => {
    await folder("drive", "Handoff");
    const driveRoot = path.join(root, "drive");
    await expect(resolveMailbox({ env: {}, isPackaged: false, configured: null, driveRoot })).resolves.toBeNull();
    await expect(
      resolveMailbox({ env: { MULTI_CLI_WORK_USER_DATA: root }, isPackaged: true, configured: null, driveRoot }),
    ).resolves.toBeNull();
  });

  it("finds the folder behind a Drive shortcut, which sits next to the Drive root", async () => {
    await folder("drive");
    const target = await folder(".shortcut-targets-by-id", "abc", "Handoff");
    await folder(".shortcut-targets-by-id", "def", "Photos");
    await expect(
      resolveMailbox({ env: {}, isPackaged: true, configured: null, driveRoot: path.join(root, "drive") }),
    ).resolves.toBe(target);
  });

  it("prefers a Handoff folder that holds mail over an empty one", async () => {
    await folder("drive", "Handoff");
    const target = await folder(".shortcut-targets-by-id", "abc", "Handoff");
    await fs.writeFile(path.join(target, MAIL), "");
    await expect(
      resolveMailbox({ env: {}, isPackaged: true, configured: null, driveRoot: path.join(root, "drive") }),
    ).resolves.toBe(target);
  });

  it("is missing without a Drive", async () => {
    await expect(resolveMailbox({ env: {}, isPackaged: true, configured: null, driveRoot: null })).resolves.toBeNull();
    await expect(resolveMailbox({ env: {}, isPackaged: true, configured: null, driveRoot: path.join(root, "nope") })).resolves.toBeNull();
  });
});
