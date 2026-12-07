// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionMarksStore } from "./session-marks";

const dirs: string[] = [];
function fakeNow() {
  let minute = 0;
  return () => new Date(Date.UTC(2026, 11, 7, 9, minute++, 0)).toISOString();
}
const stamp = (minute: number) => new Date(Date.UTC(2026, 11, 7, 9, minute, 0)).toISOString();
async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-marks-"));
  dirs.push(dir);
  const file = path.join(dir, "session-marks.json");
  return { file, store: new SessionMarksStore(file, fakeNow()) };
}
const readFile = async (file: string) => JSON.parse(await fs.readFile(file, "utf8"));
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))); });

describe("SessionMarksStore", () => {
  it("writes marks in the agreed shape and reads them back after a restart", async () => {
    const { store, file } = await setup();
    await store.set("a", "continue");
    await store.set("b", "done");
    await store.set("b", null);
    expect(await readFile(file)).toEqual({ schemaVersion: 1, updatedAt: stamp(2), marks: { a: "continue" } });
    expect(await new SessionMarksStore(file).load(new Set(["a"]))).toEqual({ a: "continue" });
  });
  it("drops marks of sessions that no longer exist and saves the pruned file", async () => {
    const { store, file } = await setup();
    await store.set("a", "continue");
    await store.set("gone", "done");
    expect(await store.load(new Set(["a"]))).toEqual({ a: "continue" });
    expect((await readFile(file)).marks).toEqual({ a: "continue" });
  });
  it("returns only known marks and leaves the file untouched when told not to prune", async () => {
    const { store, file } = await setup();
    await store.set("a", "continue");
    await store.set("newer", "done");
    const before = await fs.readFile(file, "utf8");
    expect(await store.load(new Set(["a"]), { prune: false })).toEqual({ a: "continue" });
    expect(await fs.readFile(file, "utf8")).toBe(before);
  });
  it("does not rewrite the file when there is nothing to prune", async () => {
    const { store, file } = await setup();
    await store.set("a", "continue");
    await store.load(new Set(["a"]));
    expect((await readFile(file)).updatedAt).toBe(stamp(0));
  });
  it("loads nothing from a missing file without creating it", async () => {
    const { store, file } = await setup();
    expect(await store.load(new Set(["a"]))).toEqual({});
    await expect(fs.access(file)).rejects.toThrow();
  });
  it("serializes overlapping writes", async () => {
    const { store } = await setup();
    await Promise.all([store.set("a", "continue"), store.set("b", "done"), store.set("c", "continue")]);
    expect(await store.load(new Set(["a", "b", "c"]))).toEqual({ a: "continue", b: "done", c: "continue" });
  });
  it("falls back to the backup read-only and refuses to overwrite a damaged file", async () => {
    const { store, file } = await setup();
    await store.set("a", "continue");
    await store.set("b", "done");
    await fs.writeFile(file, "broken");
    expect(await store.load(new Set(["a", "b"]))).toEqual({ a: "continue" });
    await expect(store.set("c", "done")).rejects.toThrow();
    expect(await fs.readFile(file, "utf8")).toBe("broken");
  });
  it("skips values it does not know and refuses another schema", async () => {
    const { store, file } = await setup();
    await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, updatedAt: "x", marks: { a: "continue", b: "later" } }));
    expect(await store.load(new Set(["a", "b"]))).toEqual({ a: "continue" });
    await fs.writeFile(file, JSON.stringify({ schemaVersion: 2, updatedAt: "x", marks: {} }));
    await fs.rm(`${file}.bak`, { force: true });
    await expect(store.load(new Set(["a"]))).rejects.toThrow();
  });
});
