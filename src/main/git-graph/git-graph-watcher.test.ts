// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitGraphWatcher } from "./git-graph-watcher";

describe("GitGraphWatcher", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setup() {
    const state = { fingerprint: "one", visible: true, root: "/repo" };
    const onChange = vi.fn();
    const read = vi.fn(async () => state.fingerprint);
    const watcher = new GitGraphWatcher({ root: () => state.root, visible: () => state.visible, onChange, read });
    return { state, onChange, read, watcher };
  }

  it("stays quiet until the screen has read the repository once", async () => {
    const { read, watcher, onChange } = setup();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).not.toHaveBeenCalled();
    watcher.saw("one");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("tells once for one change", async () => {
    const { state, watcher, onChange } = setup();
    watcher.saw("one");
    state.fingerprint = "two";
    await vi.advanceTimersByTimeAsync(12_000);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("does not read while the window is hidden, and reads right away when asked", async () => {
    const { state, watcher, read, onChange } = setup();
    watcher.saw("one");
    state.visible = false;
    state.fingerprint = "two";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).not.toHaveBeenCalled();
    state.visible = true;
    watcher.checkNow();
    await vi.advanceTimersByTimeAsync(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("ignores an answer about a worktree the window has left", async () => {
    const { state, watcher, read, onChange } = setup();
    watcher.saw("one");
    read.mockImplementationOnce(async () => {
      state.root = "/repo-wt";
      watcher.forget();
      return "two";
    });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("survives a failed read and stops when disposed", async () => {
    const { watcher, read, onChange } = setup();
    watcher.saw("one");
    read.mockRejectedValueOnce(new Error("gone"));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(onChange).not.toHaveBeenCalled();
    watcher.dispose();
    read.mockClear();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(read).not.toHaveBeenCalled();
  });
});
