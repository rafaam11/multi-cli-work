import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PcHandoffFile, PcSnapshot } from "../../shared/cross-pc-types";
import type { LocalHandoffSnapshot, LocalSessionRecord } from "../../shared/handoff-types";
import { DrivePublisher, type DrivePublisherOptions, type PublishTarget } from "./drive-publisher";
import { buildPcSnapshot } from "./pc-snapshot";


const realSetTimeout = globalThis.setTimeout;

/** Polls a condition on the real clock (the fake clock must not move); bounded at ~5 s. */
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 1_000 && !condition(); i += 1) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 5));
  }
  expect(condition()).toBe(true);
}

const TARGET: PublishTarget = { base: "D:\\drive\\mcw", hostId: "me" };

function snapshotOf(online: boolean, writtenAt: string, ids: string[]): PcSnapshot {
  return {
    format: "multi-cli-work-pc",
    version: 1,
    hostId: "me",
    pcName: "me",
    appVersion: "1.0.0",
    online,
    writtenAt,
    sessions: ids.map((id) => ({ sessionId: id })),
  } as unknown as PcSnapshot;
}

function handoffOf(id: string, writtenAt: string): PcHandoffFile {
  return {
    format: "multi-cli-work-handoff",
    version: 1,
    hostId: "me",
    pcName: "me",
    writtenAt,
    session: { sessionId: id },
    lastPrompt: null,
    lastReply: null,
    replyMatchesPrompt: false,
    git: null,
    authored: null,
  } as unknown as PcHandoffFile;
}

class MemoryStore {
  files = new Map<string, string>();
  calls: { op: "write" | "remove"; rel: string }[] = [];
  failWith: Error | null = null;
  gate: Promise<void> | null = null;
  openGate: () => void = () => undefined;

  hangWrites(): void {
    this.gate = new Promise<void>((resolve) => {
      this.openGate = resolve;
    });
  }

  async write(rel: string, text: string): Promise<void> {
    if (this.failWith) throw this.failWith;
    if (this.gate) await this.gate;
    this.calls.push({ op: "write", rel });
    this.files.set(rel, text);
  }
  async remove(rel: string): Promise<void> {
    this.calls.push({ op: "remove", rel });
    this.files.delete(rel);
  }
  async listOwnHandoffIds(): Promise<string[]> {
    return [...this.files.keys()]
      .filter((k) => k.startsWith("handoffs/"))
      .map((k) => k.slice("handoffs/".length, -".json".length));
  }
  async cleanupTmp(): Promise<void> {}

  writes(rel?: string): string[] {
    return this.calls.filter((c) => c.op === "write" && (!rel || c.rel === rel)).map((c) => c.rel);
  }
  pc(): PcSnapshot {
    return JSON.parse(this.files.get("pc.json") as string) as PcSnapshot;
  }
}

describe("DrivePublisher", () => {
  let dir: string;
  let publishedPath: string;
  let store: MemoryStore;
  let ids: string[];
  let useWrittenAt: boolean;
  let build: ReturnType<typeof vi.fn>;
  let onStateChange: ReturnType<typeof vi.fn>;
  let publishers: DrivePublisher[];

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "drive-publisher-"));
    publishedPath = path.join(dir, "handoff", "published.json");
    store = new MemoryStore();
    ids = ["s-1", "s-2"];
    useWrittenAt = false;
    publishers = [];
    onStateChange = vi.fn();
    build = vi.fn(async (online: boolean, writtenAt: string) => {
      const at = useWrittenAt ? writtenAt : "fixed";
      return { snapshot: snapshotOf(online, at, ids), handoffs: ids.map((id) => handoffOf(id, at)) };
    });
  });
  afterEach(async () => {
    store.openGate();
    await Promise.all(publishers.map((p) => p.stop({ timeoutMs: 60_000 })));
    vi.useRealTimers();
    await fs.rm(dir, { recursive: true, force: true });
  });

  function make(overrides: Partial<DrivePublisherOptions> = {}): DrivePublisher {
    const publisher = new DrivePublisher({
      target: () => TARGET,
      build: (online, writtenAt) => build(online, writtenAt),
      store: () => store,
      publishedPath,
      onStateChange: () => onStateChange(),
      ...overrides,
    });
    publishers.push(publisher);
    return publisher;
  }

  /** Moves the fake clock, then waits for any run it started (real published.json I/O). */
  async function advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    for (const p of publishers) await p.idle();
  }

  it("batches triggers for five seconds", async () => {
    const pub = make();
    pub.start(true);
    await advance(400);
    pub.notify();
    await advance(400);
    pub.notify();
    await advance(4_199);
    expect(build).toHaveBeenCalledTimes(0);
    await advance(1);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("keeps fifteen seconds between run starts", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    expect(build).toHaveBeenCalledTimes(1);
    await advance(1_000);
    pub.notify();
    await advance(5_000);
    expect(build).toHaveBeenCalledTimes(1);
    await advance(8_999);
    expect(build).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("runs once more when triggered during a run", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    build.mockImplementation(async (online: boolean) => {
      if (first) {
        first = false;
        await gate;
      }
      return { snapshot: snapshotOf(online, "fixed", ids), handoffs: ids.map((id) => handoffOf(id, "fixed")) };
    });
    const pub = make();
    pub.start(true);
    await vi.advanceTimersByTimeAsync(5_000);
    await until(() => build.mock.calls.length === 1);
    pub.notify();
    pub.notify();
    release();
    await pub.idle();
    expect(build).toHaveBeenCalledTimes(1);
    await advance(15_000);
    expect(build).toHaveBeenCalledTimes(2);
    await advance(30_000);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("skips unchanged handoffs and pc.json", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    expect(store.writes()).toHaveLength(3);
    pub.notify();
    await advance(15_000);
    expect(build).toHaveBeenCalledTimes(2);
    expect(store.writes()).toHaveLength(3);
    expect(pub.state().lastError).toBeNull();
  });

  it("ignores a writtenAt-only change", async () => {
    useWrittenAt = true;
    const pub = make();
    pub.start(true);
    await advance(5_000);
    const firstAt = store.pc().writtenAt;
    pub.notify();
    await advance(15_000);
    expect(build).toHaveBeenCalledTimes(2);
    expect(store.writes()).toHaveLength(3);
    expect(store.pc().writtenAt).toBe(firstAt);
  });

  it("ignores a P1 updatedAt-only change", async () => {
    const record = (updatedAt: string): LocalSessionRecord => ({
      sessionId: "s-1",
      kind: "terminal",
      provider: null,
      label: "l",
      status: "idle",
      cwd: "C:\\work\\p",
      projectId: null,
      providerConversationId: null,
      lastPrompt: { text: "hello", at: "2026-12-01T00:00:00Z", turnKey: null, truncated: false },
      lastReply: null,
      replyMatchesPrompt: false,
      git: null,
      updatedAt,
      closedAt: null,
    });
    let updatedAt = "2026-12-01T00:00:01Z";
    build.mockImplementation(async (online: boolean, writtenAt: string) =>
      buildPcSnapshot({
        local: {
          format: "multi-cli-work-local-handoff",
          version: 1,
          writtenAt: null,
          sessions: [record(updatedAt)],
        } as LocalHandoffSnapshot,
        hostId: "me",
        pcName: "me",
        appVersion: "1.0.0",
        online,
        writtenAt,
        roots: { dev: null, data: null, work: null, drive: null, home: null },
        projects: {},
        workProjects: {},
      }),
    );
    useWrittenAt = true;
    const pub = make();
    pub.start(true);
    await advance(5_000);
    expect(store.writes()).toEqual(["handoffs/s-1.json", "pc.json"]);
    updatedAt = "2026-12-01T00:30:00Z";
    pub.notify();
    await advance(15_000);
    expect(build).toHaveBeenCalledTimes(2);
    expect(store.writes()).toHaveLength(2);
  });

  it("writes handoffs before pc.json", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    expect(store.writes()).toEqual(["handoffs/s-1.json", "handoffs/s-2.json", "pc.json"]);
  });

  it("removes handoffs that left local", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    ids = ["s-1"];
    pub.notify();
    await advance(15_000);
    expect(store.calls.filter((c) => c.op === "remove")).toEqual([
      { op: "remove", rel: "handoffs/s-2.json" },
    ]);
    expect(store.files.has("handoffs/s-2.json")).toBe(false);
  });

  it("rewrites pc.json every ten minutes", async () => {
    useWrittenAt = true;
    const pub = make();
    pub.start(true);
    await advance(5_000);
    const firstAt = store.pc().writtenAt;
    await advance(600_000);
    expect(store.writes("pc.json")).toHaveLength(2);
    expect(store.writes()).toHaveLength(4);
    expect(store.pc().writtenAt).not.toBe(firstAt);
  });

  it("counts the heartbeat from the last pc.json write, not the last run (R40)", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    expect(store.writes("pc.json")).toHaveLength(1);
    await advance(590_000);
    pub.notify();
    await advance(5_000);
    expect(build).toHaveBeenCalledTimes(2);
    expect(store.writes("pc.json")).toHaveLength(1);
    await advance(5_000);
    expect(store.writes("pc.json")).toHaveLength(2);
  });

  it("waits a full interval after a heartbeat run that could not write pc.json", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    store.failWith = new Error("EPERM");
    await advance(600_000);
    expect(build).toHaveBeenCalledTimes(2);
    expect(pub.state().lastError).toContain("EPERM");
    await advance(599_999);
    expect(build).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(build).toHaveBeenCalledTimes(3);
  });

  it("retries a locked published.json rename (R42)", async () => {
    const realRename = fs.rename.bind(fs);
    let failed = false;
    const rename = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (!failed && String(to) === publishedPath) {
        failed = true;
        throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
      }
      return realRename(from, to);
    });
    try {
      const pub = make();
      pub.start(true);
      await vi.advanceTimersByTimeAsync(5_000);
      await until(() => failed);
      await advance(50);
      expect(pub.state().lastError).toBeNull();
      expect(pub.state().lastPublishedAt).not.toBeNull();
      const saved = JSON.parse(await fs.readFile(publishedPath, "utf8")) as { pcHash: string };
      expect(saved.pcHash).not.toBe("");
    } finally {
      rename.mockRestore();
    }
  });


  it.each([
    ["base", { base: "X:\\old", hostId: "me" }],
    ["hostId", { base: "D:\\drive\\mcw", hostId: "other" }],
  ])("drops a cache made for another %s", async (_name, stale) => {
    const first = make();
    first.start(true);
    await advance(5_000);
    await first.stop({ timeoutMs: 1_000 });
    const saved = JSON.parse(await fs.readFile(publishedPath, "utf8")) as Record<string, unknown>;
    await fs.writeFile(publishedPath, JSON.stringify({ ...saved, ...stale }));
    store.calls = [];
    const second = make();
    second.start(true);
    await advance(5_000);
    expect(store.writes()).toEqual(["handoffs/s-1.json", "handoffs/s-2.json", "pc.json"]);
  });

  it("rewrites handoffs that vanished from Drive", async () => {
    const first = make();
    first.start(true);
    await advance(5_000);
    await first.stop({ timeoutMs: 1_000 });
    store.files.delete("handoffs/s-1.json");
    store.calls = [];
    const second = make();
    second.start(true);
    await advance(5_000);
    expect(store.writes("handoffs/s-1.json")).toHaveLength(1);
    expect(store.writes("handoffs/s-2.json")).toHaveLength(0);
  });

  it("writes online:false once when disabled after publishing", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    await pub.setEnabled(false);
    expect(store.writes("pc.json")).toHaveLength(2);
    expect(store.pc().online).toBe(false);
    await pub.setEnabled(false);
    expect(store.writes("pc.json")).toHaveLength(2);
    await advance(700_000);
    expect(build).toHaveBeenCalledTimes(1);

    const idle = make();
    await idle.setEnabled(false);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("rewrites only the last pc.json when disabled, never new session content (R41)", async () => {
    useWrittenAt = true;
    const pub = make();
    pub.start(true);
    await advance(5_000);
    const published = store.pc();
    ids = ["s-1", "s-3"];
    pub.notify();
    await advance(1_000);
    store.calls = [];
    build.mockClear();
    await pub.setEnabled(false);
    expect(build).not.toHaveBeenCalled();
    expect(store.calls).toEqual([{ op: "write", rel: "pc.json" }]);
    const { online, writtenAt, ...rest } = store.pc();
    const { online: _online, writtenAt: publishedAt, ...publishedRest } = published;
    expect(online).toBe(false);
    expect(writtenAt).toBe(new Date().toISOString());
    expect(writtenAt).not.toBe(publishedAt);
    expect(rest).toEqual(publishedRest);
  });

  it("writes nothing on disable when the target changed since the last pc.json", async () => {
    let target: PublishTarget = TARGET;
    const pub = make({ target: () => target });
    pub.start(true);
    await advance(5_000);
    target = { base: "E:\\other\\mcw", hostId: "me" };
    store.calls = [];
    build.mockClear();
    await pub.setEnabled(false);
    expect(store.calls).toEqual([]);
    expect(build).not.toHaveBeenCalled();
    expect(store.pc().online).toBe(true);
  });

  it("writes online:false once for concurrent disables", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    store.calls = [];
    await Promise.all([pub.setEnabled(false), pub.setEnabled(false)]);
    expect(store.writes("pc.json")).toHaveLength(1);
    expect(store.pc().online).toBe(false);
  });

  it("skips online:false when re-enabled while the disable waits for a run", async () => {
    const pub = make();
    pub.start(true);
    store.hangWrites();
    await vi.advanceTimersByTimeAsync(5_000);
    await until(() => build.mock.calls.length === 1);
    const disabling = pub.setEnabled(false);
    await pub.setEnabled(true);
    store.openGate();
    await disabling;
    await pub.idle();
    expect(store.writes("pc.json")).toHaveLength(1);
    expect(store.pc().online).toBe(true);
  });

  it("writes nothing from a disable still waiting for a run when stop begins", async () => {
    const pub = make();
    pub.start(true);
    store.hangWrites();
    await vi.advanceTimersByTimeAsync(5_000);
    await until(() => build.mock.calls.length === 1);
    const disabling = pub.setEnabled(false);
    const stopping = pub.stop({ timeoutMs: 60_000 });
    store.openGate();
    await Promise.all([disabling, stopping]);
    await pub.idle();
    expect(build).toHaveBeenCalledTimes(1);
    expect(store.writes("pc.json")).toHaveLength(1);
    expect(store.pc().online).toBe(true);
  });

  it("idle waits for the online:false write of a disable", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    store.hangWrites();
    const disabling = pub.setEnabled(false);
    let idle = false;
    const waiting = pub.idle().then(() => {
      idle = true;
    });
    await new Promise<void>((resolve) => realSetTimeout(resolve, 20));
    expect(idle).toBe(false);
    store.openGate();
    await Promise.all([disabling, waiting]);
    expect(store.pc().online).toBe(false);
  });

  it("writes online:true again when re-enabled", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    await pub.setEnabled(false);
    expect(store.pc().online).toBe(false);
    await pub.setEnabled(true);
    await advance(15_000);
    expect(store.pc().online).toBe(true);
  });

  it("stops with online:false within the timeout", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    await pub.stop({ timeoutMs: 3_000 });
    expect(store.pc().online).toBe(false);
    await advance(700_000);
    expect(build).toHaveBeenCalledTimes(2);

    store.hangWrites();
    const hung = make();
    hung.start(true);
    let done = false;
    await vi.advanceTimersByTimeAsync(20_000);
    const stopping = hung.stop({ timeoutMs: 3_000 }).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    expect(done).toBe(true);
  });

  it("starts one final write for repeated stop calls", async () => {
    const pub = make();
    pub.start(true);
    await advance(5_000);
    await Promise.all([pub.stop({ timeoutMs: 3_000 }), pub.stop({ timeoutMs: 3_000 })]);
    await pub.stop({ timeoutMs: 3_000 });
    expect(build).toHaveBeenCalledTimes(2);
    expect(store.writes("pc.json")).toHaveLength(2);
    expect(store.pc().online).toBe(false);
  });

  it("reports write failures without throwing", async () => {
    store.failWith = new Error("EPERM");
    const pub = make();
    pub.start(true);
    await advance(5_000);
    expect(pub.state().lastError).toContain("EPERM");
    expect(pub.state().lastPublishedAt).toBeNull();
    expect(onStateChange).toHaveBeenCalled();
    await expect(fs.stat(publishedPath)).rejects.toThrow();

    store.failWith = null;
    pub.notify();
    await advance(15_000);
    expect(pub.state().lastError).toBeNull();
    expect(pub.state().lastPublishedAt).not.toBeNull();
  });

  it("removes Drive handoffs of sessions that are not local when the cache is empty", async () => {
    store.files.set("handoffs/s-old.json", "{}");
    ids = ["s-1"];
    const pub = make();
    pub.start(true);
    await advance(5_000);
    expect(store.calls.filter((c) => c.op === "remove")).toEqual([
      { op: "remove", rel: "handoffs/s-old.json" },
    ]);
    expect(store.writes("handoffs/s-1.json")).toHaveLength(1);
    expect(store.files.has("handoffs/s-old.json")).toBe(false);
  });

  it("still writes online:false when the cache save failed after pc.json was written", async () => {
    const blocker = path.join(dir, "blocker");
    await fs.writeFile(blocker, "file");
    const pub = make({ publishedPath: path.join(blocker, "sub", "published.json") });
    pub.start(true);
    await advance(5_000);
    expect(store.writes("pc.json")).toHaveLength(1);
    expect(pub.state().lastError).not.toBeNull();
    expect(pub.state().publishedThisRun).toBe(true);
    await pub.setEnabled(false);
    expect(store.writes("pc.json")).toHaveLength(2);
    expect(store.pc().online).toBe(false);
  });

  it("writes no handoffs after a restart with the same cache", async () => {
    const first = make();
    first.start(true);
    await advance(5_000);
    await first.stop({ timeoutMs: 1_000 });
    store.calls = [];
    const second = make();
    second.start(true);
    await advance(5_000);
    expect(store.writes("handoffs/s-1.json")).toHaveLength(0);
    expect(store.writes("handoffs/s-2.json")).toHaveLength(0);
    expect(store.writes("pc.json")).toHaveLength(1);
  });
});
