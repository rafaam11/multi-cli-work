import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PcHandoffFile, PcSnapshot } from "../../shared/cross-pc-types";
import { DriveStore, type PcStamp } from "./drive-store";

function session(id: string) {
  return {
    sessionId: id,
    kind: "terminal",
    provider: null,
    label: "l",
    status: "idle",
    lastActivityAt: "2026-12-01T00:00:00Z",
    closedAt: null,
    project: { name: "p", path: "/p", pathKind: "absolute" },
    workProject: null,
    git: null,
    lastPrompt: null,
    lastReplyAt: null,
  };
}

function snapshot(hostId: string, sessionIds: string[] = ["s-1"]): PcSnapshot {
  return {
    format: "multi-cli-work-pc",
    version: 1,
    hostId,
    pcName: hostId,
    appVersion: "1.0.0",
    online: true,
    writtenAt: "2026-12-01T00:00:00Z",
    sessions: sessionIds.map(session),
  } as unknown as PcSnapshot;
}

function handoff(hostId: string, sessionId: string): PcHandoffFile {
  return {
    format: "multi-cli-work-handoff",
    version: 1,
    hostId,
    pcName: hostId,
    writtenAt: "2026-12-01T00:00:00Z",
    session: session(sessionId),
    lastPrompt: null,
    lastReply: null,
    replyMatchesPrompt: false,
    git: null,
    authored: null,
  } as unknown as PcHandoffFile;
}

describe("DriveStore", () => {
  let base: string;
  let store: DriveStore;
  let log: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), "drive-store-"));
    log = vi.fn();
    store = new DriveStore({ base, hostId: "me", log });
  });
  afterEach(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  async function putOther(hostId: string, content: unknown): Promise<string> {
    const dir = path.join(base, "pcs", hostId);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, "pc.json");
    await fs.writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
    return file;
  }

  it("writes pc.json and handoffs atomically", async () => {
    await store.write("pc.json", "A");
    await store.write("handoffs/s-1.json", "B");
    expect(await fs.readFile(path.join(store.ownDir, "pc.json"), "utf8")).toBe("A");
    expect(await fs.readFile(path.join(store.ownDir, "handoffs", "s-1.json"), "utf8")).toBe("B");
    const names = [
      ...(await fs.readdir(store.ownDir)),
      ...(await fs.readdir(path.join(store.ownDir, "handoffs"))),
    ];
    expect(names.filter((n) => n.endsWith(".tmp"))).toEqual([]);
    await store.remove("handoffs/s-1.json");
    await store.remove("handoffs/s-1.json");
    expect(await fs.readdir(path.join(store.ownDir, "handoffs"))).toEqual([]);
  });

  it("refuses paths outside the own folder", async () => {
    await expect(store.write("../x/pc.json", "x")).rejects.toThrow();
    await expect(store.write("handoffs/../../pc.json", "x")).rejects.toThrow();
    await expect(store.write("handoffs/a b.json", "x")).rejects.toThrow();
    await expect(store.remove("../x/pc.json")).rejects.toThrow();
  });

  it.each(["..", ".", "a b", "", "x".repeat(65)])("refuses the host id %j", (hostId) => {
    expect(() => new DriveStore({ base, hostId })).toThrow();
  });

  it("lists own handoff ids", async () => {
    expect(await store.listOwnHandoffIds()).toEqual([]);
    const dir = path.join(store.ownDir, "handoffs");
    await fs.mkdir(dir, { recursive: true });
    for (const n of ["s-1.json", "s-2.json", "x.tmp", "note.txt"]) {
      await fs.writeFile(path.join(dir, n), "{}");
    }
    expect((await store.listOwnHandoffIds()).sort()).toEqual(["s-1", "s-2"]);
  });

  it("cleans only tmp files older than a minute", async () => {
    await expect(store.cleanupTmp()).resolves.toBeUndefined();
    const dir = path.join(store.ownDir, "handoffs");
    await fs.mkdir(dir, { recursive: true });
    const oldTmp = path.join(dir, "old.tmp");
    const newTmp = path.join(dir, "new.tmp");
    const rootOld = path.join(store.ownDir, "root.tmp");
    for (const f of [oldTmp, newTmp, rootOld]) await fs.writeFile(f, "x");
    const past = new Date(Date.now() - 120_000);
    await fs.utimes(oldTmp, past, past);
    await fs.utimes(rootOld, past, past);
    await store.cleanupTmp();
    expect(await fs.readdir(dir)).toEqual(["new.tmp"]);
    expect(await fs.readdir(store.ownDir)).toEqual(["handoffs"]);
  });

  it("reads other PCs and skips bad ones", async () => {
    await store.write("pc.json", JSON.stringify(snapshot("me")));
    await putOther("good", snapshot("good", ["s-1", "bad id!"]));
    await putOther("bad name!", snapshot("bad name!"));
    await fs.mkdir(path.join(base, "pcs", "empty"), { recursive: true });
    await putOther("broken", "{not json");
    await putOther("v2", { ...snapshot("v2"), version: 2 });
    await putOther("v0", { ...snapshot("v0"), version: 0 });
    await putOther("mismatch", snapshot("other"));
    await putOther("fmt", { ...snapshot("fmt"), format: "nope" });

    const res = await store.listOtherPcs(new Map());
    const by = new Map(res.map((r) => [r.hostId, r]));
    expect([...by.keys()].sort()).toEqual(["broken", "fmt", "good", "mismatch", "v0", "v2"]);
    const good = by.get("good");
    expect(good?.status).toBe("read");
    if (good?.status === "read") {
      expect(good.snapshot.sessions.map((s) => s.sessionId)).toEqual(["s-1"]);
      expect(good.stamp.size).toBeGreaterThan(0);
    }
    expect(by.get("broken")?.status).toBe("broken");
    expect(by.get("v2")?.status).toBe("skip");
    expect(by.get("v0")?.status).toBe("skip");
    expect(by.get("mismatch")?.status).toBe("skip");
    expect(by.get("fmt")?.status).toBe("skip");
    expect(by.get("broken")?.stamp.size).toBeGreaterThan(0);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("does not reread an unchanged pc.json", async () => {
    const file = await putOther("peer", snapshot("peer"));
    const fixed = new Date(Date.now() - 300_000); // whole-millisecond mtime survives utimes exactly
    await fs.utimes(file, fixed, fixed);
    const first = await store.listOtherPcs(new Map());
    const stamp: PcStamp = first[0].stamp;
    await fs.writeFile(file, JSON.stringify(snapshot("peer")).replace("peer", "pxxr"));
    await fs.utimes(file, fixed, fixed);
    const again = await store.listOtherPcs(new Map([["peer", stamp]]));
    expect(again).toEqual([{ hostId: "peer", status: "unchanged", stamp }]);
  });

  it("treats a missing pcs folder as empty but a missing base as an error", async () => {
    expect(await store.listOtherPcs(new Map())).toEqual([]);
    const gone = new DriveStore({ base: path.join(base, "nope"), hostId: "me" });
    await expect(gone.listOtherPcs(new Map())).rejects.toThrow();
  });

  it("reads a handoff only when it matches", async () => {
    const dir = path.join(base, "pcs", "peer", "handoffs");
    await fs.mkdir(dir, { recursive: true });
    const put = (name: string, v: unknown) =>
      fs.writeFile(path.join(dir, name), typeof v === "string" ? v : JSON.stringify(v));
    await put("s-1.json", handoff("peer", "s-1"));
    await put("broken.json", "{oops");
    await put("host.json", handoff("zzz", "host"));
    await put("sess.json", handoff("peer", "different"));
    expect(await store.readHandoff("peer", "s-1")).toEqual(handoff("peer", "s-1"));
    expect(await store.readHandoff("peer", "missing")).toBeNull();
    expect(await store.readHandoff("peer", "broken")).toBeNull();
    expect(await store.readHandoff("peer", "host")).toBeNull();
    expect(await store.readHandoff("peer", "sess")).toBeNull();
    expect(await store.readHandoff("../peer", "s-1")).toBeNull();
    expect(await store.readHandoff("peer", "a/b")).toBeNull();
  });

  it("clears only its own folder", async () => {
    await store.write("pc.json", "A");
    const other = await putOther("peer", snapshot("peer"));
    const past = new Date(Date.now() - 500_000);
    await fs.utimes(other, past, past);
    const before = (await fs.stat(other)).mtimeMs;
    await store.clearOwn();
    await expect(fs.stat(store.ownDir)).rejects.toThrow();
    expect((await fs.stat(other)).mtimeMs).toBe(before);
  });
});
