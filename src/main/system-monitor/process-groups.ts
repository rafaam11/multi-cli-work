import type { ProcessGroup, ProcessOrphan, ProcessRow } from "../../shared/system-monitor-types";

/** One process as the sampler read it. */
export interface SampledProcess {
  pid: number;
  parentPid: number;
  name: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
  commandLine: string | null;
  cpuPercent: number;
  memoryBytes: number;
  gpuPercent: number | null;
}

export interface LiveSession {
  id: string;
  label: string;
  /** "claude", "codex"… */
  agent: string;
  pid: number;
}

/** A session that has ended, kept so what it started and left behind can be named. */
export interface EndedSession {
  label: string;
  pid: number;
  /** Milliseconds since the epoch; nothing it started can be younger. */
  endedAt: number;
}

export interface GroupingContext {
  sessions: readonly LiveSession[];
  ended: readonly EndedSession[];
  /** The app's own main process. */
  ownPid: number;
}

/** Ending these takes Windows, the desktop or its protection down with them. */
const PROTECTED_NAMES = new Set([
  "system",
  "system idle process",
  "registry",
  "memory compression",
  "secure system",
  "smss.exe",
  "csrss.exe",
  "wininit.exe",
  "winlogon.exe",
  "services.exe",
  "lsass.exe",
  "dwm.exe",
  "explorer.exe",
  "fontdrvhost.exe",
  "svchost.exe",
  "msmpeng.exe",
]);

/** Tools a coding session starts and may leave running. */
const DEV_TOOL_NAMES = new Set([
  "node.exe",
  "python.exe",
  "pythonw.exe",
  "py.exe",
  "bun.exe",
  "deno.exe",
  "cargo.exe",
  "rustc.exe",
  "go.exe",
  "java.exe",
  "javaw.exe",
  "dotnet.exe",
  "git.exe",
  "esbuild.exe",
  "tsc.exe",
  "msbuild.exe",
  "cl.exe",
  "gradle.exe",
  "adb.exe",
  "ruby.exe",
  "php.exe",
  "claude.exe",
  "codex.exe",
]);

const APP_LABELS: Record<string, string> = {
  "chrome.exe": "Chrome",
  "whale.exe": "Whale",
  "msedge.exe": "Edge",
  "firefox.exe": "Firefox",
  "brave.exe": "Brave",
  "code.exe": "VS Code",
  "msedgewebview2.exe": "Edge WebView2",
  "svchost.exe": "Windows 서비스 (svchost)",
};

const UTILITY_ROLES: Array<[RegExp, string]> = [
  [/network/i, "네트워크"],
  [/audio/i, "오디오"],
  [/storage/i, "저장소"],
  [/video_capture/i, "영상 캡처"],
];

export function isProtectedProcess(process: Pick<SampledProcess, "pid" | "name">): boolean {
  return process.pid <= 4 || PROTECTED_NAMES.has(process.name.toLowerCase());
}

/** What a Chromium or Electron child does, from its command line; null for anything else. */
export function chromiumRole(commandLine: string | null): string | null {
  const type = commandLine?.match(/--type=([\w-]+)/)?.[1];
  if (!type) return null;
  if (type === "renderer") return /--extension-process\b/.test(commandLine!) ? "확장 프로그램" : "탭·페이지";
  if (type === "gpu-process") return "GPU";
  if (type === "crashpad-handler") return "오류 보고";
  if (type === "utility") {
    const sub = commandLine!.match(/--utility-sub-type=([\w.]+)/)?.[1] ?? "";
    return UTILITY_ROLES.find(([pattern]) => pattern.test(sub))?.[1] ?? "유틸리티";
  }
  return type;
}

function appLabel(name: string): string {
  return APP_LABELS[name.toLowerCase()] ?? name.replace(/\.exe$/i, "");
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

function makeGroup(
  base: Pick<ProcessGroup, "id" | "kind" | "label" | "detail">,
  rows: ProcessRow[],
  killable: boolean,
): ProcessGroup {
  const processes = [...rows].sort((a, b) => b.cpuPercent - a.cpuPercent || b.memoryBytes - a.memoryBytes);
  const hasGpu = processes.some((row) => row.gpuPercent !== null);
  return {
    ...base,
    cpuPercent: round1(processes.reduce((sum, row) => sum + row.cpuPercent, 0)),
    memoryBytes: processes.reduce((sum, row) => sum + row.memoryBytes, 0),
    gpuPercent: hasGpu ? round1(Math.min(100, processes.reduce((sum, row) => sum + (row.gpuPercent ?? 0), 0))) : null,
    orphanCount: processes.filter((row) => row.orphan).length,
    killable,
    processes,
  };
}

/**
 * Turns the flat process table into the list's lines: one per MCW session with everything under it,
 * one for MCW itself, and one per executable for the rest. A parent link counts only when the parent
 * is older than the child, since Windows reuses pids and never clears a dead parent's.
 */
export function buildProcessGroups(all: readonly SampledProcess[], context: GroupingContext): ProcessGroup[] {
  // Pid 0 is the idle "process": the time nobody used, not something to list.
  const processes = all.filter((process) => process.pid !== 0);
  const byPid = new Map(processes.map((process) => [process.pid, process]));
  const children = new Map<number, SampledProcess[]>();
  const hasLiveParent = (process: SampledProcess): boolean => {
    const parent = byPid.get(process.parentPid);
    return Boolean(parent && parent.pid !== process.pid && parent.createdAt <= process.createdAt);
  };
  for (const process of processes) {
    if (!hasLiveParent(process)) continue;
    const list = children.get(process.parentPid) ?? [];
    list.push(process);
    children.set(process.parentPid, list);
  }

  const owner = new Map<number, string>();
  const claim = (rootPid: number, ownerId: string): SampledProcess[] => {
    const claimed: SampledProcess[] = [];
    const queue = byPid.has(rootPid) ? [byPid.get(rootPid)!] : [];
    while (queue.length > 0) {
      const process = queue.shift()!;
      if (owner.has(process.pid)) continue;
      owner.set(process.pid, ownerId);
      claimed.push(process);
      queue.push(...(children.get(process.pid) ?? []));
    }
    return claimed;
  };

  const row = (process: SampledProcess, extra: Partial<ProcessRow> = {}): ProcessRow => ({
    pid: process.pid,
    name: process.name,
    createdAt: process.createdAt,
    cpuPercent: round1(process.cpuPercent),
    memoryBytes: process.memoryBytes,
    gpuPercent: process.gpuPercent === null ? null : round1(process.gpuPercent),
    killable: !isProtectedProcess(process),
    ...extra,
  });

  const groups: ProcessGroup[] = [];

  // Sessions first, so the app's own tree below is what is left of it.
  for (const session of context.sessions) {
    const claimed = claim(session.pid, `session:${session.id}`);
    if (claimed.length === 0) continue;
    const rows = claimed.map((process) => {
      const role = process.pid === session.pid ? "세션" : chromiumRole(process.commandLine) ?? undefined;
      // The session's own process ends through the session, not on its own row.
      return row(process, { ...(role ? { role } : {}), ...(process.pid === session.pid ? { killable: false } : {}) });
    });
    groups.push(makeGroup({ id: `session:${session.id}`, kind: "session", label: session.label, detail: session.agent }, rows, true));
  }

  const own = claim(context.ownPid, "self");
  if (own.length > 0) {
    const rows = own.map((process) => {
      const role = process.pid === context.ownPid ? "본체" : chromiumRole(process.commandLine);
      return row(process, { killable: false, ...(role ? { role } : {}) });
    });
    groups.push(makeGroup({ id: "self", kind: "self", label: "멀티 터미널 작업기" }, rows, false));
  }

  // What an ended session started: its direct children still say so, and so does everything under them.
  const leftBy = new Map<number, string>();
  for (const process of processes) {
    if (owner.has(process.pid) || hasLiveParent(process)) continue;
    const ended = context.ended.find((session) => session.pid === process.parentPid && process.createdAt <= session.endedAt);
    if (!ended) continue;
    const queue = [process];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (owner.has(next.pid) || leftBy.has(next.pid)) continue;
      leftBy.set(next.pid, ended.label);
      queue.push(...(children.get(next.pid) ?? []));
    }
  }

  const apps = new Map<string, SampledProcess[]>();
  for (const process of processes) {
    if (owner.has(process.pid)) continue;
    const key = process.name.toLowerCase();
    const list = apps.get(key) ?? [];
    list.push(process);
    apps.set(key, list);
  }
  for (const [key, members] of apps) {
    const chromium = members.some((process) => chromiumRole(process.commandLine) !== null);
    const rows = members.map((process) => {
      const role = chromiumRole(process.commandLine) ?? (chromium ? "본체" : null);
      const sessionLabel = leftBy.get(process.pid);
      const orphan: ProcessOrphan | null = sessionLabel
        ? { kind: "left", sessionLabel }
        : DEV_TOOL_NAMES.has(key) && !hasLiveParent(process)
          ? { kind: "guess" }
          : null;
      return row(process, { ...(role ? { role } : {}), ...(orphan ? { orphan } : {}) });
    });
    groups.push(makeGroup({ id: `app:${key}`, kind: "app", label: appLabel(members[0]!.name) }, rows, rows.some((item) => item.killable)));
  }

  return groups.sort((a, b) => b.cpuPercent - a.cpuPercent || b.memoryBytes - a.memoryBytes);
}
