import type { RemoteConversation } from "../../shared/remote-conversation-types";

/** Reads the session's conversation now; null when it has none this app can read. */
export type ConversationSource = (sessionId: string) => () => Promise<RemoteConversation | null>;
export type ConversationListener = (conversation: RemoteConversation | null) => void;

const POLL_MS = 1_000;

interface Watch {
  listeners: Set<ConversationListener>;
  timer: ReturnType<typeof setTimeout> | null;
  /** The last thing sent, as JSON. Null before the first read. */
  sent: string | null;
}

/**
 * Follows the conversations phones have open, one poll per session however many watch it, and none when nobody does.
 * Polling, not fs.watch: the CLIs append while holding the file, and Windows reports such writes unreliably.
 */
export class RemoteConversationFeed {
  private readonly watches = new Map<string, Watch>();

  constructor(
    private readonly source: ConversationSource,
    private readonly log: (message: string, error: unknown) => void = () => undefined,
  ) {}

  subscribe(sessionId: string, listener: ConversationListener): () => void {
    let watch = this.watches.get(sessionId);
    if (!watch) {
      watch = { listeners: new Set(), timer: null, sent: null };
      this.watches.set(sessionId, watch);
      void this.poll(sessionId, watch, this.source(sessionId));
    } else if (watch.sent !== null) listener(JSON.parse(watch.sent) as RemoteConversation | null);
    const own = watch;
    own.listeners.add(listener);
    return () => {
      own.listeners.delete(listener);
      if (own.listeners.size > 0 || this.watches.get(sessionId) !== own) return;
      if (own.timer) clearTimeout(own.timer);
      this.watches.delete(sessionId);
    };
  }

  private async poll(sessionId: string, watch: Watch, read: () => Promise<RemoteConversation | null>): Promise<void> {
    try {
      const conversation = await read();
      const json = JSON.stringify(conversation);
      if (json !== watch.sent) {
        watch.sent = json;
        for (const listener of [...watch.listeners]) listener(conversation);
      }
    } catch (error) {
      this.log(`conversation read failed: ${sessionId}`, error);
    }
    if (this.watches.get(sessionId) === watch) watch.timer = setTimeout(() => void this.poll(sessionId, watch, read), POLL_MS);
  }
}
