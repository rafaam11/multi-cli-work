import { StringDecoder } from "node:string_decoder";

/** The connection is gone: the browser exited, or the pipe was closed on purpose. */
export class CdpClosedError extends Error {}

export interface CdpEvent {
  method: string;
  params: Record<string, any>;
  sessionId?: string;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout> | null;
}

const CLOSED_MESSAGE = "브라우저와의 연결이 끊겼습니다.";

/**
 * A DevTools-protocol client over Chrome's `--remote-debugging-pipe`: JSON messages, UTF-8, each
 * ended by a NUL byte. No port is opened, so nothing but the process holding these two streams
 * can talk to the browser.
 */
export class CdpPipe {
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(event: CdpEvent) => void>();
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";
  private closedReason: string | null = null;

  constructor(
    private readonly writable: NodeJS.WritableStream,
    readable: NodeJS.ReadableStream,
  ) {
    readable.on("data", (chunk: Buffer | string) => this.receive(typeof chunk === "string" ? chunk : this.decoder.write(chunk)));
    readable.on("end", () => this.close());
    readable.on("close", () => this.close());
    readable.on("error", () => this.close());
    // Writing to a browser that has just exited raises EPIPE on the stream, not on write().
    writable.on("error", () => this.close());
  }

  get closed(): boolean {
    return this.closedReason !== null;
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs?: number): Promise<T> {
    if (this.closedReason !== null) return Promise.reject(new CdpClosedError(this.closedReason));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`브라우저가 ${Math.round(timeoutMs / 1000)}초 동안 응답하지 않았습니다(${method}).`));
          }, timeoutMs)
        : null;
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        this.writable.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
      } catch {
        this.close();
      }
    });
  }

  on(listener: (event: CdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Rejects everything pending with CdpClosedError. Safe to call twice. */
  close(reason = CLOSED_MESSAGE): void {
    if (this.closedReason !== null) return;
    this.closedReason = reason;
    const error = new CdpClosedError(reason);
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    this.listeners.clear();
  }

  private receive(text: string): void {
    this.buffer += text;
    let end: number;
    while ((end = this.buffer.indexOf("\0")) >= 0) {
      const raw = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      if (raw) this.dispatch(raw);
    }
  }

  private dispatch(raw: string): void {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof message.id === "number") {
      const entry = this.pending.get(message.id);
      if (!entry) return; // timed out earlier
      this.pending.delete(message.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(String(message.error.message ?? "CDP error")));
      else entry.resolve(message.result ?? {});
      return;
    }
    if (typeof message.method !== "string") return;
    const event: CdpEvent = { method: message.method, params: message.params ?? {}, sessionId: message.sessionId };
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // One listener's failure must not stop the stream.
      }
    }
  }
}
