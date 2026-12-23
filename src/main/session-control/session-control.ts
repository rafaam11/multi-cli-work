import { sameController, type HumanController, type SessionController } from "../../shared/session-control";

/** 사람이 이만큼 입력하지 않으면 제어권을 놓는다. */
export const HUMAN_IDLE_MS = 300_000;

type ControlListener = (sessionId: string, holder: SessionController | null) => void;

/**
 * 세션마다 입력하는 쪽을 하나로 정한다. 비어 있으면 먼저 입력한 사람이 갖고, 사람은 언제든 가져온다.
 * 비서에게서 가져온 세션은 사람이 돌려줄 때까지 비서가 다시 들어오지 못한다.
 */
export class SessionControl {
  private readonly holders = new Map<string, SessionController>();
  /** 사람이 비서에게서 가져온 세션과 그 작업. 돌려주면 지운다. */
  private readonly taken = new Map<string, string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<ControlListener>();
  private readonly idleMs: number;

  constructor(options: { idleMs?: number } = {}) {
    this.idleMs = options.idleMs ?? HUMAN_IDLE_MS;
  }

  holder(sessionId: string): SessionController | null {
    return this.holders.get(sessionId) ?? null;
  }

  entries(): Array<[string, SessionController]> {
    return [...this.holders];
  }

  /** 입력. 비었으면 얻고, 내 것이면 시간을 갱신한다. 남의 것이면 false. */
  input(sessionId: string, by: HumanController): boolean {
    if (!this.allows(sessionId, by)) return false;
    this.hold(sessionId, by);
    return true;
  }

  /** 중지·삭제·이름 변경처럼 입력이 아닌 조작. 할 수 있는지만 보고 제어권은 얻지 않는다. */
  allows(sessionId: string, by: HumanController): boolean {
    const holder = this.holder(sessionId);
    return holder === null || sameController(holder, by);
  }

  claim(sessionId: string, by: HumanController): void {
    const holder = this.holder(sessionId);
    if (holder?.kind === "assistant") this.taken.set(sessionId, holder.jobId);
    this.hold(sessionId, by);
  }

  releaseDevice(deviceId: string): void {
    for (const [sessionId, holder] of this.entries()) {
      if (holder.kind === "remote" && holder.deviceId === deviceId) this.release(sessionId);
    }
  }

  /** 비서 작업이 세션을 맡는다. 사람이 갖고 있거나 가져간 뒤 돌려주지 않았으면 false. */
  assign(sessionId: string, jobId: string): boolean {
    if (this.taken.has(sessionId)) return false;
    const next: SessionController = { kind: "assistant", jobId };
    const holder = this.holder(sessionId);
    if (holder !== null && !sameController(holder, next)) return false;
    this.set(sessionId, next);
    return true;
  }

  /** 비서에게 돌려준다. 가져온 적이 없거나 다른 사람이 제어 중이면 false. */
  handBack(sessionId: string, by: HumanController): boolean {
    const jobId = this.taken.get(sessionId);
    if (jobId === undefined || !this.allows(sessionId, by)) return false;
    this.taken.delete(sessionId);
    this.stopTimer(sessionId);
    this.set(sessionId, { kind: "assistant", jobId });
    return true;
  }

  assistantMayWrite(sessionId: string, jobId: string): boolean {
    return sameController(this.holder(sessionId), { kind: "assistant", jobId });
  }

  /** 프로세스가 끝났다. 사람의 제어권만 풀고, 돌려줄 비서 기록은 남긴다. */
  exited(sessionId: string): void {
    if (this.holder(sessionId)?.kind !== "assistant") this.release(sessionId);
  }

  forget(sessionId: string): void {
    this.taken.delete(sessionId);
    this.release(sessionId);
  }

  onChange(listener: ControlListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    for (const sessionId of [...this.timers.keys()]) this.stopTimer(sessionId);
    this.listeners.clear();
  }

  private hold(sessionId: string, by: HumanController): void {
    this.stopTimer(sessionId);
    const timer = setTimeout(() => this.release(sessionId), this.idleMs);
    timer.unref?.();
    this.timers.set(sessionId, timer);
    this.set(sessionId, by);
  }

  private release(sessionId: string): void {
    this.stopTimer(sessionId);
    if (this.holders.delete(sessionId)) this.notify(sessionId, null);
  }

  private set(sessionId: string, holder: SessionController): void {
    if (sameController(this.holder(sessionId), holder)) return;
    this.holders.set(sessionId, holder);
    this.notify(sessionId, holder);
  }

  private stopTimer(sessionId: string): void {
    const timer = this.timers.get(sessionId);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(sessionId);
  }

  private notify(sessionId: string, holder: SessionController | null): void {
    for (const listener of [...this.listeners]) listener(sessionId, holder);
  }
}
