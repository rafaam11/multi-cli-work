import type { SampledProcess } from "./process-groups";

/** One reading of the process table, before CPU time is turned into a percentage. */
export interface RawSample {
  /** Milliseconds since the epoch, on the helper's clock. */
  at: number;
  processes: RawProcess[];
  /** Null when the machine has no GPU engine counters. */
  gpu: { total: number; byPid: Map<number, number> } | null;
}

export interface RawProcess {
  pid: number;
  parentPid: number;
  name: string;
  createdAt: number;
  /** Kernel plus user time, in 100 ns units. */
  cpuTicks: number;
  memoryBytes: number;
  /** Only the Chromium switches that say what the process is; never the whole command line. */
  flags: string | null;
}

export interface ProcessSample {
  at: number;
  processes: SampledProcess[];
  gpuPercent: number | null;
}

/**
 * The helper: one hidden PowerShell that prints the process table and the GPU engine counters every
 * few seconds and ends when the app does. It runs only while the process list is open, so reading
 * the list costs nothing the rest of the time. Fields are tab-separated because Windows PowerShell's
 * JSON writer is slow on four hundred rows.
 *
 *   P <pid> <parent> <createdMs> <cpuTicks> <workingSet> <flags> <name>
 *   G <instance name> <percent>
 *   N <GPU engine instance count>
 *   E <sampledMs>
 */
export function samplerScript(parentPid: number, intervalMs: number): string {
  return `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
$first = $true
$t = [char]9
while ($true) {
  if (-not (Get-Process -Id ${parentPid})) { exit }
  $now = [long]([DateTime]::UtcNow - $epoch).TotalMilliseconds
  $sb = New-Object Text.StringBuilder
  foreach ($p in (Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,KernelModeTime,UserModeTime,WorkingSetSize,CommandLine)) {
    $created = 0
    if ($p.CreationDate) { $created = [long]($p.CreationDate.ToUniversalTime() - $epoch).TotalMilliseconds }
    $flags = ''
    $c = $p.CommandLine
    if ($c -and $c -match '--type=([\\w-]+)') {
      $flags = '--type=' + $Matches[1]
      if ($c -match '--utility-sub-type=([\\w.]+)') { $flags += ' --utility-sub-type=' + $Matches[1] }
      if ($c -match '--extension-process') { $flags += ' --extension-process' }
    }
    [void]$sb.Append('P').Append($t).Append($p.ProcessId).Append($t).Append($p.ParentProcessId).Append($t).Append($created).Append($t).Append([uint64]$p.KernelModeTime + [uint64]$p.UserModeTime).Append($t).Append([uint64]$p.WorkingSetSize).Append($t).Append($flags).Append($t).Append(($p.Name -replace '[\\t\\r\\n]', ' ')).Append("\`n")
  }
  $engines = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Property Name,UtilizationPercentage)
  foreach ($g in $engines) {
    if ($g.UtilizationPercentage -gt 0) { [void]$sb.Append('G').Append($t).Append($g.Name).Append($t).Append($g.UtilizationPercentage).Append("\`n") }
  }
  [void]$sb.Append('N').Append($t).Append($engines.Count).Append("\`n").Append('E').Append($t).Append($now).Append("\`n")
  [Console]::Out.Write($sb.ToString())
  [Console]::Out.Flush()
  if ($first) { $first = $false; Start-Sleep -Milliseconds 800 } else { Start-Sleep -Milliseconds ${intervalMs} }
}
`;
}

/** Collects the helper's lines into samples; a sample is complete at its `E` line. */
export class SampleParser {
  private pending = "";
  private processes: RawProcess[] = [];
  private engines = new Map<string, number>();
  private engineCount = 0;

  push(chunk: string): RawSample[] {
    this.pending += chunk;
    const lines = this.pending.split("\n");
    this.pending = lines.pop() ?? "";
    const samples: RawSample[] = [];
    for (const raw of lines) {
      const line = raw.replace(/\r$/, "");
      const fields = line.split("\t");
      if (fields[0] === "P" && fields.length >= 8) {
        const [, pid, parentPid, createdAt, cpuTicks, memoryBytes, flags] = fields;
        const process: RawProcess = {
          pid: Number(pid),
          parentPid: Number(parentPid),
          name: fields.slice(7).join(" "),
          createdAt: Number(createdAt),
          cpuTicks: Number(cpuTicks),
          memoryBytes: Number(memoryBytes),
          flags: flags ? flags : null,
        };
        if (Number.isInteger(process.pid) && process.name) this.processes.push(process);
      } else if (fields[0] === "G" && fields.length >= 3) {
        const percent = Number(fields[2]);
        if (Number.isFinite(percent)) this.engines.set(fields[1]!, percent);
      } else if (fields[0] === "N") {
        this.engineCount = Number(fields[1]) || 0;
      } else if (fields[0] === "E") {
        samples.push({ at: Number(fields[1]), processes: this.processes, gpu: this.engineCount > 0 ? gpuLoad(this.engines) : null });
        this.processes = [];
        this.engines = new Map();
        this.engineCount = 0;
      }
    }
    return samples;
  }
}

/**
 * A GPU has several engines (3D, video decode, copy…) and a process may use more than one. Like Task
 * Manager, a process's load is that of its busiest engine, and the machine's is the busiest engine
 * overall.
 */
export function gpuLoad(engines: ReadonlyMap<string, number>): { total: number; byPid: Map<number, number> } {
  const perProcessEngine = new Map<string, number>();
  const perEngine = new Map<string, number>();
  for (const [name, percent] of engines) {
    const match = /^pid_(\d+)_.*?_engtype_(.+)$/i.exec(name);
    if (!match) continue;
    const [, pid, engine] = match;
    perProcessEngine.set(`${pid}:${engine}`, (perProcessEngine.get(`${pid}:${engine}`) ?? 0) + percent);
    perEngine.set(engine!, (perEngine.get(engine!) ?? 0) + percent);
  }
  const byPid = new Map<number, number>();
  for (const [key, percent] of perProcessEngine) {
    const pid = Number(key.slice(0, key.indexOf(":")));
    byPid.set(pid, Math.min(100, Math.max(byPid.get(pid) ?? 0, percent)));
  }
  return { total: Math.min(100, Math.max(0, ...perEngine.values())), byPid };
}

/** Turns CPU time between two samples into the share of all cores, the way Task Manager counts it. */
export class CpuTracker {
  private previous: { at: number; ticks: Map<string, number> } | null = null;

  constructor(private readonly cores: number) {}

  next(sample: RawSample): ProcessSample {
    const ticks = new Map<string, number>();
    const before = this.previous;
    const elapsedTicks = before ? (sample.at - before.at) * 10_000 * Math.max(1, this.cores) : 0;
    const processes = sample.processes.map((process): SampledProcess => {
      const key = `${process.pid}:${process.createdAt}`;
      ticks.set(key, process.cpuTicks);
      const earlier = before?.ticks.get(key);
      const cpuPercent =
        earlier === undefined || elapsedTicks <= 0 ? 0 : Math.min(100, Math.max(0, ((process.cpuTicks - earlier) / elapsedTicks) * 100));
      return {
        pid: process.pid,
        parentPid: process.parentPid,
        name: process.name,
        createdAt: process.createdAt,
        commandLine: process.flags,
        cpuPercent,
        memoryBytes: process.memoryBytes,
        gpuPercent: sample.gpu ? (sample.gpu.byPid.get(process.pid) ?? 0) : null,
      };
    });
    this.previous = { at: sample.at, ticks };
    return { at: sample.at, processes, gpuPercent: sample.gpu ? sample.gpu.total : null };
  }
}

export interface HelperProcess {
  onOutput(listener: (chunk: string) => void): void;
  onExit(listener: () => void): void;
  kill(): void;
}

export interface ProcessSamplerOptions {
  /** Starts the helper with this PowerShell script. */
  spawnHelper(script: string): HelperProcess;
  parentPid: number;
  cores: number;
  intervalMs?: number;
}

export class ProcessSampler {
  private helper: HelperProcess | null = null;

  constructor(private readonly options: ProcessSamplerOptions) {}

  get running(): boolean {
    return this.helper !== null;
  }

  /** `onSample` gets every reading that has percentages — the helper's first one only primes them. */
  start(onSample: (sample: ProcessSample) => void, onStopped: () => void): void {
    if (this.helper) return;
    const parser = new SampleParser();
    const tracker = new CpuTracker(this.options.cores);
    let primed = false;
    const helper = this.options.spawnHelper(samplerScript(this.options.parentPid, this.options.intervalMs ?? 2_000));
    this.helper = helper;
    helper.onOutput((chunk) => {
      for (const raw of parser.push(chunk)) {
        const sample = tracker.next(raw);
        if (primed) onSample(sample);
        primed = true;
      }
    });
    helper.onExit(() => {
      if (this.helper !== helper) return;
      this.helper = null;
      onStopped();
    });
  }

  stop(): void {
    const helper = this.helper;
    this.helper = null;
    helper?.kill();
  }
}

/** `-EncodedCommand` wants UTF-16LE in base64; it sidesteps every quoting rule on the way in. */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}
