import { describe, expect, it, vi } from "vitest";
import type { LiveSession, SampledProcess } from "./process-groups";
import { killScript, parseKillOutput, type KillOutcome, type KillTarget } from "./process-kill";
import { ProcessListService } from "./process-list-service";
import type { ProcessSample } from "./process-sampler";

const proc = (pid: number, parentPid: number, name: string, createdAt: number, cpuPercent = 0): SampledProcess => ({
  pid, parentPid, name, createdAt, commandLine: null, cpuPercent, memoryBytes: 100, gpuPercent: null,
});

function harness(supported = true) {
  let emit: (sample: ProcessSample) => void = () => undefined;
  const state = { running: false, starts: 0, stops: 0, now: 1_000_000, sessions: [] as LiveSession[] };
  const kills: Array<{ targets: KillTarget[]; tree: boolean }> = [];
  let outcomes: (targets: KillTarget[]) => KillOutcome[] = (targets) => targets.map((target) => ({ pid: target.pid, status: "ok" }));
  const stopSession = vi.fn(async () => undefined);
  const service = new ProcessListService({
    supported,
    sampler: {
      start: (onSample) => { emit = onSample; state.running = true; state.starts += 1; },
      stop: () => { state.running = false; state.stops += 1; },
      get running() { return state.running; },
    },
    sessions: () => state.sessions,
    ownPid: 10,
    runKill: async (targets, tree) => { kills.push({ targets, tree }); return outcomes(targets); },
    stopSession,
    now: () => state.now,
  });
  const sample = (processes: SampledProcess[]) => emit({ at: state.now, processes, gpuPercent: 7 });
  return { service, state, kills, stopSession, sample, setOutcomes: (next: typeof outcomes) => { outcomes = next; } };
}

describe("ProcessListService", () => {
  it("samples only while the list is open and publishes grouped readings", () => {
    const { service, state, sample } = harness();
    const seen: string[][] = [];
    service.onChange((snapshot) => seen.push(snapshot.groups.map((group) => group.id)));
    expect(service.open()).toBeNull();
    service.open();
    expect(state.starts).toBe(1);
    sample([proc(10, 1, "mcw.exe", 1), proc(50, 1, "notepad.exe", 2, 30)]);
    expect(seen).toEqual([["app:notepad.exe", "self"]]);
    expect(service.open()).toMatchObject({ gpuPercent: 7 });
    service.close();
    expect(state.running).toBe(false);
    expect(service.open()).toBeNull();
  });

  it("closes itself when the window stops asking", () => {
    const { service, state } = harness();
    service.open();
    state.now += 20_000;
    service.tick();
    expect(state.running).toBe(true);
    service.open();
    state.now += 29_000;
    service.tick();
    expect(state.running).toBe(true);
    state.now += 2_000;
    service.tick();
    expect(state.running).toBe(false);
  });

  it("names what a session left behind after it ended", () => {
    const { service, state, sample } = harness();
    let last: Array<[number, unknown]> = [];
    service.onChange((snapshot) => { last = snapshot.groups.flatMap((group) => group.processes).map((row) => [row.pid, row.orphan]); });
    state.sessions = [{ id: "s1", label: "bolt", agent: "codex", pid: 20 }];
    service.tick();
    state.sessions = [];
    service.tick();
    service.open();
    sample([proc(10, 1, "mcw.exe", 1), proc(21, 20, "node.exe", 900_000)]);
    expect(last).toContainEqual([21, { kind: "left", sessionLabel: "bolt" }]);
  });

  it("ends one process only if it is the one that was listed and may be ended", async () => {
    const { service, kills, sample } = harness();
    service.open();
    sample([proc(10, 1, "mcw.exe", 1), proc(50, 1, "notepad.exe", 2), proc(60, 1, "csrss.exe", 3)]);
    expect(await service.kill({ kind: "process", pid: 50, createdAt: 999 })).toEqual({ ok: false, failed: [{ pid: 50, reason: "gone" }] });
    expect(await service.kill({ kind: "process", pid: 60, createdAt: 3 })).toEqual({ ok: false, failed: [{ pid: 60, reason: "protected" }] });
    expect(await service.kill({ kind: "process", pid: 10, createdAt: 1 })).toEqual({ ok: false, failed: [{ pid: 10, reason: "protected" }] });
    expect(kills).toEqual([]);
    expect(await service.kill({ kind: "process", pid: 50, createdAt: 2 })).toEqual({ ok: true, failed: [] });
    expect(kills).toEqual([{ targets: [{ pid: 50, createdAt: 2 }], tree: false }]);
  });

  it("ends an app with its trees, a session through the session, and never itself", async () => {
    const { service, state, kills, stopSession, sample, setOutcomes } = harness();
    state.sessions = [{ id: "s1", label: "bolt", agent: "codex", pid: 20 }];
    service.open();
    sample([proc(10, 1, "mcw.exe", 1), proc(20, 10, "codex.exe", 2), proc(50, 1, "chrome.exe", 3), proc(51, 50, "chrome.exe", 4)]);

    setOutcomes(() => [{ pid: 50, status: "ok" }, { pid: 51, status: "gone" }]);
    expect(await service.kill({ kind: "group", groupId: "app:chrome.exe" })).toEqual({ ok: true, failed: [] });
    expect(kills).toEqual([{ targets: [{ pid: 50, createdAt: 3 }, { pid: 51, createdAt: 4 }], tree: true }]);

    setOutcomes(() => [{ pid: 50, status: "denied" }, { pid: 51, status: "ok" }]);
    expect(await service.kill({ kind: "group", groupId: "app:chrome.exe" })).toEqual({ ok: false, failed: [{ pid: 50, reason: "denied" }] });

    expect(await service.kill({ kind: "group", groupId: "session:s1" })).toEqual({ ok: true, failed: [] });
    expect(stopSession).toHaveBeenCalledWith("s1");
    expect((await service.kill({ kind: "group", groupId: "self" })).ok).toBe(false);
    expect(kills).toHaveLength(2);
  });

  it("stays off where it is not supported", () => {
    const { service, state } = harness(false);
    expect(service.open()).toBeNull();
    service.tick();
    expect(state.starts).toBe(0);
  });
});

describe("kill helper", () => {
  it("checks the creation time before ending, with the tree only when asked", () => {
    const script = killScript([{ pid: 50, createdAt: 1234.9 }, { pid: 51, createdAt: 5 }], true);
    expect(script).toContain("$ids = @(50, 51)");
    expect(script).toContain("$created = @(1234, 5)");
    expect(script).toContain("taskkill.exe /pid $id /t /f");
    expect(killScript([{ pid: 50, createdAt: 1 }], false)).toContain("taskkill.exe /pid $id /f");
  });

  it("reads one status per target and fails the ones it did not hear about", () => {
    const targets = [{ pid: 50, createdAt: 1 }, { pid: 51, createdAt: 2 }, { pid: 52, createdAt: 3 }];
    expect(parseKillOutput("50 ok\r\nnoise\r\n51 denied\r\n52 exploded\r\n", targets)).toEqual([
      { pid: 50, status: "ok" },
      { pid: 51, status: "denied" },
      { pid: 52, status: "failed" },
    ]);
  });
});
