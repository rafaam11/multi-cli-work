// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { createRetryableDisposer, createShutdownStage } from "./runtime-disposal";

function shutdownSteps(order: string[] = []) {
  return {
    beginShutdown: vi.fn(() => { order.push("begin"); }),
    shutdownCoordinator: vi.fn(async () => { order.push("coordinator"); }),
    stopHandoff: vi.fn(async () => { order.push("handoff"); }),
    stopCrossPc: vi.fn(async () => { order.push("crossPc"); }),
    log: vi.fn()
  };
}

describe("shutdown stage", () => {
  it("stops handoff and Drive once even when the coordinator throws", async () => {
    const order: string[] = [];
    const steps = shutdownSteps(order);
    steps.shutdownCoordinator.mockRejectedValueOnce(new Error("coordinator failed"));

    await expect(createShutdownStage(steps)()).rejects.toThrow("coordinator failed");

    expect(order).toEqual(["begin", "handoff", "crossPc"]);
    expect(steps.stopHandoff).toHaveBeenCalledOnce();
    expect(steps.stopCrossPc).toHaveBeenCalledOnce();
  });

  it("does not rerun the stops on retry", async () => {
    const steps = shutdownSteps();
    steps.shutdownCoordinator
      .mockRejectedValueOnce(new Error("coordinator failed"))
      .mockResolvedValueOnce(undefined);
    const stage = createShutdownStage(steps);

    await expect(stage()).rejects.toThrow("coordinator failed");
    await expect(stage()).resolves.toBeUndefined();

    expect(steps.shutdownCoordinator).toHaveBeenCalledTimes(2);
    expect(steps.beginShutdown).toHaveBeenCalledOnce();
    expect(steps.stopHandoff).toHaveBeenCalledOnce();
    expect(steps.stopCrossPc).toHaveBeenCalledOnce();
  });

  it("stops Drive when the handoff stop throws", async () => {
    const steps = shutdownSteps();
    const failure = new Error("handoff stop failed");
    steps.stopHandoff.mockRejectedValueOnce(failure);

    await expect(createShutdownStage(steps)()).resolves.toBeUndefined();

    expect(steps.stopCrossPc).toHaveBeenCalledOnce();
    expect(steps.log).toHaveBeenCalledWith(expect.stringContaining("handoff"), failure);
  });

  it("still runs the stops when beginShutdown throws", async () => {
    const steps = shutdownSteps();
    steps.beginShutdown.mockImplementationOnce(() => { throw new Error("begin failed"); });

    await expect(createShutdownStage(steps)()).rejects.toThrow("begin failed");

    expect(steps.stopHandoff).toHaveBeenCalledOnce();
    expect(steps.stopCrossPc).toHaveBeenCalledOnce();
  });
});

describe("runtime disposal", () => {
  it("retries from a failed stage without repeating completed stages", async () => {
    const first = vi.fn();
    const second = vi.fn()
      .mockRejectedValueOnce(new Error("shutdown failed"))
      .mockResolvedValueOnce(undefined);
    const third = vi.fn();
    const dispose = createRetryableDisposer([first, second, third]);

    await expect(dispose()).rejects.toThrow("shutdown failed");
    await expect(dispose()).resolves.toBeUndefined();

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledTimes(2);
    expect(third).toHaveBeenCalledOnce();
  });

  it("shares one in-flight attempt between concurrent callers", async () => {
    let release!: () => void;
    const stage = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const dispose = createRetryableDisposer([stage]);

    const first = dispose();
    const second = dispose();
    expect(stage).toHaveBeenCalledOnce();
    release();
    await Promise.all([first, second]);
  });
});
