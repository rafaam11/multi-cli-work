import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionView } from "../../shared/api-types";
import {
  LOCAL_HANDOFF_FORMAT,
  LOCAL_HANDOFF_VERSION,
  type GitContext,
  type LocalHandoffSnapshot,
  type LocalSessionRecord,
} from "../../shared/handoff-types";
import type { TerminalEvent } from "../../shared/terminal-types";
import { HandoffService, WATCH_RETRY_MS, createTurnWatcher, type HandoffServiceOptions } from "./handoff-service";

const SID = "abcd1234-aaaa-bbbb-cccc-000000000001";
const START = Date.parse("2026-12-01T10:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const GIT: GitContext = {
  branch: "main",
  head: "abc123",
  changedFiles: [],
  changedCount: 0,
  ahead: null,
  behind: null,
  remote: null,
};

let root: string;
let turnDir: string;
let storePath: string;
let clock: number;
let sessions: TerminalSessionView[];
let listeners: Set<(event: TerminalEvent) => void>;
let watchListener: ((filename: string) => void) | null;
let watchOnError: ((error: unknown) => void) | null;
let watchCount: number;
let services: HandoffService[];

function makeSession(overrides: Partial<TerminalSessionView> = {}): TerminalSessionView {
  return {
    id: SID,
    kind: "claude",
    name: "main",
    title: null,
    status: "idle",
    cwd: "D:/work",
    projectId: null,
    providerConversationId: null,
    pid: null,
    exitCode: null,
    ...overrides,
  } as TerminalSessionView;
}

async function writeTurn(sessionId: string, kind: "prompt" | "reply", extra: Record<string, unknown>) {
  const record = {
    sessionId,
    provider: "claude",
    providerConversationId: null,
    generation: null,
    turnKey: null,
    at: new Date(clock).toISOString(),
    truncated: false,
    ...extra,
  };
  await fs.writeFile(path.join(turnDir, `${sessionId}.${kind}.json`), JSON.stringify(record), "utf8");
}

function storeRecord(overrides: Partial<LocalSessionRecord>): LocalSessionRecord {
  return {
    sessionId: "gone",
    kind: "claude",
    provider: "claude",
    label: "gone",
    status: "idle",
    cwd: "D:/old",
    projectId: null,
    providerConversationId: null,
    lastPrompt: null,
    lastReply: null,
    replyMatchesPrompt: false,
    git: null,
    updatedAt: new Date(START - DAY).toISOString(),
    closedAt: null,
    ...overrides,
  };
}

async function writeStore(records: LocalSessionRecord[]) {
  const snapshot: LocalHandoffSnapshot = {
    format: LOCAL_HANDOFF_FORMAT,
    version: LOCAL_HANDOFF_VERSION,
    writtenAt: null,
    sessions: records,
  };
  await fs.writeFile(storePath, JSON.stringify(snapshot), "utf8");
}

async function readStore(): Promise<LocalHandoffSnapshot> {
  return JSON.parse(await fs.readFile(storePath, "utf8")) as LocalHandoffSnapshot;
}

/** Real IO runs outside fake timers, so poll with setImmediate until the condition holds. */
async function until(condition: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function flush() {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
  await fs.stat(root);
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function emitCoordinator(event: TerminalEvent) {
  for (const listener of [...listeners]) listener(event);
}

function create(overrides: Partial<HandoffServiceOptions> = {}) {
  const onChange = vi.fn();
  const log = vi.fn();
  const writeFile = vi.fn((target: string, text: string) => fs.writeFile(target, text, "utf8"));
  const readGit = vi.fn(async () => GIT as GitContext | null);
  const service = new HandoffService({
    turnDir,
    storePath,
    listSessions: () => sessions,
    onCoordinatorEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onChange,
    now: () => clock,
    readGit,
    watch: (_dir, listener, onError) => {
      watchListener = listener;
      watchOnError = onError;
      watchCount += 1;
      return { close: () => undefined };
    },
    writeFile,
    log,
    ...overrides,
  });
  services.push(service);
  return { service, onChange, log, writeFile, readGit };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  root = await fs.mkdtemp(path.join(os.tmpdir(), "handoff-service-"));
  turnDir = path.join(root, "session-turns");
  storePath = path.join(root, "handoff", "local.json");
  clock = START;
  sessions = [];
  listeners = new Set();
  watchListener = null;
  watchOnError = null;
  watchCount = 0;
  services = [];
  await fs.mkdir(turnDir, { recursive: true });
  await fs.mkdir(path.dirname(storePath), { recursive: true });
});

afterEach(async () => {
  for (const service of services) await service.stop();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

describe("HandoffService", () => {
  it("refreshes a session two seconds after its turn file changes", async () => {
    sessions = [makeSession()];
    const { service, onChange } = create();
    await service.start();
    expect(service.local().sessions).toEqual([]);
    const afterStart = onChange.mock.calls.length;

    await writeTurn(SID, "prompt", { prompt: "요청 1" });
    watchListener?.(`${SID}.prompt.json`);
    await vi.advanceTimersByTimeAsync(25);
    await vi.advanceTimersByTimeAsync(1999);
    await flush();
    expect(service.local().sessions).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    await until(() => onChange.mock.calls.length > afterStart);
    expect(service.local().sessions[0].lastPrompt?.text).toBe("요청 1");
    expect((await readStore()).sessions).toEqual(service.local().sessions);
  });

  it("returns one session's record by id, or null", async () => {
    sessions = [makeSession()];
    const { service, onChange } = create();
    await service.start();
    expect(service.record(SID)).toBeNull();
    const afterStart = onChange.mock.calls.length;
    await writeTurn(SID, "prompt", { prompt: "요청 1" });
    watchListener?.(`${SID}.prompt.json`);
    await vi.advanceTimersByTimeAsync(2025);
    await until(() => onChange.mock.calls.length > afterStart);
    expect(service.record(SID)).toEqual(service.local().sessions[0]);
    expect(service.record("missing")).toBeNull();
  });

  it("records a shell pane only once it has turn files", async () => {
    sessions = [makeSession({ kind: "powershell", name: null })];
    const { service, onChange, writeFile } = create();
    await service.start();
    writeFile.mockClear();

    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    await vi.advanceTimersByTimeAsync(2000);
    await flush();
    expect(service.local().sessions).toEqual([]);
    expect(writeFile).not.toHaveBeenCalled();

    await writeTurn(SID, "prompt", { prompt: "ls" });
    const before = onChange.mock.calls.length;
    emitCoordinator({ type: "status", sessionId: SID, status: "idle" });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => onChange.mock.calls.length > before);
    expect(service.local().sessions[0]).toMatchObject({ kind: "powershell", provider: "claude" });
  });

  it("keeps the record with git null when the git reader fails", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "hello" });
    const { service } = create({ readGit: () => Promise.reject(new Error("git exploded")) });
    await service.start();
    expect(service.local().sessions).toHaveLength(1);
    expect(service.local().sessions[0].git).toBeNull();
    expect(service.local().sessions[0].lastPrompt?.text).toBe("hello");
  });

  it("closes a removed session and keeps its last values", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "keep me" });
    const { service, onChange } = create();
    await service.start();
    const before = service.local().sessions[0];
    expect(before.closedAt).toBeNull();

    sessions = [];
    clock = START + 5000;
    const calls = onChange.mock.calls.length;
    emitCoordinator({ type: "removed", sessionId: SID });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => onChange.mock.calls.length > calls);
    const after = service.local().sessions[0];
    expect(after.closedAt).toBe(new Date(START + 5000).toISOString());
    expect(after.label).toBe(before.label);
    expect(after.lastPrompt).toEqual(before.lastPrompt);
  });

  it("reconciles on start: closes vanished records and rebuilds a broken store", async () => {
    await writeStore([storeRecord({ sessionId: "gone" })]);
    const first = create();
    await first.service.start();
    expect(first.service.local().sessions[0].closedAt).toBe(new Date(START).toISOString());
    expect((await readStore()).sessions[0].closedAt).toBe(new Date(START).toISOString());
    await first.service.stop();

    await fs.writeFile(storePath, "{broken", "utf8");
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "alive" });
    const second = create();
    await second.service.start();
    const stored = await readStore();
    expect(stored.format).toBe(LOCAL_HANDOFF_FORMAT);
    expect(stored.sessions.map((record) => record.sessionId)).toEqual([SID]);
  });

  it("never throws when the store cannot be written", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "hello" });
    const { service, log } = create({ writeFile: () => Promise.reject(new Error("disk full")) });
    await expect(service.start()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    expect(service.local().sessions).toHaveLength(1);
  });

  it("prunes closed records after 14 days and keeps at most 200", async () => {
    const records: LocalSessionRecord[] = [
      storeRecord({ sessionId: "old", closedAt: new Date(START - 15 * DAY).toISOString() }),
    ];
    for (let i = 0; i < 205; i += 1) {
      records.push(
        storeRecord({
          sessionId: `r${i}`,
          updatedAt: new Date(START - DAY + i * 60_000).toISOString(),
          closedAt: new Date(START - DAY).toISOString(),
        }),
      );
    }
    await writeStore(records);
    const { service } = create();
    await service.start();
    const ids = service.local().sessions.map((record) => record.sessionId);
    expect(ids).toHaveLength(200);
    expect(ids).not.toContain("old");
    expect(ids[0]).toBe("r204");
    expect(ids).not.toContain("r4");
    expect(ids).toContain("r5");
    expect((await readStore()).sessions).toHaveLength(200);
  });

  it("serializes one session's refreshes and reruns once for a mid-refresh event", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "hello" });
    let release!: () => void;
    const gate = new Promise<GitContext | null>((resolve) => {
      release = () => resolve(GIT);
    });
    let gated = false;
    const readGit = vi.fn(() => (gated ? gate : Promise.resolve(GIT as GitContext | null)));
    const { service, onChange } = create({ readGit });
    await service.start();
    readGit.mockClear();
    gated = true;
    const calls = onChange.mock.calls.length;

    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => readGit.mock.calls.length === 1);
    emitCoordinator({ type: "status", sessionId: SID, status: "idle" });
    await vi.advanceTimersByTimeAsync(2000);
    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    await vi.advanceTimersByTimeAsync(2000);
    await flush();
    expect(readGit).toHaveBeenCalledTimes(1);

    release();
    await until(() => onChange.mock.calls.length > calls);
    await until(() => readGit.mock.calls.length === 2);
    await flush();
    expect(readGit).toHaveBeenCalledTimes(2);
  });

  it("reruns a refresh that was requested while its write is pending", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "hello" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gated = false;
    const writeFile = vi.fn((target: string, text: string) =>
      gated ? gate.then(() => fs.writeFile(target, text, "utf8")) : fs.writeFile(target, text, "utf8"),
    );
    const { service, onChange, readGit } = create({ writeFile });
    await service.start();
    readGit.mockClear();
    writeFile.mockClear();
    onChange.mockClear();
    gated = true;

    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => writeFile.mock.calls.length === 1);
    expect(readGit).toHaveBeenCalledTimes(1);

    // The first refresh is now held in its write; this event arrives mid-write.
    emitCoordinator({ type: "status", sessionId: SID, status: "idle" });
    await vi.advanceTimersByTimeAsync(2000);
    await flush();

    release();
    await until(() => onChange.mock.calls.length === 2);
    expect(readGit).toHaveBeenCalledTimes(2);
    expect(writeFile).toHaveBeenCalledTimes(2);
  });

  it("ignores turn files of sessions the coordinator does not know", async () => {
    const { service, log, writeFile } = create();
    await service.start();
    writeFile.mockClear();
    await writeTurn("stranger", "prompt", { sessionId: "stranger", prompt: "who am i" });
    watchListener?.("stranger.prompt.json");
    await vi.advanceTimersByTimeAsync(25 + 2000);
    await flush();
    expect(service.local().sessions).toEqual([]);
    expect(writeFile).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("stops cleanly with pending work and survives watcher errors", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "hello" });
    const { service, onChange, writeFile, readGit } = create();
    await service.start();
    writeFile.mockClear();
    onChange.mockClear();
    readGit.mockClear();

    await writeTurn(SID, "prompt", { prompt: "second" });
    watchListener?.(`${SID}.prompt.json`);
    await vi.advanceTimersByTimeAsync(1000);
    await service.stop();
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(readGit).not.toHaveBeenCalled();
    expect((await readStore()).sessions[0].lastPrompt?.text).toBe("second");
    expect(service.local().sessions[0].git).toEqual(GIT);

    const log = vi.fn();
    const watcher = createTurnWatcher(turnDir, () => undefined, log);
    try {
      expect(() => watcher.emit("error", new Error("x"))).not.toThrow();
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      watcher.close();
    }
  });

  it("does not start git work for a refresh whose turn read finishes after stop", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "hello" });
    const { service, readGit } = create();
    await service.start();
    readGit.mockClear();

    // Hold the turn read: it resolves only after stop() has been called.
    const realReadFile = fs.readFile;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    const spy = vi.spyOn(fs, "readFile").mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
      if (!held && String(args[0]).startsWith(turnDir)) {
        held = true;
        await gate;
      }
      return realReadFile(...args);
    });
    try {
      emitCoordinator({ type: "status", sessionId: SID, status: "working" });
      await vi.advanceTimersByTimeAsync(2000);
      await until(() => held);

      const stopping = service.stop();
      await flush();
      release();
      await stopping;
      expect(readGit).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps persisting and notifying after a change listener throws", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "first" });
    const { service, onChange, log } = create();
    await service.start();
    onChange.mockClear();
    onChange.mockImplementationOnce(() => {
      throw new Error("listener exploded");
    });

    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => onChange.mock.calls.length === 1);
    await flush();
    expect(log).toHaveBeenCalledWith("handoff: change listener failed", expect.any(Error));

    await writeTurn(SID, "prompt", { prompt: "second" });
    emitCoordinator({ type: "status", sessionId: SID, status: "idle" });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => onChange.mock.calls.length === 2);
    expect(service.local().sessions[0].lastPrompt?.text).toBe("second");
    expect((await readStore()).sessions[0].lastPrompt?.text).toBe("second");
  });

  it("waits for an in-flight refresh on stop and then stays silent", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "hello" });
    let release!: () => void;
    const gate = new Promise<GitContext | null>((resolve) => {
      release = () => resolve(GIT);
    });
    let gated = false;
    const readGit = vi.fn(() => (gated ? gate : Promise.resolve(GIT as GitContext | null)));
    const { service, onChange, writeFile } = create({ readGit });
    await service.start();
    readGit.mockClear();
    gated = true;
    writeFile.mockClear();
    onChange.mockClear();

    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => readGit.mock.calls.length === 1);

    let stopped = false;
    const stopping = service.stop().then(() => {
      stopped = true;
    });
    await flush();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls.length).toBeLessThanOrEqual(1);
    writeFile.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("refreshes at once on exit", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "hello" });
    const { service, writeFile } = create();
    await service.start();
    writeFile.mockClear();

    sessions = [makeSession({ status: "exited" })];
    emitCoordinator({ type: "status", sessionId: SID, status: "exited" });
    await until(() => writeFile.mock.calls.length === 1);
    expect(service.local().sessions[0].status).toBe("exited");
  });

  it("runs pending refreshes on stop", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "first" });
    const { service } = create();
    await service.start();

    await writeTurn(SID, "prompt", { prompt: "last words" });
    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    await vi.advanceTimersByTimeAsync(500);
    await service.stop();
    expect((await readStore()).sessions[0].lastPrompt?.text).toBe("last words");
  });

  it("reuses the last git after beginShutdown and still rereads turn files", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "first" });
    const { service, onChange, readGit } = create();
    await service.start();
    readGit.mockClear();
    onChange.mockClear();

    service.beginShutdown();
    await writeTurn(SID, "prompt", { prompt: "after shutdown began" });
    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => onChange.mock.calls.length === 1);
    expect(readGit).not.toHaveBeenCalled();
    expect(service.local().sessions[0].lastPrompt?.text).toBe("after shutdown began");
    expect(service.local().sessions[0].git).toEqual(GIT);
  });

  it("recreates the watcher thirty seconds after an error and refreshes all", async () => {
    const OTHER = "abcd1234-aaaa-bbbb-cccc-000000000002";
    sessions = [makeSession(), makeSession({ id: OTHER })];
    await writeTurn(SID, "prompt", { prompt: "one" });
    await writeTurn(OTHER, "prompt", { sessionId: OTHER, prompt: "two" });
    const { service, readGit } = create();
    await service.start();
    expect(watchCount).toBe(1);
    readGit.mockClear();

    watchOnError?.(new Error("watch failed"));
    watchOnError?.(new Error("again while pending"));
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS - 1);
    expect(watchCount).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(watchCount).toBe(2);
    await until(() => readGit.mock.calls.length === 2);
    await service.stop();
  });

  it("reschedules when recreating the watcher fails", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "one" });
    let attempts = 0;
    let onError: ((error: unknown) => void) | null = null;
    const { service, log } = create({
      watch: (_dir, _listener, handler) => {
        attempts += 1;
        if (attempts === 2) throw new Error("cannot watch");
        onError = handler;
        return { close: () => undefined };
      },
    });
    await service.start();
    expect(attempts).toBe(1);

    (onError as ((error: unknown) => void) | null)?.(new Error("watch failed"));
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS);
    expect(attempts).toBe(2);
    expect(log).toHaveBeenCalledWith("handoff: cannot recreate the turn directory watcher", expect.any(Error));
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS - 1);
    expect(attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(3);
    await service.stop();
  });

  it("flushes a session whose only pending work is a file timer", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "first" });
    const { service, writeFile } = create();
    await service.start();
    writeFile.mockClear();

    await writeTurn(SID, "prompt", { prompt: "typed just before quit" });
    watchListener?.(`${SID}.prompt.json`);
    await service.stop();
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect((await readStore()).sessions[0].lastPrompt?.text).toBe("typed just before quit");
  });

  it("refreshes a session once on stop when a session timer and a file timer are both pending", async () => {
    sessions = [makeSession()];
    await writeTurn(SID, "prompt", { prompt: "first" });
    const { service, writeFile } = create();
    await service.start();
    writeFile.mockClear();

    await writeTurn(SID, "prompt", { prompt: "both pending" });
    emitCoordinator({ type: "status", sessionId: SID, status: "working" });
    watchListener?.(`${SID}.prompt.json`);
    watchListener?.(`${SID}.reply.json`);
    await service.stop();
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect((await readStore()).sessions[0].lastPrompt?.text).toBe("both pending");
  });

  it("does not recreate the watcher after stop even with a retry pending", async () => {
    sessions = [makeSession()];
    const { service } = create();
    await service.start();
    expect(watchCount).toBe(1);

    watchOnError?.(new Error("watch failed"));
    await service.stop();
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MS * 2);
    expect(watchCount).toBe(1);
  });

  it("creates no watcher or subscription when stop begins while start is pending", async () => {
    sessions = [makeSession()];
    let stopping: Promise<void> | null = null;
    // doStart reads listSessions once after the store load; stop begins right there.
    const { service } = create({
      listSessions: () => {
        stopping ??= service.stop();
        return sessions;
      },
    });
    await service.start();
    await stopping;
    expect(watchCount).toBe(0);
    expect(listeners.size).toBe(0);
  });
});
