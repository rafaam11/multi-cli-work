import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupTurns, readTurns } from "./turn-store";

const DAY = 24 * 60 * 60 * 1000;

describe("turn-store", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "turn-store-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const promptRecord = (sessionId: string) => ({
    sessionId,
    provider: "claude",
    providerConversationId: "conv-1",
    generation: "g1",
    turnKey: "t1",
    at: "2026-12-01T07:02:02.1900000Z",
    prompt: "hello",
    truncated: false
  });

  const replyRecord = (sessionId: string) => ({
    sessionId,
    provider: "claude",
    providerConversationId: "conv-1",
    generation: "g1",
    turnKey: "t1",
    at: "2026-12-01T07:02:09.123456Z",
    event: "Stop",
    message: "done",
    truncated: false
  });

  it("reads a valid prompt and reply pair", async () => {
    await fs.writeFile(path.join(dir, "s1.prompt.json"), JSON.stringify(promptRecord("s1")));
    await fs.writeFile(path.join(dir, "s1.reply.json"), JSON.stringify(replyRecord("s1")));
    const turns = await readTurns(dir, "s1");
    expect(turns.prompt).toEqual(promptRecord("s1"));
    expect(turns.reply).toEqual(replyRecord("s1"));
  });

  it("fills missing nullable keys with null and accepts a null message", async () => {
    const { turnKey: _t, generation: _g, providerConversationId: _p, ...rest } = replyRecord("s1");
    await fs.writeFile(
      path.join(dir, "s1.reply.json"),
      JSON.stringify({ ...rest, message: null })
    );
    const turns = await readTurns(dir, "s1");
    expect(turns.reply).toEqual({
      ...rest,
      message: null,
      turnKey: null,
      generation: null,
      providerConversationId: null
    });
  });

  it("treats broken JSON, a foreign sessionId or a non-string prompt as missing", async () => {
    await fs.writeFile(path.join(dir, "a.prompt.json"), "{ not json");
    expect((await readTurns(dir, "a")).prompt).toBeNull();

    await fs.writeFile(path.join(dir, "b.prompt.json"), JSON.stringify(promptRecord("other")));
    expect((await readTurns(dir, "b")).prompt).toBeNull();

    await fs.writeFile(
      path.join(dir, "c.prompt.json"),
      JSON.stringify({ ...promptRecord("c"), prompt: 5 })
    );
    expect((await readTurns(dir, "c")).prompt).toBeNull();
  });

  it("rejects an unknown provider, an unparsable at and a non-boolean truncated", async () => {
    const cases: Array<Record<string, unknown>> = [
      { provider: "opencode" },
      { at: "not a date" },
      { truncated: "no" },
      { turnKey: 3 }
    ];
    for (const patch of cases) {
      await fs.writeFile(
        path.join(dir, "d.prompt.json"),
        JSON.stringify({ ...promptRecord("d"), ...patch })
      );
      expect((await readTurns(dir, "d")).prompt).toBeNull();
    }
  });

  it("returns nulls when the directory or files do not exist", async () => {
    expect(await readTurns(path.join(dir, "missing"), "s1")).toEqual({ prompt: null, reply: null });
    expect(await readTurns(dir, "s1")).toEqual({ prompt: null, reply: null });
  });

  it("cleans only stale files of gone sessions and old temp files", async () => {
    const now = Date.now();
    const touch = async (name: string, ageMs: number) => {
      const file = path.join(dir, name);
      await fs.writeFile(file, "{}");
      const t = new Date(now - ageMs);
      await fs.utimes(file, t, t);
    };
    await touch("gone15.prompt.json", 15 * DAY);
    await touch("gone13.reply.json", 13 * DAY);
    await touch("live.prompt.json", 30 * DAY);
    await touch("x.prompt.json.1.abc.tmp", 61 * 1000);
    await touch("y.reply.json.2.def.tmp", 30 * 1000);
    await touch("notes.txt", 30 * DAY);

    await cleanupTurns(dir, new Set(["live"]), now);

    const left = (await fs.readdir(dir)).sort();
    expect(left).toEqual(
      ["gone13.reply.json", "live.prompt.json", "notes.txt", "y.reply.json.2.def.tmp"].sort()
    );
  });

  it("does not throw when the directory is missing", async () => {
    await expect(cleanupTurns(path.join(dir, "missing"), new Set(), Date.now())).resolves.toBeUndefined();
  });
});
