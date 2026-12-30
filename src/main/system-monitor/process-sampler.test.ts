import { describe, expect, it } from "vitest";
import { CpuTracker, gpuLoad, ProcessSampler, SampleParser, samplerScript, type HelperProcess, type ProcessSample } from "./process-sampler";

const sampleText = (at: number, nodeTicks: number, engines = 2) =>
  [
    `P\t100\t4\t5000\t${nodeTicks}\t2048\t\tnode.exe`,
    "P\t200\t100\t6000\t0\t4096\t--type=renderer --extension-process\tchrome.exe",
    "G\tpid_200_luid_0x0_0xA_phys_0_eng_0_engtype_3D\t30",
    "G\tpid_200_luid_0x0_0xA_phys_0_eng_3_engtype_VideoDecode\t50",
    `N\t${engines}`,
    `E\t${at}`,
    "",
  ].join("\r\n");

describe("SampleParser", () => {
  it("builds a sample from lines that arrive in pieces", () => {
    const parser = new SampleParser();
    const text = sampleText(1_000, 0);
    expect(parser.push(text.slice(0, 40))).toEqual([]);
    const [sample] = parser.push(text.slice(40));
    expect(sample!.at).toBe(1_000);
    expect(sample!.processes).toEqual([
      { pid: 100, parentPid: 4, name: "node.exe", createdAt: 5000, cpuTicks: 0, memoryBytes: 2048, flags: null },
      { pid: 200, parentPid: 100, name: "chrome.exe", createdAt: 6000, cpuTicks: 0, memoryBytes: 4096, flags: "--type=renderer --extension-process" },
    ]);
    expect(sample!.gpu).toEqual({ total: 50, byPid: new Map([[200, 50]]) });
    expect(parser.push(sampleText(2_000, 0, 0))[0]!.gpu).toBeNull();
  });
});

describe("gpuLoad", () => {
  it("takes the busiest engine for a process and for the machine", () => {
    const load = gpuLoad(
      new Map([
        ["pid_1_luid_0_0_phys_0_eng_0_engtype_3D", 40],
        ["pid_1_luid_0_1_phys_1_eng_0_engtype_3D", 10],
        ["pid_2_luid_0_0_phys_0_eng_0_engtype_3D", 30],
        ["pid_2_luid_0_0_phys_0_eng_1_engtype_Copy", 5],
        ["nonsense", 99],
      ]),
    );
    expect(load.byPid).toEqual(new Map([[1, 50], [2, 30]]));
    expect(load.total).toBe(80);
  });
});

describe("CpuTracker", () => {
  it("counts CPU time against every core, and nothing for a process it has not seen before", () => {
    const parser = new SampleParser();
    const tracker = new CpuTracker(4);
    const first = tracker.next(parser.push(sampleText(1_000, 0))[0]!);
    expect(first.processes.map((process) => process.cpuPercent)).toEqual([0, 0]);
    // 2 s on 4 cores is 80,000,000 ticks; 20,000,000 of them is a quarter.
    const second = tracker.next(parser.push(sampleText(3_000, 20_000_000))[0]!);
    expect(second.processes[0]).toMatchObject({ pid: 100, cpuPercent: 25, gpuPercent: 0, commandLine: null });
    expect(second.processes[1]).toMatchObject({ pid: 200, gpuPercent: 50, commandLine: "--type=renderer --extension-process" });
    expect(second.gpuPercent).toBe(50);
  });
});

describe("ProcessSampler", () => {
  it("starts one helper, skips the priming sample, and stops it", () => {
    let output: (chunk: string) => void = () => undefined;
    let exit: () => void = () => undefined;
    const scripts: string[] = [];
    let killed = 0;
    const helper: HelperProcess = { onOutput: (listener) => { output = listener; }, onExit: (listener) => { exit = listener; }, kill: () => { killed += 1; } };
    const sampler = new ProcessSampler({ spawnHelper: (script) => { scripts.push(script); return helper; }, parentPid: 4242, cores: 4, intervalMs: 3_000 });
    const samples: ProcessSample[] = [];
    let stopped = 0;
    sampler.start((sample) => samples.push(sample), () => { stopped += 1; });
    sampler.start(() => undefined, () => undefined);
    expect(scripts).toEqual([samplerScript(4242, 3_000)]);
    expect(scripts[0]).toContain("Get-Process -Id 4242");

    output(sampleText(1_000, 0));
    expect(samples).toEqual([]);
    output(sampleText(3_000, 20_000_000));
    expect(samples).toHaveLength(1);

    sampler.stop();
    expect(killed).toBe(1);
    expect(sampler.running).toBe(false);
    exit();
    expect(stopped).toBe(0);
  });

  it("reports a helper that ended by itself", () => {
    let exit: () => void = () => undefined;
    const sampler = new ProcessSampler({ spawnHelper: () => ({ onOutput: () => undefined, onExit: (listener) => { exit = listener; }, kill: () => undefined }), parentPid: 1, cores: 1 });
    let stopped = 0;
    sampler.start(() => undefined, () => { stopped += 1; });
    exit();
    expect(stopped).toBe(1);
    expect(sampler.running).toBe(false);
  });
});
