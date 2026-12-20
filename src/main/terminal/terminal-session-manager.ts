import type { StatusAdapter } from "../../shared/agent-types";
import type {
  TerminalAttachment,
  TerminalLaunchSpec,
  TerminalSession,
  TerminalStatus,
  TerminalWorkerEvent,
} from "../../shared/terminal-types";
import { ReplayModeTracker, sizeMarker } from "../../shared/terminal-replay";
import { compactTerminalReplay } from "../../shared/compact-terminal-replay";
import { tailOnUtf8Boundary } from "../utf8";
import { FirstRunDialogWatcher } from "./first-run-dialog";
import { createOscCwdScanner, type OscCwdScanner } from "./osc-cwd";
import { createOscStatusScanner, type OscStatusScanner } from "./osc-status";

/** ConEmu's numbered OSC 9 commands: `4;3;` (progress), `9;C:\dev` (cwd), a bare `5`… */
const CONEMU_OSC9_COMMAND = /^\d+(;|$)/;

export interface ManagedPty {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
}

interface PtySpawnOptions {
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

export interface ManagedPtyFactory {
  spawn(executable: string, args: string[], options: PtySpawnOptions): ManagedPty;
}

/**
 * The unit the ring drops output in. A restored log arrives as one string; held whole, the first
 * byte over the limit would discard the entire history instead of its oldest part.
 */
const RING_CHUNK_CHARS = 64 * 1024;

export class OutputRingBuffer {
  private readonly chunks: string[] = [];
  private readonly modes = new ReplayModeTracker();
  /** Of the chunks. The small preamble in front of them is not counted against the limit. */
  private bytes = 0;
  private bytesSinceCompaction = 0;

  constructor(private readonly maxBytes: number) {}

  append(data: string): void {
    let start = 0;
    while (start < data.length) {
      let end = Math.min(start + RING_CHUNK_CHARS, data.length);
      // Dropping a chunk that ends on half a surrogate pair would leave the other half to start the replay.
      const lastUnit = data.charCodeAt(end - 1);
      if (end < data.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff) end -= 1;
      this.push(data.slice(start, end));
      start = end;
    }
  }

  private push(data: string): void {
    this.chunks.push(data);
    this.bytes += Buffer.byteLength(data);
    this.bytesSinceCompaction += Buffer.byteLength(data);
    if (this.bytes <= this.maxBytes) return;
    if (this.bytesSinceCompaction >= Math.max(1, Math.min(256 * 1024, this.maxBytes / 4))) {
      this.bytesSinceCompaction = 0;
      const original = this.chunks.join("");
      const compact = this.modes.canCompact() ? compactTerminalReplay(original, this.modes.columns()) : original;
      if (compact.length < original.length) {
        this.chunks.length = 0;
        for (let start = 0; start < compact.length;) {
          let end = Math.min(start + RING_CHUNK_CHARS, compact.length);
          const last = compact.charCodeAt(end - 1);
          if (end < compact.length && last >= 0xd800 && last <= 0xdbff) end--;
          this.chunks.push(compact.slice(start, end));
          start = end;
        }
        this.bytes = Buffer.byteLength(compact);
      }
    }
    while (this.bytes > this.maxBytes && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.bytes -= Buffer.byteLength(dropped);
      this.modes.feed(dropped);
    }
    if (this.bytes > this.maxBytes) {
      const whole = Buffer.from(this.chunks[0]);
      const tail = tailOnUtf8Boundary(whole, this.maxBytes);
      this.modes.feed(whole.subarray(0, whole.length - tail.length).toString("utf8"));
      this.chunks[0] = tail.toString("utf8");
      this.bytes = tail.length;
    }
    const first = this.modes.consumeOpenSequence(this.chunks[0]);
    this.bytes -= Buffer.byteLength(this.chunks[0]) - Buffer.byteLength(first);
    this.chunks[0] = first;
  }

  toString(): string {
    return this.modes.preamble() + this.chunks.join("");
  }
}

interface SessionRecord {
  generation?: string;
  subscriptions: Array<{ dispose(): void }>;
  stopRequested: boolean;
  session: TerminalSession;
  statusAdapter: StatusAdapter;
  pty: ManagedPty;
  output: OutputRingBuffer;
  controlBuffer: string;
  /** Present only for an `osc7501` session. */
  statusScanner?: OscStatusScanner;
  /** Present only for plain shell sessions (PowerShell / Bash, non-tool) to track `cd` via OSC 9;9 / OSC 7. */
  cwdScanner?: OscCwdScanner;
  /** Whether an `osc7501` session has started a turn yet; idle before one is not a finished turn. */
  turnStarted: boolean;
  title: string | null;
  outputSequence: number;
  /** The size last recorded in the replay. */
  cols: number;
  rows: number;
}

export class TerminalSessionManager {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly dialogs = new FirstRunDialogWatcher();

  constructor(
    private readonly factory: ManagedPtyFactory,
    private readonly publish: (event: TerminalWorkerEvent) => void,
    private readonly maxReplayBytes = 5 * 1024 * 1024,
  ) {}

  create(spec: TerminalLaunchSpec): TerminalSession {
    const existing = this.sessions.get(spec.sessionId);
    if (existing?.session.status === "exited") this.release(spec.sessionId, existing.generation);
    else if (existing) throw new Error(`Terminal session already exists: ${spec.sessionId}`);
    const pty = this.factory.spawn(spec.executable, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      cols: spec.cols,
      rows: spec.rows,
    });
    const session: TerminalSession = {
      id: spec.sessionId,
      projectId: spec.projectId,
      tool: spec.tool,
      kind: spec.kind,
      cwd: spec.cwd,
      providerConversationId: spec.providerConversationId ?? null,
      status: "starting",
      pid: pty.pid,
      createdAt: spec.createdAt,
      updatedAt: spec.createdAt,
      exitCode: null,
    };
    const record: SessionRecord = {
      generation: spec.generation,
      subscriptions: [],
      stopRequested: false,
      session,
      statusAdapter: spec.statusAdapter,
      pty,
      output: new OutputRingBuffer(this.maxReplayBytes),
      controlBuffer: "",
      ...(spec.statusAdapter === "osc7501" ? { statusScanner: createOscStatusScanner() } : {}),
      ...((spec.kind === "powershell" || spec.kind === "bash") && !spec.tool ? { cwdScanner: createOscCwdScanner() } : {}),
      turnStarted: false,
      title: null,
      outputSequence: 0,
      cols: spec.cols,
      rows: spec.rows,
    };
    if (spec.initialReplay) record.output.append(spec.initialReplay);
    this.sessions.set(session.id, record);
    this.recordSize(record, spec.cols, spec.rows);
    record.subscriptions.push(pty.onData((data) => {
      if (this.sessions.get(session.id) !== record) return;
      record.outputSequence += 1;
      record.output.append(data);
      record.session.updatedAt = new Date().toISOString();
      this.dialogs.observe(session.id, data);
      this.publishEvent(record, { type: "data", sessionId: session.id, data, sequence: record.outputSequence });
      if (record.session.status === "starting") this.setStatus(record, "idle");
      if (record.statusAdapter === "osc9") this.applyOsc9Notifications(record, data);
      if (record.statusScanner) this.applyOscStatusReports(record, data);
      if (record.cwdScanner) {
        for (const nextCwd of record.cwdScanner.scan(data)) {
          if (nextCwd && nextCwd !== record.session.cwd) {
            record.session.cwd = nextCwd;
            this.publishEvent(record, { type: "cwd", sessionId: session.id, cwd: nextCwd });
          }
        }
      }
    }));
    record.subscriptions.push(pty.onExit(({ exitCode, signal }) => {
      if (this.sessions.get(session.id) !== record) return;
      record.session.exitCode = exitCode;
      record.session.updatedAt = new Date().toISOString();
      this.setStatus(record, "exited");
      this.publishEvent(record, { type: "exit", sessionId: session.id, exitCode, signal });
    }));
    this.publishEvent(record, { type: "status", sessionId: session.id, status: "starting" });
    return { ...session };
  }

  attach(sessionId: string): TerminalAttachment {
    const record = this.requireSession(sessionId);
    return { session: { ...record.session }, replay: record.output.toString(), sequence: record.outputSequence };
  }

  write(sessionId: string, data: string): void {
    const record = this.requireSession(sessionId);
    record.pty.write(data);
    const enter = /[\r\n]/.test(data);
    // An Enter on a first-run dialog answers it; no turn starts, so none would ever end.
    if (enter && this.dialogs.isUp(sessionId)) {
      this.dialogs.answered(sessionId);
      return;
    }
    // Submitting a prompt means the agent is now working — but only say so for an agent that has a
    // way back out. A `signals` agent reports nothing of its own, so marking it working would strand
    // it there; it stays idle, which is the honest answer when we cannot tell.
    if (record.statusAdapter !== "signals" && enter) this.setStatus(record, "working");
  }

  resize(sessionId: string, cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1) {
      throw new Error("Terminal dimensions are invalid");
    }
    const record = this.requireSession(sessionId);
    if (record.session.status === "exited") return;
    try {
      record.pty.resize(cols, rows);
    } catch (error) {
      // ConPTY closes its handles before onExit is delivered, so a pane resize racing a process that
      // just quit (e.g. a resume whose CLI failed to start) lands here. There is nothing to resize.
      if (error instanceof Error && /already exited/i.test(error.message)) return;
      throw error;
    }
    if (cols !== record.cols || rows !== record.rows) this.recordSize(record, cols, rows);
  }

  stop(sessionId: string): void {
    const record = this.requireSession(sessionId);
    if (record.session.status === "exited" || record.stopRequested) return;
    // ConPTY closes native handles before onExit is delivered. Repeating kill in that gap can
    // corrupt the worker heap, so stop + explicit release share a single successful kill.
    record.pty.kill();
    record.stopRequested = true;
  }

  release(sessionId: string, generation?: string, force = false): void {
    const record = this.sessions.get(sessionId);
    if (!record || record.generation !== generation) return;
    if (!force && record.session.status !== "exited") return;
    this.stop(sessionId);
    this.sessions.delete(sessionId);
    this.dialogs.forget(sessionId);
    for (const subscription of record.subscriptions) subscription.dispose();
    record.subscriptions.length = 0;
  }

  /**
   * Recorded here rather than in main, which would race the pipe: output the PTY produced at the old
   * size can still be on its way there, and would end up behind the record of the new size.
   */
  private recordSize(record: SessionRecord, cols: number, rows: number): void {
    record.cols = cols;
    record.rows = rows;
    record.output.append(sizeMarker(cols, rows));
    this.publishEvent(record, { type: "size", sessionId: record.session.id, cols, rows });
  }

  private publishEvent(record: SessionRecord, event: TerminalWorkerEvent): void {
    this.publish(record.generation ? { ...event, generation: record.generation } : event);
  }

  private requireSession(sessionId: string): SessionRecord {
    const record = this.sessions.get(sessionId);
    if (!record) throw new Error(`Unknown terminal session: ${sessionId}`);
    return record;
  }

  private setStatus(record: SessionRecord, status: TerminalStatus): void {
    if (record.session.status === status) return;
    record.session.status = status;
    record.session.updatedAt = new Date().toISOString();
    this.publishEvent(record, { type: "status", sessionId: record.session.id, status });
  }

  /**
   * OSC 9 is a desktop-notification escape sequence. Codex is configured to emit one when a turn
   * ends or an approval is wanted; any agent whose CLI emits them can opt in the same way.
   * ConEmu reuses OSC 9 for numbered commands (`9;4;…` progress, `9;9;…` cwd); those carry a bare
   * number before the first `;` and are not notifications.
   */
  private applyOsc9Notifications(record: SessionRecord, data: string): void {
    record.controlBuffer = `${record.controlBuffer}${data}`.slice(-2_048);
    const notificationPattern = /\u001b\]9;([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g;
    let match: RegExpExecArray | null;
    let consumed = 0;
    while ((match = notificationPattern.exec(record.controlBuffer)) !== null) {
      consumed = notificationPattern.lastIndex;
      const message = match[1].trim().toLocaleLowerCase("en-US");
      if (CONEMU_OSC9_COMMAND.test(message)) continue;
      if (message.includes("approval-requested") || message.includes("approval requested")) {
        this.setStatus(record, "awaiting-approval");
      } else if (message) {
        this.setStatus(record, "awaiting-input");
      }
    }
    if (consumed > 0) record.controlBuffer = record.controlBuffer.slice(consumed);
  }

  /**
   * OSC 7501 reports say outright what the CLI is doing. A turn ends with `done` and then `idle`; both
   * mean the session waits for input. Before the first turn, `idle` is plain idle, and a `blocked` on
   * sign-in is the CLI checking its login at start-up, which resolves without anyone answering.
   */
  private applyOscStatusReports(record: SessionRecord, data: string): void {
    for (const report of record.statusScanner!.scan(data)) {
      if (report.title && report.title !== record.title) {
        record.title = report.title;
        this.publishEvent(record, { type: "title", sessionId: record.session.id, title: report.title });
      }
      switch (report.state) {
        case "working":
          record.turnStarted = true;
          this.setStatus(record, "working");
          break;
        case "blocked":
          if (report.kind === "auth" && !record.turnStarted) break;
          this.setStatus(record, "awaiting-approval");
          break;
        case "done":
        case "error":
          this.setStatus(record, "awaiting-input");
          break;
        case "idle":
          if (record.turnStarted) {
            if (record.session.status !== "awaiting-input") this.setStatus(record, "awaiting-input");
          } else {
            this.setStatus(record, "idle");
          }
          break;
      }
    }
  }
}
