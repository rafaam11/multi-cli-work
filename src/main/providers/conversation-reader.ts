import type { RemoteConversation } from "../../shared/remote-conversation-types";
import { CONVERSATION_ITEMS_MAX, CONVERSATION_TEXT_MAX } from "../../shared/remote-conversation-types";
import { ConversationBuilder, type ConversationFormat } from "./conversation-parser";
import { defaultTranscriptIo, type TranscriptIo } from "./transcript-tail";
import { isZstdPath } from "./zstd";

/** Transcripts pass 100 MB, so only the end is read: this much first, more while it holds too little talk. */
const FIRST_WINDOW = 1024 * 1024;
const LAST_WINDOW = 16 * 1024 * 1024;
const NEWLINE = 0x0a;

/** Follows one session's transcript, reading only what was appended since the last call. */
export class ConversationReader {
  private state: { path: string; offset: number; mtimeMs: number; rest: Buffer; builder: ConversationBuilder; partial: boolean } | null = null;

  constructor(
    private readonly format: ConversationFormat,
    private readonly io: TranscriptIo = defaultTranscriptIo,
    private readonly windows = { first: FIRST_WINDOW, last: LAST_WINDOW },
  ) {}

  /** Null when there is no readable transcript. */
  async read(path: string): Promise<RemoteConversation | null> {
    if (isZstdPath(path)) return null;
    const stat = await this.io.stat(path).catch(() => null);
    if (!stat?.isFile()) return null;
    const { size, mtimeMs } = stat;
    let state = this.state;
    if (!state || state.path !== path || size < state.offset || mtimeMs < state.mtimeMs || size - state.offset > this.windows.last) {
      state = await this.fromEnd(path, size, mtimeMs);
      this.state = state;
    } else if (size > state.offset) {
      const chunk = await this.io.read(path, state.offset, size - state.offset);
      state.offset += chunk.length;
      state.mtimeMs = mtimeMs;
      state.rest = feed(state.builder, Buffer.concat([state.rest, chunk]));
    }
    const { planPath } = state.builder;
    return state.builder.build(state.partial, planPath && (await this.planNow(planPath)));
  }

  /** The plan file's text, or null when it is gone. One character past what is sent, in UTF-8's longest form, is enough. */
  private async planNow(path: string): Promise<string | null> {
    const stat = await this.io.stat(path).catch(() => null);
    if (!stat?.isFile()) return null;
    const bytes = await this.io.read(path, 0, Math.min(stat.size, (CONVERSATION_TEXT_MAX + 1) * 4)).catch(() => null);
    return bytes && bytes.toString("utf8");
  }

  private async fromEnd(path: string, size: number, mtimeMs: number) {
    for (let window = this.windows.first; ; window *= 4) {
      const length = Math.min(size, window, this.windows.last);
      const start = size - length;
      let chunk = await this.io.read(path, start, length);
      const offset = start + chunk.length;
      // The first line is cut unless reading starts at the top of the file.
      if (start > 0) chunk = chunk.subarray(chunk.indexOf(NEWLINE) + 1 || chunk.length);
      const builder = new ConversationBuilder(this.format);
      const rest = feed(builder, chunk);
      if (start === 0 || length >= this.windows.last || builder.count >= CONVERSATION_ITEMS_MAX) {
        return { path, offset, mtimeMs, rest, builder, partial: start > 0 };
      }
    }
  }
}

/** Feeds the complete lines and returns the unfinished one, as bytes so a split character survives. */
function feed(builder: ConversationBuilder, bytes: Buffer): Buffer {
  const end = bytes.lastIndexOf(NEWLINE);
  if (end < 0) return bytes;
  for (const line of bytes.subarray(0, end).toString("utf8").split("\n")) builder.push(line);
  return Buffer.from(bytes.subarray(end + 1));
}
