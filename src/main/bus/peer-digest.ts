import fs from "node:fs/promises";
import path from "node:path";
import type { TerminalSessionView } from "../../shared/api-types";
import { writeFileAtomic } from "../storage/atomic-write";
import { buildPeerCard, isLivePeer, renderPeerDigest, type PeerCard, type PeerScope, type PeerTurns } from "./peer-directory";

/**
 * Keeps one small file per agent session — `<dir>/<sessionId>.md` — holding what its peers are
 * doing. The session's own hook reads the file when a turn starts, hands it to the CLI as extra
 * context and deletes it. A file is written again only when its content would differ from the last
 * one written, so a session is told about its peers when something changed and not every turn.
 */
export interface PeerDigestServiceOptions {
  dir: string;
  enabled(): boolean;
  sessions(): TerminalSessionView[];
  /** The session's turn record; null when recording is off or it has none. */
  turns(sessionId: string): PeerTurns;
  /** Folder id → the work project it belongs to. Folders in none are their own scope. */
  workProjectScopes(): Promise<Map<string, PeerScope>>;
  folderName(projectId: string): Promise<string | null>;
  /** Only these kinds are told about peers and shown to them. */
  isAgent(kind: string): boolean;
  /** Labels of the sessions this one is waiting on. */
  waitingOn?(sessionId: string): string[];
  /** Session id → scope key, as of the latest look: who may hear about whom. */
  onScopes?(scopes: Map<string, string>): void;
  now?(): number;
  debounceMs?: number;
  log?(message: string, error?: unknown): void;
}

const SESSION_ID = /^[a-zA-Z0-9-]+$/;

export class PeerDigestService {
  private readonly written = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private disposed = false;
  private readonly now: () => number;
  private readonly log: (message: string, error?: unknown) => void;

  constructor(private readonly options: PeerDigestServiceOptions) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((message, error) => console.error(message, error));
  }

  /** Something about a session changed; many calls in a burst make one refresh. */
  schedule(): void {
    if (this.disposed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, this.options.debounceMs ?? 300);
    this.timer.unref?.();
  }

  /** One refresh at a time; a call during a run makes exactly one more after it. */
  refresh(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.refreshOnce().catch((error) => this.log("peer digest: refresh failed", error));
        } while (this.again && !this.disposed);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  /** The cards of every live agent session, with the scope each belongs to. */
  async cards(): Promise<Array<{ card: PeerCard; scope: PeerScope | null }>> {
    const sessions = this.options.sessions().filter((session) => isLivePeer(session) && this.options.isAgent(session.kind));
    if (sessions.length === 0) return [];
    const scopes = await this.options.workProjectScopes().catch(() => new Map<string, PeerScope>());
    const folders = new Map<string, string | null>();
    const result = [];
    for (const session of sessions) {
      const projectId = session.projectId;
      if (projectId !== null && !folders.has(projectId)) {
        folders.set(projectId, await this.options.folderName(projectId).catch(() => null));
      }
      const scope = projectId === null ? null : scopes.get(projectId) ?? { key: `folder:${projectId}`, name: null };
      const folder = projectId === null ? null : folders.get(projectId) ?? null;
      result.push({ card: buildPeerCard(session, this.options.turns(session.id), folder), scope });
    }
    this.options.onScopes?.(
      new Map(result.flatMap(({ card, scope }) => (scope === null ? [] : [[card.sessionId, scope.key] as [string, string]]))),
    );
    return result;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  private async refreshOnce(): Promise<void> {
    const entries = this.options.enabled() ? await this.cards() : [];
    const live = new Set<string>();
    for (const { card, scope } of entries) {
      if (!SESSION_ID.test(card.sessionId)) continue;
      live.add(card.sessionId);
      const peers =
        scope === null
          ? []
          : entries
              .filter((other) => other.card.sessionId !== card.sessionId && other.scope?.key === scope.key)
              .map((other) => other.card);
      const digest = renderPeerDigest({
        scopeName: scope?.name ?? null,
        peers,
        waitingOn: this.options.waitingOn?.(card.sessionId) ?? [],
        now: this.now(),
      });
      const signature = digest?.signature ?? "";
      if (this.written.get(card.sessionId) === signature) continue;
      this.written.set(card.sessionId, signature);
      const target = path.join(this.options.dir, `${card.sessionId}.md`);
      if (digest === null) await fs.rm(target, { force: true });
      else {
        await fs.mkdir(this.options.dir, { recursive: true });
        await writeFileAtomic(target, digest.text, { retry: true });
      }
    }
    // Sessions that left, and everyone once the setting is off: no stale file for a later hook to read.
    for (const sessionId of [...this.written.keys()]) {
      if (live.has(sessionId)) continue;
      this.written.delete(sessionId);
      await fs.rm(path.join(this.options.dir, `${sessionId}.md`), { force: true }).catch(() => undefined);
    }
  }
}
