import fs from "node:fs/promises";
import path from "node:path";
import { RELAY_RULES_FILE } from "../../shared/assistant-compose";
import { keepsArchived, RECENT_DAYS, ROOM_DAYS } from "../../shared/assistant-rooms";
import { EMPTY_ASSISTANT_SNAPSHOT, MCW, ME, type AssistantMail, type AssistantSnapshot } from "../../shared/assistant-types";
import { extractPrompt, PROMPT_PROBLEM } from "../../shared/pc-jobs";
import { splitNote } from "../markdown-note";
import { parseMail, parseMailName } from "./mail-parse";

/** 끝난 우편이 옮겨지는 하위 폴더. */
export const ARCHIVE_FOLDER = "아카이브";
export const MAILBOX_INTERVAL_MS = 60_000;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 300;
const NOT_A_JOB = "PC에서 할 일이 아닌 우편입니다";

export interface MailboxReaderOptions {
  enabled(): boolean;
  /** 지금의 우편함 폴더. 못 찾으면 null. */
  resolve(): Promise<string | null>;
  onChange(snapshot: AssistantSnapshot, previous: AssistantSnapshot): void;
  intervalMs?: number;
  now?(): Date;
  readFile?(target: string): Promise<string>;
  log?(message: string, error?: unknown): void;
}

interface CachedMail {
  stamp: string;
  mail: AssistantMail;
}

interface Listed {
  file: string;
  archived: boolean;
  target: string;
}

/** 비서들의 우편함인지. Drive를 거친 한글 이름은 조합형일 수 있어 맞춰서 비교한다. */
export function hasRelayRules(files: readonly string[]): boolean {
  return files.some((file) => file.normalize("NFC") === RELAY_RULES_FILE);
}

/** 우편함을 주기적으로 읽어 스냅샷 하나로 들고 있는다. 리더는 읽기만 한다. 새 우편은 `MailboxWriter`가 쓴다. */
export class MailboxReader {
  private readonly now: () => Date;
  private readonly readFile: (target: string) => Promise<string>;
  private readonly log: (message: string, error?: unknown) => void;
  private current: AssistantSnapshot = EMPTY_ASSISTANT_SNAPSHOT;
  private cache = new Map<string, CachedMail>();
  private polling = false;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<AssistantSnapshot> | null = null;
  private queued: Promise<AssistantSnapshot> | null = null;

  constructor(private readonly options: MailboxReaderOptions) {
    this.now = options.now ?? (() => new Date());
    this.readFile = options.readFile ?? ((target) => fs.readFile(target, "utf8"));
    this.log = options.log ?? (() => undefined);
  }

  snapshot(): AssistantSnapshot {
    return this.current;
  }

  start(): void {
    if (this.disposed) return;
    this.polling = true;
    void this.refresh();
  }

  /** 읽는 중에 들어온 호출은 끝난 뒤 한 번만 더 읽는다. 그 사이 바뀐 설정이나 파일을 놓치지 않게. */
  refresh(): Promise<AssistantSnapshot> {
    if (this.disposed) return Promise.resolve(this.current);
    if (!this.running) {
      this.running = this.runOnce().finally(() => {
        this.running = null;
      });
      return this.running;
    }
    this.queued ??= this.running.then(() => {
      this.queued = null;
      return this.refresh();
    });
    return this.queued;
  }

  /** 도는 읽기가 끝날 때까지. 테스트용. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** 마지막 스냅샷에 있는 우편의 경로. 렌더러가 준 이름으로 다른 파일을 열 수 없게 한다. */
  pathOf(file: string): string | null {
    const mail = this.current.mails.find((candidate) => candidate.file === file);
    if (!mail || !this.current.folder) return null;
    return path.join(this.current.folder, ...(mail.archived ? [ARCHIVE_FOLDER] : []), mail.file);
  }

  /**
   * 할 일 우편의 프롬프트 전문. 스냅샷의 문단은 잘려 있으므로 원본을 지금 읽는다. 스냅샷에 있고 이 앱 앞으로 온
   * 우편만 열고, 온전한 글을 줄 수 없으면 이유를 던진다.
   */
  async promptOf(file: string): Promise<string> {
    const target = this.pathOf(file);
    const known = this.current.mails.find((mail) => mail.file === file);
    if (!target || !known) throw new Error("우편함에 없는 파일입니다");
    if (known.to !== MCW) throw new Error(NOT_A_JOB);
    const unreadable = (error: unknown): never => {
      const code = (error as NodeJS.ErrnoException)?.code ?? "unknown";
      this.log("reading a prompt failed", code);
      throw new Error(code === "ENOENT" ? "우편이 옮겨졌거나 지워졌습니다" : "우편을 읽지 못했습니다");
    };
    const stat = await fs.stat(target).catch(unreadable);
    if (stat.size > MAX_FILE_BYTES) throw new Error("우편이 너무 큽니다. 파일을 직접 여세요");
    const text = await this.readFile(target).catch(unreadable);
    const mail = parseMail({ file, archived: known.archived, text, birthtime: stat.birthtime, mtime: stat.mtime });
    if (mail?.to !== MCW) throw new Error(NOT_A_JOB);
    const prompt = extractPrompt(splitNote(text).body);
    if (prompt.state !== "ready") throw new Error(PROMPT_PROBLEM[prompt.state]);
    return prompt.text;
  }

  dispose(): void {
    this.disposed = true;
    this.polling = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async runOnce(): Promise<AssistantSnapshot> {
    try {
      const next = await this.read();
      if (this.disposed) return this.current;
      // 첫 읽기는 내용이 비어 있어도 알린다. 화면이 "아직 읽기 전"과 "꺼짐"을 가릴 수 있게.
      const changed =
        this.current.checkedAt === null ||
        JSON.stringify({ ...next, checkedAt: null }) !== JSON.stringify({ ...this.current, checkedAt: null });
      const previous = this.current;
      this.current = next;
      if (changed) this.options.onChange(next, previous);
    } catch (error) {
      this.log("reading the mailbox failed", error);
    } finally {
      this.schedule();
    }
    return this.current;
  }

  private schedule(): void {
    if (!this.polling || this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, this.options.intervalMs ?? MAILBOX_INTERVAL_MS);
  }

  private async read(): Promise<AssistantSnapshot> {
    const checkedAt = this.now().toISOString();
    if (!this.options.enabled()) {
      this.cache.clear();
      return { ...EMPTY_ASSISTANT_SNAPSHOT, checkedAt };
    }
    const folder = await this.options.resolve();
    const listed = folder ? await this.list(folder) : null;
    if (!folder || !listed) {
      this.cache.clear();
      return { ...EMPTY_ASSISTANT_SNAPSHOT, state: "missing", checkedAt };
    }

    const next = new Map<string, CachedMail>();
    let broken = 0;
    for (const item of listed.items) {
      const previous = this.cache.get(item.target);
      const read = await this.readOne(item, previous);
      if (read) next.set(item.target, read);
      else broken += 1;
    }
    this.cache = next;
    const mails = [...next.values()].map((cached) => cached.mail).sort((a, b) => a.file.localeCompare(b.file));
    return { state: "ready", folder, writable: listed.writable, checkedAt, mails, broken };
  }

  /** 우편 이름의 파일만. 폴더를 열 수 없으면 null. 같은 이름이 보관 폴더에도 있으면 옮겨진 것으로 본다. */
  private async list(folder: string): Promise<{ items: Listed[]; writable: boolean } | null> {
    const now = this.now().getTime();
    let inbox: string[];
    try {
      inbox = await fs.readdir(folder);
    } catch {
      return null;
    }
    const archive = await fs.readdir(path.join(folder, ARCHIVE_FOLDER)).catch((): string[] => []);
    const found = new Map<string, Listed>();
    for (const file of inbox) {
      if (parseMailName(file)) found.set(file, { file, archived: false, target: path.join(folder, file) });
    }
    for (const file of archive) {
      const name = parseMailName(file);
      if (!name) continue;
      const mine = name.from === ME || name.to === ME;
      if (!keepsArchived(file, mine ? ROOM_DAYS : RECENT_DAYS, now)) found.delete(file);
      else found.set(file, { file, archived: true, target: path.join(folder, ARCHIVE_FOLDER, file) });
    }
    const items = [...found.values()].sort((a, b) => b.file.localeCompare(a.file)).slice(0, MAX_FILES);
    return { items, writable: hasRelayRules(inbox) };
  }

  private async readOne(item: Listed, previous: CachedMail | undefined): Promise<CachedMail | null> {
    try {
      const stat = await fs.stat(item.target);
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      if (previous?.stamp === stamp) return previous;
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return previous ?? null;
      const mail = parseMail({
        file: item.file,
        archived: item.archived,
        text: await this.readFile(item.target),
        birthtime: stat.birthtime,
        mtime: stat.mtime,
      });
      return mail ? { stamp, mail } : null;
    } catch (error) {
      // 이름에는 일감 주제가 들어 있어 로그에 남기지 않는다.
      this.log("reading one mail failed", (error as NodeJS.ErrnoException)?.code ?? "unknown");
      return previous ?? null;
    }
  }
}
