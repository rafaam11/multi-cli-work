import { describe, expect, it, vi } from "vitest";
import { TopicBus, isTopicName, isTopicPattern } from "./topic-bus";

describe("TopicBus", () => {
  it("delivers a sample to exact and single-segment wildcard subscribers only", () => {
    const bus = new TopicBus(() => 10);
    const exact = vi.fn();
    const wild = vi.fn();
    const other = vi.fn();
    const deeper = vi.fn();
    bus.subscribe("session/a/status", exact);
    bus.subscribe("session/*/status", wild);
    bus.subscribe("session/b/status", other);
    bus.subscribe("session/*", deeper);

    bus.publish("session/a/status", "working");

    const sample = { topic: "session/a/status", value: "working", at: 10 };
    expect(exact).toHaveBeenCalledWith(sample);
    expect(wild).toHaveBeenCalledWith(sample);
    expect(other).not.toHaveBeenCalled();
    expect(deeper).not.toHaveBeenCalled();
  });

  it("remembers the last value per topic for late readers and forgets on request", () => {
    let now = 1;
    const bus = new TopicBus(() => now);
    bus.publish("session/a/status", "working");
    now = 2;
    bus.publish("session/b/status", "idle");
    now = 3;
    bus.publish("session/a/status", "awaiting-input");

    expect(bus.last("session/*/status").map((sample) => [sample.topic, sample.value])).toEqual([
      ["session/b/status", "idle"],
      ["session/a/status", "awaiting-input"],
    ]);
    bus.forget("session/a/*");
    expect(bus.last("session/*/status").map((sample) => sample.topic)).toEqual(["session/b/status"]);
  });

  it("fires a once subscription a single time and stops after unsubscribe", () => {
    const bus = new TopicBus();
    const once = vi.fn();
    const plain = vi.fn();
    bus.subscribe("note/build", once, { once: true });
    const stop = bus.subscribe("note/build", plain);
    bus.publish("note/build", 1);
    stop();
    bus.publish("note/build", 2);
    expect(once).toHaveBeenCalledTimes(1);
    expect(plain).toHaveBeenCalledTimes(1);
  });

  it("keeps delivering when one listener throws", () => {
    const bus = new TopicBus();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const after = vi.fn();
    bus.subscribe("note/x", () => {
      throw new Error("boom");
    });
    bus.subscribe("note/x", after);
    bus.publish("note/x", 1);
    expect(after).toHaveBeenCalled();
    error.mockRestore();
  });

  it("rejects malformed names and wildcards where a name is needed", () => {
    const bus = new TopicBus();
    expect(() => bus.publish("note/*", 1)).toThrow();
    expect(() => bus.publish("note//x", 1)).toThrow();
    expect(() => bus.subscribe("a/b/c/d/e/f/g", () => undefined)).toThrow();
    expect(isTopicName("note/build.green")).toBe(true);
    expect(isTopicName("note/한글")).toBe(false);
    expect(isTopicPattern("session/*/turn")).toBe(true);
  });
});
