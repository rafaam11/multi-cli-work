import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFileAtomic } from "./atomic-write";

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe("writeFileAtomic", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "atomic-write-"));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("writes the file and leaves no tmp", async () => {
    const target = path.join(dir, "a.json");
    await writeFileAtomic(target, "hello");
    expect(await fs.readFile(target, "utf8")).toBe("hello");
    expect((await fs.readdir(dir)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("retries rename on EPERM and succeeds", async () => {
    const target = path.join(dir, "a.json");
    const realRename = fs.rename.bind(fs);
    let calls = 0;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      calls += 1;
      if (calls <= 2) throw errno("EPERM");
      return realRename(from, to);
    });
    const sleep = vi.fn(async () => {});
    await writeFileAtomic(target, "ok", { retry: true, sleep });
    expect(sleep.mock.calls).toEqual([[50], [50]]);
    expect(await fs.readFile(target, "utf8")).toBe("ok");
  });

  it("gives up after six attempts and leaves no tmp", async () => {
    const target = path.join(dir, "a.json");
    const rename = vi.spyOn(fs, "rename").mockRejectedValue(errno("EPERM"));
    const sleep = vi.fn(async () => {});
    await expect(writeFileAtomic(target, "x", { retry: true, sleep })).rejects.toThrow("EPERM");
    expect(rename).toHaveBeenCalledTimes(6);
    expect(sleep).toHaveBeenCalledTimes(5);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("does not retry without the option", async () => {
    const target = path.join(dir, "a.json");
    const rename = vi.spyOn(fs, "rename").mockRejectedValue(errno("EPERM"));
    await expect(writeFileAtomic(target, "x")).rejects.toThrow("EPERM");
    expect(rename).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("does not retry other error codes", async () => {
    const target = path.join(dir, "a.json");
    const rename = vi.spyOn(fs, "rename").mockRejectedValue(errno("ENOENT"));
    await expect(writeFileAtomic(target, "x", { retry: true, sleep: async () => {} })).rejects.toThrow("ENOENT");
    expect(rename).toHaveBeenCalledTimes(1);
  });
});
