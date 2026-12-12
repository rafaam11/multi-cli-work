import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DuetCommit, DuetSnapshot } from "../../shared/duet-types";
import type { InspectResult } from "./duet-git";
import { DuetStateStore, emptyDuetWatchState, parseDuetWatchState, SEEN_LIMIT, type DuetWatchState } from "./duet-state";
import { DuetWatcher, overlapKeyOf, type DuetEvent, type DuetWatchSettings } from "./duet-watcher";

function commit(sha: string, overrides: Partial<DuetCommit> = {}): DuetCommit {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    subject: `commit ${sha}`,
    authorName: "Claude",
    committedAt: "2026-12-12T10:00:00.000Z",
    source: "duet",
    pending: true,
    files: ["a.ts"],
    fileCount: 1,
    ...overrides,
  };
}

function result(path: string, commits: DuetCommit[], overlap: string[] = []): NonNullable<InspectResult> {
  return { path, branch: "main", upstream: "origin/main", commits, overlap, checkedAt: "x", error: null };
}

class MemoryStore {
  state: DuetWatchState = emptyDuetWatchState();
  async read(): Promise<DuetWatchState> {
    return structuredClone(this.state);
  }
  async write(state: DuetWatchState): Promise<void> {
    this.state = structuredClone(state);
  }
}

function harness(initial: Record<string, NonNullable<InspectResult> | null>) {
  const answers = { ...initial };
  const settings: DuetWatchSettings = { enabled: true, intervalMinutes: 5 };
  const store = new MemoryStore();
  const events: DuetEvent[][] = [];
  const snapshots: DuetSnapshot[] = [];
  const watcher = new DuetWatcher({
    targets: async () => Object.keys(answers).map((path) => ({ path, label: path.split("/").pop() ?? path })),
    settings: () => settings,
    store,
    inspect: async (path) => answers[path] ?? null,
    onEvents: (batch) => events.push(batch),
    onChange: (snapshot) => snapshots.push(snapshot),
    now: () => new Date("2026-12-12T12:00:00.000Z"),
    platform: "linux",
    initialDelayMs: 1_000,
  });
  return { answers, settings, store, events, snapshots, watcher };
}

describe("DuetWatcher", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes a silent baseline the first time it sees a repo", async () => {
    const h = harness({ "/r/app": result("/r/app", [commit("a1"), commit("a2")]) });

    const snapshot = await h.watcher.runNow();

    expect(h.events).toEqual([]);
    expect(snapshot.repos).toHaveLength(1);
    expect(snapshot.repos[0]).toMatchObject({ label: "app", path: "/r/app" });
    expect(snapshot.running).toBe(false);
    expect(snapshot.lastRunAt).toBe("2026-12-12T12:00:00.000Z");
    expect(h.store.state.repos["/r/app"]?.seen).toEqual(["a1", "a2"]);
  });

  it("announces only commits it has not seen", async () => {
    const h = harness({ "/r/app": result("/r/app", [commit("a1")]) });
    await h.watcher.runNow();
    h.answers["/r/app"] = result("/r/app", [commit("a2"), commit("a1")]);

    await h.watcher.runNow();
    await h.watcher.runNow();

    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toEqual([
      expect.objectContaining({ kind: "commits", repoPath: "/r/app", label: "app", commits: [expect.objectContaining({ sha: "a2" })] }),
    ]);
  });

  it("warns about an overlap once, even on first sight, and again when it changes", async () => {
    const h = harness({ "/r/app": result("/r/app", [commit("a1")], ["a.ts"]) });

    await h.watcher.runNow();
    await h.watcher.runNow();
    h.answers["/r/app"] = result("/r/app", [commit("a1")], ["a.ts", "b.ts"]);
    await h.watcher.runNow();

    expect(h.events.map((batch) => batch.map((event) => event.kind))).toEqual([["overlap"], ["overlap"]]);
    expect(h.events[1]?.[0]).toMatchObject({ files: ["a.ts", "b.ts"] });
  });

  it("warns again about the same files after the overlap went away", async () => {
    const h = harness({ "/r/app": result("/r/app", [commit("a1")], ["a.ts"]) });
    await h.watcher.runNow();
    h.answers["/r/app"] = result("/r/app", [commit("a1")]);
    await h.watcher.runNow();
    h.answers["/r/app"] = result("/r/app", [commit("a1")], ["a.ts"]);
    await h.watcher.runNow();

    expect(h.events).toHaveLength(2);
  });

  it("lists only repos with Duet commits or overlaps, overlaps first", async () => {
    const h = harness({
      "/r/quiet": result("/r/quiet", []),
      "/r/new": result("/r/new", [commit("n1", { committedAt: "2026-12-12T11:00:00.000Z" })]),
      "/r/risky": result("/r/risky", [commit("r1", { committedAt: "2026-12-12T09:00:00.000Z" })], ["a.ts"]),
      "/r/none": null,
    });

    const snapshot = await h.watcher.runNow();

    expect(snapshot.repos.map((repo) => repo.label)).toEqual(["risky", "new"]);
  });

  it("counts two folders of the same repo once", async () => {
    const shared = result("/r/app", [commit("a1")]);
    const h = harness({ "/r/app": shared, "/r/app/sub": shared });

    const snapshot = await h.watcher.runNow();

    expect(snapshot.repos).toHaveLength(1);
  });

  it("keeps going when one repo throws", async () => {
    const h = harness({ "/r/app": result("/r/app", [commit("a1")]) });
    const log = vi.fn();
    const watcher = new DuetWatcher({
      targets: async () => [
        { path: "/r/bad", label: "bad" },
        { path: "/r/app", label: "app" },
      ],
      settings: () => h.settings,
      store: h.store,
      inspect: async (path) => {
        if (path === "/r/bad") throw new Error("boom");
        return h.answers[path] ?? null;
      },
      log,
      platform: "linux",
    });

    const snapshot = await watcher.runNow();

    expect(snapshot.repos.map((repo) => repo.label)).toEqual(["app"]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("/r/bad"), expect.any(Error));
  });

  it("does nothing while disabled, and clears the list when switched off", async () => {
    const h = harness({ "/r/app": result("/r/app", [commit("a1")]) });
    h.watcher.start();
    await h.watcher.runNow();
    expect(h.watcher.snapshot().repos).toHaveLength(1);

    h.settings.enabled = false;
    h.watcher.reschedule();
    expect(h.watcher.snapshot()).toMatchObject({ enabled: false, repos: [] });

    const before = h.snapshots.length;
    await h.watcher.runNow();
    expect(h.snapshots.length).toBe(before);
    h.watcher.dispose();
  });

  it("runs after the initial delay and then every interval", async () => {
    vi.useFakeTimers();
    const h = harness({ "/r/app": result("/r/app", [commit("a1")]) });
    const inspect = vi.fn(async () => h.answers["/r/app"] ?? null);
    const watcher = new DuetWatcher({
      targets: async () => [{ path: "/r/app", label: "app" }],
      settings: () => h.settings,
      store: h.store,
      inspect,
      platform: "linux",
      initialDelayMs: 1_000,
    });

    watcher.start();
    await vi.advanceTimersByTimeAsync(999);
    expect(inspect).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(inspect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(inspect).toHaveBeenCalledTimes(2);

    h.settings.intervalMinutes = 1;
    watcher.reschedule();
    await vi.advanceTimersByTimeAsync(0);
    expect(inspect).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inspect).toHaveBeenCalledTimes(4);

    watcher.dispose();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(inspect).toHaveBeenCalledTimes(4);
  });

  it("shares one run between concurrent callers", async () => {
    const h = harness({ "/r/app": result("/r/app", [commit("a1")]) });
    const [first, second] = await Promise.all([h.watcher.runNow(), h.watcher.runNow()]);
    expect(first).toBe(second);
  });
});

describe("overlapKeyOf", () => {
  it("is order independent and null when empty", () => {
    expect(overlapKeyOf([])).toBeNull();
    expect(overlapKeyOf(["b", "a"])).toBe(overlapKeyOf(["a", "b"]));
  });
});

describe("DuetStateStore", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "duet-state-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("round-trips and starts empty when the file is missing or broken", async () => {
    const file = join(dir, "nested", "duet-watch.json");
    const store = new DuetStateStore(file);
    expect(await store.read()).toEqual(emptyDuetWatchState());

    await store.write({ schemaVersion: 1, repos: { "/r/app": { seen: ["a1"], overlapKey: "a.ts" } } });
    expect(await store.read()).toEqual({ schemaVersion: 1, repos: { "/r/app": { seen: ["a1"], overlapKey: "a.ts" } } });
    expect(JSON.parse(await readFile(file, "utf8")).schemaVersion).toBe(1);

    await writeFile(file, "{not json");
    expect(await store.read()).toEqual(emptyDuetWatchState());
  });

  it("drops malformed entries and caps the seen list", () => {
    const many = Array.from({ length: SEEN_LIMIT + 5 }, (_, index) => `s${index}`);
    const state = parseDuetWatchState({ repos: { ok: { seen: [...many, 3], overlapKey: 7 }, bad: "x" } });
    expect(Object.keys(state.repos)).toEqual(["ok"]);
    expect(state.repos.ok?.seen).toHaveLength(SEEN_LIMIT);
    expect(state.repos.ok?.seen.at(-1)).toBe(`s${SEEN_LIMIT + 4}`);
    expect(state.repos.ok?.overlapKey).toBeNull();
  });
});
