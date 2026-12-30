import path from "node:path";
import { describe, expect, it } from "vitest";
import { EditOverlapTracker, editsTopic } from "./edit-overlap";
import { TopicBus } from "./topic-bus";

const root = path.resolve("repo");
const file = (...parts: string[]) => path.join(root, ...parts);

describe("EditOverlapTracker", () => {
  it("reports a file two sessions both edited, to each of them, and nothing else", () => {
    let now = 1000;
    const tracker = new EditOverlapTracker({ now: () => now });
    tracker.note("a", [file("src", "runtime.ts"), file("src", "only-a.ts")], root);
    now = 2000;
    tracker.note("b", [file("src", "runtime.ts"), file("src", "only-b.ts")], root);

    expect(tracker.overlaps("a", ["b", "c"])).toEqual([{ path: "src/runtime.ts", sessionId: "b", at: 2000 }]);
    expect(tracker.overlaps("b", ["a"])).toEqual([{ path: "src/runtime.ts", sessionId: "a", at: 1000 }]);
    // Only the peers asked about count, and a session never overlaps itself.
    expect(tracker.overlaps("a", ["c"])).toEqual([]);
    expect(tracker.overlaps("a", ["a"])).toEqual([]);
  });

  it("lets an edit age out of the window, and forgets a session that left", () => {
    let now = 0;
    const tracker = new EditOverlapTracker({ now: () => now, windowMs: 1000 });
    tracker.note("a", [file("x.ts")], root);
    tracker.note("b", [file("x.ts")], root);
    expect(tracker.overlaps("a", ["b"])).toHaveLength(1);
    now = 1001;
    expect(tracker.overlaps("a", ["b"])).toEqual([]);
    expect(tracker.recent("a")).toEqual([]);

    tracker.note("a", [file("x.ts")], root);
    tracker.note("b", [file("x.ts")], root);
    tracker.forget("b");
    expect(tracker.overlaps("a", ["b"])).toEqual([]);
  });

  it("treats paths that differ by case as one file only where the file system does", () => {
    const windows = new EditOverlapTracker({ caseInsensitive: true });
    windows.note("a", [file("Src", "App.tsx")], root);
    windows.note("b", [file("src", "app.tsx")], root);
    expect(windows.overlaps("a", ["b"])).toHaveLength(1);

    const linux = new EditOverlapTracker({ caseInsensitive: false });
    linux.note("a", [file("Src", "App.tsx")], root);
    linux.note("b", [file("src", "app.tsx")], root);
    expect(linux.overlaps("a", ["b"])).toEqual([]);
  });

  it("publishes a session's latest edits, relative to its folder, on its edits topic", () => {
    let now = 0;
    const bus = new TopicBus();
    const tracker = new EditOverlapTracker({ bus, now: () => now });
    tracker.note("a", [file("one.ts")], root);
    now = 5;
    tracker.note("a", [file("two.ts"), path.resolve("elsewhere", "three.ts")], root);
    const [sample] = bus.last(editsTopic("a"));
    expect(sample.value).toEqual({
      paths: [path.resolve("elsewhere", "three.ts").replaceAll("\\", "/"), "two.ts", "one.ts"],
    });
    expect(tracker.recent("a").map((edit) => edit.path)).toEqual((sample.value as { paths: string[] }).paths);
  });
});
