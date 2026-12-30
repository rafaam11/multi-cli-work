import { describe, expect, it } from "vitest";
import { cpuPercentBetween, memoryTotals, SystemTotalsService, type CpuTimes } from "./system-totals";

const core = (idle: number, busy: number): CpuTimes => ({ idle, user: busy, nice: 0, sys: 0, irq: 0 });

describe("cpuPercentBetween", () => {
  it("is the busy share of the time that passed on every core", () => {
    expect(cpuPercentBetween([core(100, 0), core(100, 0)], [core(150, 50), core(200, 0)])).toBe(25);
  });

  it("is zero when no time passed or the core count changed", () => {
    expect(cpuPercentBetween([core(100, 0)], [core(100, 0)])).toBe(0);
    expect(cpuPercentBetween([core(100, 0)], [core(100, 0), core(5, 5)])).toBe(0);
  });
});

describe("memoryTotals", () => {
  it("reports what is in use", () => {
    expect(memoryTotals(16_000, 4_000)).toEqual({ memoryPercent: 75, memoryUsedBytes: 12_000, memoryTotalBytes: 16_000 });
  });
});

describe("SystemTotalsService", () => {
  const harness = (visible = true) => {
    let cpus = [core(100, 0)];
    let ticks: Array<() => void> = [];
    const state = { visible };
    const service = new SystemTotalsService({
      supported: true,
      readCpus: () => cpus,
      readMemory: () => ({ total: 100, free: 40 }),
      visible: () => state.visible,
      setInterval: (callback) => {
        ticks.push(callback);
        return () => {
          ticks = [];
        };
      },
    });
    return { service, state, advance: (next: CpuTimes[]) => { cpus = next; for (const tick of ticks) tick(); }, running: () => ticks.length > 0 };
  };

  it("publishes a reading on every tick while the window is on screen", () => {
    const { service, advance, state } = harness();
    const seen: number[] = [];
    service.onChange((next) => seen.push(next.totals!.cpuPercent));
    service.start();
    expect(service.state()).toEqual({ supported: true, totals: null });
    advance([core(150, 50)]);
    expect(seen).toEqual([50]);
    expect(service.state().totals).toEqual({ cpuPercent: 50, memoryPercent: 60, memoryUsedBytes: 60, memoryTotalBytes: 100 });

    state.visible = false;
    advance([core(160, 140)]);
    expect(seen).toEqual([50]);
    state.visible = true;
    advance([core(260, 140)]);
    expect(seen).toEqual([50, 0]);
  });

  it("runs an extra job on each tick even off screen, and stops", () => {
    const { service, advance, state, running } = harness(false);
    let jobs = 0;
    service.onTick(() => { jobs += 1; });
    service.start();
    advance([core(150, 50)]);
    expect(jobs).toBe(1);
    expect(state.visible).toBe(false);
    service.stop();
    expect(running()).toBe(false);
  });

  it("does nothing where it is not supported", () => {
    const service = new SystemTotalsService({ supported: false, readCpus: () => [], readMemory: () => ({ total: 1, free: 1 }), visible: () => true, setInterval: () => { throw new Error("must not start"); } });
    service.start();
    expect(service.state()).toEqual({ supported: false, totals: null });
  });
});
