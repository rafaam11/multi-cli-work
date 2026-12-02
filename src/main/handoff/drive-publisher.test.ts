import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PcHandoffFile, PcSnapshot } from "../../shared/cross-pc-types";
import type { LocalHandoffSnapshot, LocalSessionRecord } from "../../shared/handoff-types";
import { DrivePublisher, type DrivePublisherOptions, type PublishTarget } from "./drive-publisher";
import { buildPcSnapshot } from "./pc-snapshot";

const realSetTimeout = globalThis.setTimeout;
const realSleep = (ms: number): Promise<void> => new Promise((r) => realSetTimeout(r, ms));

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
  hang = false;

  async write(rel: string, text: string): Promise<void> {
    if (this.failWith) throw this.failWith;
    if (this.hang) await new Promise<void>(() => undefined);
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
    const stops = publishers.map((p) => p.stop({ timeoutMs: 1 }));
    await vi.advanceTimersByTimeAsync(5);
    await settle();
    await Promise.all(stops);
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

  /** Real I/O (published.json) runs outside the fake clock; give it time to finish. */
  async function settle(): Promise<void> {
    await realSleep(40);
    await vi.advanceTimersByTimeAsync(0);
  }
  async function advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    await settle();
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
    await advance(5_000);
    expect(build).toHaveBeenCalledTimes(1);
    pub.notify();
    pub.notify();
    release();
    await settle();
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
    expect(build).toHaveBeenCalledTimes(2);

    const idle = make();
    await idle.setEnabled(false);
    expect(build).toHaveBeenCalledTimes(2);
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

    store.hang = true;
    const hung = make();
    hung.start(true);
    hung.notify();
    let done = false;
    await advance(20_000);
    const stopping = hung.stop({ timeoutMs: 3_000 }).then(() => {
      done = true;
    });
    await advance(2_999);
    expect(done).toBe(false);
    await advance(1);
    await stopping;
    expect(done).toBe(true);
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
