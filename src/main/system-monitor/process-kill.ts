import type { ProcessKillFailure } from "../../shared/system-monitor-types";

export interface KillTarget {
  pid: number;
  /** Milliseconds since the epoch, as the list showed it. */
  createdAt: number;
}

export type KillOutcome = { pid: number; status: "ok" | ProcessKillFailure };

/**
 * Ends each target after checking that the pid still belongs to the process the user saw: Windows
 * hands a dead process's pid to the next one, and the list is a couple of seconds old. `tree` also
 * ends everything the target started. Prints one "<pid> <status>" line per target.
 */
export function killScript(targets: readonly KillTarget[], tree: boolean): string {
  // Two flat lists: PowerShell unrolls a nested array that has a single element.
  const pids = targets.map((target) => Math.trunc(target.pid)).join(", ");
  const created = targets.map((target) => Math.trunc(target.createdAt)).join(", ");
  return `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
$ids = @(${pids})
$created = @(${created})
$alive = @{}
foreach ($p in (Get-CimInstance Win32_Process -Property ProcessId,CreationDate)) {
  if ($p.CreationDate) { $alive[[int]$p.ProcessId] = [long]($p.CreationDate.ToUniversalTime() - $epoch).TotalMilliseconds }
}
for ($i = 0; $i -lt $ids.Count; $i++) {
  $id = [int]$ids[$i]
  if (-not $alive.ContainsKey($id) -or [Math]::Abs($alive[$id] - [long]$created[$i]) -gt 2) { "$id gone"; continue }
  if (-not (Get-Process -Id $id)) { "$id gone"; continue }
  $out = & taskkill.exe /pid $id ${tree ? "/t " : ""}/f 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0 -or -not (Get-Process -Id $id)) { "$id ok" }
  elseif ($out -match 'denied|거부') { "$id denied" }
  else { "$id failed" }
}
`;
}

const STATUSES = new Set(["ok", "gone", "denied", "failed"]);

/** A target the helper said nothing about counts as failed. */
export function parseKillOutput(output: string, targets: readonly KillTarget[]): KillOutcome[] {
  const seen = new Map<number, KillOutcome["status"]>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^(\d+) (\w+)$/.exec(line.trim());
    if (match && STATUSES.has(match[2]!)) seen.set(Number(match[1]), match[2] as KillOutcome["status"]);
  }
  return targets.map((target) => ({ pid: target.pid, status: seen.get(target.pid) ?? "failed" }));
}

/** What the renderer may ask for; anything else is dropped at the IPC boundary. */
export function parseProcessKillRequest(value: unknown): import("../../shared/system-monitor-types").ProcessKillRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const request = value as Record<string, unknown>;
  if (request.kind === "group") {
    return typeof request.groupId === "string" && request.groupId.length > 0 && request.groupId.length <= 300
      ? { kind: "group", groupId: request.groupId }
      : null;
  }
  if (request.kind !== "process") return null;
  const { pid, createdAt } = request;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 4) return null;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return null;
  return { kind: "process", pid, createdAt };
}
