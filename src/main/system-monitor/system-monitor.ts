import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { ProcessListSnapshot, SystemMonitorState } from "../../shared/system-monitor-types";
import type { SystemMonitorGateway } from "../ipc-gateways";
import type { LiveSession } from "./process-groups";
import { killScript, parseKillOutput, type KillOutcome, type KillTarget } from "./process-kill";
import { ProcessListService } from "./process-list-service";
import { encodePowerShell, ProcessSampler, type HelperProcess } from "./process-sampler";
import { SystemTotalsService } from "./system-totals";

const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand"];
const KILL_TIMEOUT_MS = 20_000;

function spawnHelper(script: string): HelperProcess {
  const child = spawn("powershell.exe", [...POWERSHELL_ARGS, encodePowerShell(script)], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  child.stdout.setEncoding("utf8");
  return {
    onOutput: (listener) => void child.stdout.on("data", listener),
    onExit: (listener) => {
      child.once("close", listener);
      child.once("error", listener);
    },
    kill: () => void child.kill(),
  };
}

function runKill(targets: KillTarget[], tree: boolean): Promise<KillOutcome[]> {
  if (targets.length === 0) return Promise.resolve([]);
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", [...POWERSHELL_ARGS, encodePowerShell(killScript(targets, tree))], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    const timer = setTimeout(() => child.kill(), KILL_TIMEOUT_MS);
    const finish = () => {
      clearTimeout(timer);
      resolve(parseKillOutput(output, targets));
    };
    child.once("close", finish);
    child.once("error", finish);
  });
}

/** The part of a session the monitor needs. */
export interface MonitorSession {
  id: string;
  pid: number | null;
  status: string;
  kind: string;
  name: string | null;
  title: string | null;
  cwd: string;
}

export function liveMonitorSessions(sessions: readonly MonitorSession[]): LiveSession[] {
  return sessions.flatMap((session) =>
    session.pid === null || session.status === "exited" || session.status === "error"
      ? []
      : [{ id: session.id, pid: session.pid, agent: session.kind, label: session.name || session.title || path.basename(session.cwd) || session.kind }],
  );
}

export interface SystemMonitorOptions {
  platform: NodeJS.Platform;
  enabled(): boolean;
  /** The main window is on screen and not minimized. */
  visible(): boolean;
  sessions(): MonitorSession[];
  stopSession(sessionId: string): Promise<void>;
  publishState(state: SystemMonitorState): void;
  publishProcesses(snapshot: ProcessListSnapshot): void;
}

/**
 * CPU and memory for the title bar, and the process list behind them. Windows only: elsewhere the
 * gateway reports itself unsupported and the renderer shows nothing.
 */
export function createSystemMonitor(options: SystemMonitorOptions): { gateway: SystemMonitorGateway; start(): void; stop(): void } {
  const supported = options.platform === "win32";
  const totals = new SystemTotalsService({
    supported,
    readCpus: () => os.cpus().map((cpu) => cpu.times),
    readMemory: () => ({ total: os.totalmem(), free: os.freemem() }),
    visible: () => options.enabled() && options.visible(),
    setInterval: (callback, ms) => {
      const timer = setInterval(callback, ms);
      timer.unref();
      return () => clearInterval(timer);
    },
  });
  const processes = new ProcessListService({
    supported,
    sampler: new ProcessSampler({ spawnHelper, parentPid: process.pid, cores: os.cpus().length }),
    sessions: () => liveMonitorSessions(options.sessions()),
    ownPid: process.pid,
    runKill,
    stopSession: options.stopSession,
    now: () => Date.now(),
  });
  totals.onTick(() => processes.tick());
  totals.onChange(options.publishState);
  processes.onChange(options.publishProcesses);

  return {
    gateway: {
      state: () => totals.state(),
      openProcesses: () => (options.enabled() ? processes.open() : null),
      closeProcesses: () => processes.close(),
      kill: (request) => processes.kill(request),
    },
    start: () => totals.start(),
    stop: () => {
      totals.stop();
      processes.close();
    },
  };
}
