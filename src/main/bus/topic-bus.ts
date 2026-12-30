/**
 * The session bus: what the app knows about its sessions, published under topic names so that
 * whoever needs one piece (the peer digest, a session waiting on another, an agent's `jk_sub`)
 * subscribes to that piece only. Topics look like Zenoh key expressions — `session/<id>/status`,
 * `note/build` — and `*` stands for exactly one segment.
 *
 * Every topic keeps its last value, so a subscriber that arrives late can still read the present
 * state. Nothing here is persisted: an app restart starts with an empty bus.
 */

export interface TopicSample {
  topic: string;
  value: unknown;
  /** Milliseconds since the epoch. */
  at: number;
}

export interface SubscribeOptions {
  /** Unsubscribes itself after the first sample. */
  once?: boolean;
}

interface Subscription {
  pattern: string[];
  listener: (sample: TopicSample) => void;
  once: boolean;
}

const SEGMENT = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_SEGMENTS = 6;

function segments(expression: string, allowWildcard: boolean): string[] {
  const parts = expression.split("/");
  if (parts.length > MAX_SEGMENTS) throw new Error(`토픽은 ${MAX_SEGMENTS}단계까지입니다: ${expression}`);
  for (const part of parts) {
    if (allowWildcard && part === "*") continue;
    if (!SEGMENT.test(part)) throw new Error(`토픽 이름이 올바르지 않습니다: ${expression}`);
  }
  return parts;
}

function matches(pattern: string[], topic: string[]): boolean {
  return pattern.length === topic.length && pattern.every((part, index) => part === "*" || part === topic[index]);
}

export function isTopicName(value: string): boolean {
  try {
    segments(value, false);
    return true;
  } catch {
    return false;
  }
}

export function isTopicPattern(value: string): boolean {
  try {
    segments(value, true);
    return true;
  } catch {
    return false;
  }
}

export class TopicBus {
  private readonly latched = new Map<string, TopicSample>();
  private readonly subscriptions = new Set<Subscription>();

  constructor(private readonly now: () => number = Date.now) {}

  publish(topic: string, value: unknown): TopicSample {
    const parts = segments(topic, false);
    const sample: TopicSample = { topic, value, at: this.now() };
    this.latched.set(topic, sample);
    for (const subscription of [...this.subscriptions]) {
      if (!matches(subscription.pattern, parts)) continue;
      if (subscription.once) this.subscriptions.delete(subscription);
      // One subscriber's failure must not keep the sample from the others.
      try {
        subscription.listener(sample);
      } catch (error) {
        console.error(`Topic listener failed for ${topic}`, error);
      }
    }
    return sample;
  }

  subscribe(pattern: string, listener: (sample: TopicSample) => void, options: SubscribeOptions = {}): () => void {
    const subscription: Subscription = { pattern: segments(pattern, true), listener, once: options.once === true };
    this.subscriptions.add(subscription);
    return () => this.subscriptions.delete(subscription);
  }

  /** The last value of every topic the pattern matches, oldest first. */
  last(pattern: string): TopicSample[] {
    const parts = segments(pattern, true);
    return [...this.latched.values()]
      .filter((sample) => matches(parts, sample.topic.split("/")))
      .sort((left, right) => left.at - right.at);
  }

  /** Drops the remembered values under a pattern — a removed session's topics, an expired note. */
  forget(pattern: string): void {
    const parts = segments(pattern, true);
    for (const topic of [...this.latched.keys()]) {
      if (matches(parts, topic.split("/"))) this.latched.delete(topic);
    }
  }
}
