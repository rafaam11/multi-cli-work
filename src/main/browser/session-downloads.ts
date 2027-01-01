import fs from "node:fs/promises";
import path from "node:path";

/**
 * Files a session's browser downloads. Chrome writes each one into a shared incoming folder under
 * a random name (`allowAndName`); when it is complete it is moved into the folder of the session
 * whose page started it. Sessions are told where a file is, never what is in it: a downloaded key
 * must not end up in a conversation.
 */

export const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;

export interface DownloadedFile {
  name: string;
  /** Where the finished file is. Null until it is complete. */
  path: string | null;
  size: number;
  state: "receiving" | "done" | "failed";
}

interface Entry extends DownloadedFile {
  sessionId: string;
  reported: boolean;
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_NAME = 120;
const safeSession = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_");

/** The name a site suggested, made safe to create inside one folder on any of the three platforms. */
export function safeFileName(suggested: string): string {
  const last = suggested.replace(/\\/g, "/").split("/").pop() ?? "";
  // eslint-disable-next-line no-control-regex
  let name = last.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/^[. ]+|[. ]+$/g, "");
  if (!name) return "download";
  if (RESERVED.test(name)) name = `_${name}`;
  if (name.length > MAX_NAME) {
    const extension = path.extname(name).slice(0, 16);
    name = name.slice(0, MAX_NAME - extension.length) + extension;
  }
  return name;
}

export class SessionDownloads {
  private readonly entries = new Map<string, Entry>();
  /** Disk work runs one piece at a time: two files of one name must not both find the name free. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly root: string) {}

  /** Where Chrome is told to put files while they arrive. */
  get incomingDir(): string {
    return path.join(this.root, "_incoming");
  }

  dirOf(sessionId: string): string {
    return path.join(this.root, safeSession(sessionId));
  }

  /** Empties the incoming folder: whatever is there was cut off by the last exit. */
  async prepare(): Promise<void> {
    await fs.rm(this.incomingDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.mkdir(this.incomingDir, { recursive: true });
  }

  owns(guid: string): boolean {
    return this.entries.has(guid);
  }

  sessionOf(guid: string): string | null {
    return this.entries.get(guid)?.sessionId ?? null;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  begin(guid: string, sessionId: string, suggestedFilename: string): void {
    this.entries.set(guid, { sessionId, name: safeFileName(suggestedFilename), path: null, size: 0, state: "receiving", reported: false });
  }

  /**
   * Chrome's progress for one download. Resolves with the finished file once it has been moved,
   * `too-big` when it should be cancelled, and null otherwise.
   */
  progress(guid: string, state: string, receivedBytes: number): Promise<{ sessionId: string; file: DownloadedFile } | "too-big" | null> {
    return this.serial(() => this.settle(guid, state, receivedBytes));
  }

  private async settle(guid: string, state: string, receivedBytes: number): Promise<{ sessionId: string; file: DownloadedFile } | "too-big" | null> {
    const entry = this.entries.get(guid);
    if (!entry || entry.state !== "receiving") return null;
    entry.size = receivedBytes;
    const incoming = path.join(this.incomingDir, guid);
    if (state === "canceled") {
      entry.state = "failed";
      await fs.rm(incoming, { force: true }).catch(() => undefined);
      return null;
    }
    if (state !== "completed") {
      if (receivedBytes <= MAX_DOWNLOAD_BYTES) return null;
      // Said once. The caller cancels it; what Chrome reports afterwards is ignored.
      entry.state = "failed";
      await fs.rm(incoming, { force: true }).catch(() => undefined);
      return "too-big";
    }
    const directory = this.dirOf(entry.sessionId);
    try {
      await fs.mkdir(directory, { recursive: true });
      entry.name = await this.freeName(directory, entry.name);
      const target = path.join(directory, entry.name);
      await fs.rename(incoming, target);
      entry.path = target;
      entry.state = "done";
    } catch {
      entry.state = "failed";
      await fs.rm(incoming, { force: true }).catch(() => undefined);
      return null;
    }
    return { sessionId: entry.sessionId, file: this.view(entry) };
  }

  list(sessionId: string): DownloadedFile[] {
    return [...this.entries.values()].filter((entry) => entry.sessionId === sessionId).map((entry) => this.view(entry));
  }

  /** Finished files the session has not been told about yet. */
  takeNew(sessionId: string): DownloadedFile[] {
    const fresh = [...this.entries.values()].filter((entry) => entry.sessionId === sessionId && entry.state === "done" && !entry.reported);
    for (const entry of fresh) entry.reported = true;
    return fresh.map((entry) => this.view(entry));
  }

  /** Every tracked file, plus what an earlier run left in the session's folder. */
  async listWithDisk(sessionId: string): Promise<DownloadedFile[]> {
    const tracked = this.list(sessionId);
    const directory = this.dirOf(sessionId);
    const names = await fs.readdir(directory).catch(() => [] as string[]);
    const known = new Set(tracked.map((file) => file.path));
    const found: DownloadedFile[] = [];
    for (const name of names.sort()) {
      const file = path.join(directory, name);
      if (known.has(file)) continue;
      const stat = await fs.stat(file).catch(() => null);
      if (stat?.isFile()) found.push({ name, path: file, size: stat.size, state: "done" });
    }
    return [...found, ...tracked];
  }

  /** Chrome is gone: what it was still receiving will never finish. */
  failReceiving(): void {
    for (const entry of this.entries.values()) {
      if (entry.state === "receiving") entry.state = "failed";
    }
  }

  /** Removes the session's files. Resolves with the downloads still arriving, for the caller to cancel. */
  forget(sessionId: string): Promise<string[]> {
    return this.serial(async () => {
      const receiving: string[] = [];
      for (const [guid, entry] of [...this.entries]) {
        if (entry.sessionId !== sessionId) continue;
        if (entry.state === "receiving") receiving.push(guid);
        this.entries.delete(guid);
        await fs.rm(path.join(this.incomingDir, guid), { force: true }).catch(() => undefined);
      }
      await fs.rm(this.dirOf(sessionId), { recursive: true, force: true }).catch(() => undefined);
      return receiving;
    });
  }

  private view(entry: Entry): DownloadedFile {
    return { name: entry.name, path: entry.path, size: entry.size, state: entry.state };
  }

  private async freeName(directory: string, name: string): Promise<string> {
    const extension = path.extname(name);
    const stem = name.slice(0, name.length - extension.length);
    for (let count = 1; ; count += 1) {
      const candidate = count === 1 ? name : `${stem} (${count})${extension}`;
      const taken = await fs.access(path.join(directory, candidate)).then(() => true, () => false);
      if (!taken) return candidate;
    }
  }
}
