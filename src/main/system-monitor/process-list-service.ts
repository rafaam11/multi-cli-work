import type { ProcessKillRequest, ProcessKillResult, ProcessListSnapshot } from "../../shared/system-monitor-types";
import { buildProcessGroups, type EndedSession, type LiveSession } from "./process-groups";
import type { KillOutcome, KillTarget } from "./process-kill";
import type { ProcessSample } from "./process-sampler";

export interface ProcessListOptions {
  supported: boolean;
  sampler: {
    start(onSample: (sample: ProcessSample) => void, onStopped: () => void): void;
    stop(): void;
    readonly running: boolean;
  };
  /** Sessions whose process is alive now. */
  sessions(): LiveSession[];
  ownPid: number;
  runKill(targets: KillTarget[], tree: boolean): Promise<KillOutcome[]>;
  stopSession(sessionId: string): Promise<void>;
  now(): number;
  /** The list closes itself when the window has not asked for it this long. */
  idleMs?: number;
}

/** How many ended sessions are remembered, for naming what they left running. */
const ENDED_LIMIT = 100;
/** The tick that notices a session ending runs every couple of seconds; allow for it. */
const ENDED_SLACK_MS = 5_000;

/**
 * The process list behind the title bar's gauge. It samples only while the list is open, and the
 * window must keep asking: a renderer that reloaded or crashed would otherwise leave the helper
 * running for nobody.
 */
export class ProcessListService {
  private readonly listeners = new Set<(snapshot: ProcessListSnapshot) => void>();
  private snapshot: ProcessListSnapshot | null = null;
  private lastAsked = 0;
  private live = new Map<string, LiveSession>();
  private ended: EndedSession[] = [];

  constructor(private readonly options: ProcessListOptions) {}

  onChange(listener: (snapshot: ProcessListSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Opens the list, or says it is still wanted. Returns the last reading, if there is one. */
  open(): ProcessListSnapshot | null {
    if (!this.options.supported) return null;
    this.lastAsked = this.options.now();
    if (!this.options.sampler.running) {
      this.options.sampler.start(
        (sample) => this.publish(sample),
        () => undefined,
      );
    }
    return this.snapshot;
  }

  close(): void {
    this.options.sampler.stop();
    this.snapshot = null;
  }

  /**
   * Rides the totals timer: remembers sessions as they end, and closes a list nobody asks for.
   * A session's pid is all that links what it started back to it once it is gone.
   */
  tick(): void {
    if (!this.options.supported) return;
    const now = this.options.now();
    const current = new Map(this.options.sessions().map((session) => [session.id, session]));
    for (const [id, session] of this.live) {
      if (current.get(id)?.pid === session.pid) continue;
      this.ended.push({ label: session.label, pid: session.pid, endedAt: now + ENDED_SLACK_MS });
    }
    if (this.ended.length > ENDED_LIMIT) this.ended = this.ended.slice(-ENDED_LIMIT);
    this.live = current;
    if (this.options.sampler.running && now - this.lastAsked > (this.options.idleMs ?? 30_000)) this.close();
  }

  async kill(request: ProcessKillRequest): Promise<ProcessKillResult> {
    const snapshot = this.snapshot;
    if (!snapshot) return { ok: false, failed: [] };
    if (request.kind === "process") {
      const row = snapshot.groups.flatMap((group) => group.processes).find((item) => item.pid === request.pid && item.createdAt === request.createdAt);
      if (!row) return { ok: false, failed: [{ pid: request.pid, reason: "gone" }] };
      if (!row.killable) return { ok: false, failed: [{ pid: row.pid, reason: "protected" }] };
      return this.result(await this.options.runKill([{ pid: row.pid, createdAt: row.createdAt }], false), false);
    }
    const group = snapshot.groups.find((item) => item.id === request.groupId);
    if (!group) return { ok: false, failed: [] };
    if (!group.killable || group.kind === "self") return { ok: false, failed: group.processes.map((row) => ({ pid: row.pid, reason: "protected" as const })) };
    if (group.kind === "session") {
      await this.options.stopSession(group.id.slice("session:".length));
      return { ok: true, failed: [] };
    }
    const targets = group.processes.filter((row) => row.killable).map((row) => ({ pid: row.pid, createdAt: row.createdAt }));
    // Ending one process with its tree often takes the next target with it; that is not a failure.
    return this.result(await this.options.runKill(targets, true), true);
  }

  private result(outcomes: KillOutcome[], goneIsFine: boolean): ProcessKillResult {
    const failed = outcomes.flatMap((outcome) =>
      outcome.status === "ok" || (goneIsFine && outcome.status === "gone") ? [] : [{ pid: outcome.pid, reason: outcome.status }],
    );
    return { ok: failed.length === 0, failed };
  }

  private publish(sample: ProcessSample): void {
    const groups = buildProcessGroups(sample.processes, {
      sessions: this.options.sessions(),
      ended: this.ended,
      ownPid: this.options.ownPid,
    });
    this.snapshot = { sampledAt: new Date(sample.at).toISOString(), gpuPercent: sample.gpuPercent, groups };
    for (const listener of this.listeners) listener(this.snapshot);
  }
}
