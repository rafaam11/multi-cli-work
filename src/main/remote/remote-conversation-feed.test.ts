import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteConversation } from "../../shared/remote-conversation-types";
import { RemoteConversationFeed } from "./remote-conversation-feed";

const talk = (text: string): RemoteConversation => ({ items: [{ id: text, role: "user", text, at: "t" }], running: null, more: false });

describe("RemoteConversationFeed", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("sends once per change, shares one poll, and stops with the last listener", async () => {
    let now: RemoteConversation | null = talk("하나");
    const read = vi.fn(async () => now);
    const feed = new RemoteConversationFeed(() => read);
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = feed.subscribe("s1", first);
    await vi.advanceTimersByTimeAsync(0);
    expect(first).toHaveBeenCalledWith(talk("하나"));
    const stopSecond = feed.subscribe("s1", second);
    expect(second).toHaveBeenCalledWith(talk("하나"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(first).toHaveBeenCalledTimes(1);
    now = talk("둘");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(first).toHaveBeenLastCalledWith(talk("둘"));
    stopFirst();
    stopSecond();
    const calls = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).toHaveBeenCalledTimes(calls);
  });

  it("says when there is no conversation, and keeps going after a failed read", async () => {
    const log = vi.fn();
    const read = vi.fn<() => Promise<RemoteConversation | null>>().mockRejectedValueOnce(new Error("busy")).mockResolvedValue(null);
    const listener = vi.fn();
    const stop = new RemoteConversationFeed(() => read, log).subscribe("s1", listener);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(log).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(null);
    stop();
  });
});
