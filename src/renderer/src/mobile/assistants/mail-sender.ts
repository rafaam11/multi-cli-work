import type { SendMailInput, SendMailOutcome } from "@shared/assistant-compose";
import type { RemoteSendResult } from "@shared/remote-assistant-types";
import { applyFailure, applyOutcome, draftInput, NEW_ROOM, type DraftKey, type SendMail } from "../../orchestra/compose-store";
import type { RemoteClient, RemoteClientState } from "../remote-client";

export const LOST = "들어갔는지 확인하지 못했습니다. 그대로 다시 누르면 같은 우편이 두 통 들어가지 않습니다.";
export const LOST_EDITED =
  "앞에서 누른 우편이 들어갔는지 확인하지 못했습니다. 고쳐서 넣으면 새 우편이 됩니다. 보낸 일에서 먼저 확인하세요.";
export const UNKNOWN = "우편이 들어갔는지 알 수 없습니다. 보낸 일에 없으면 다시 넣으세요.";
export const NOT_SENT = "연결이 끊겨 넣지 못했습니다. 다시 연결되면 누르세요.";
export const EARLIER_OK = "앞에서 누른 우편은 들어갔습니다. 지금 쓴 글은 그대로 있습니다.";
export const EARLIER_PART = "앞에서 누른 우편은 일부만 들어갔습니다. 보낸 일에서 확인하세요.";
export const EARLIER_FAILED = "앞에서 누른 우편은 들어가지 않았습니다.";

const TIMEOUT_MS = 20_000;

/** 보낸 우편 한 번. run은 처음 누를 때의 값이다. 다시 눌러도 바꾸지 않아야 PC가 앞의 결과를 찾는다. */
interface Request {
  requestId: string;
  run: string;
  /** 어느 방에서 쓴 글인지. */
  draftKey: DraftKey;
  /** 그때의 글. 지금 글과 같은지 본다. */
  key: string;
}

interface PendingRequest extends Request {
  timer: ReturnType<typeof setTimeout>;
  resolve(outcome: SendMailOutcome): void;
  reject(reason: Error): void;
}

/** 방 하나의 상태. 한 방에서 잃은 우편은 다른 방에서 무엇을 보내도 그대로 기억한다. */
export interface MailSenderState {
  /** 들어갔는지 모르는 우편. 글이 그대로면 같은 번호로 다시 넣는다. */
  lost: Request | null;
  /** 글을 고친 뒤에야 알게 된 앞 우편의 결과. */
  earlier: string | null;
}

export type MailSenderStates = Readonly<Record<DraftKey, MailSenderState>>;

export const NOTHING_LOST: MailSenderState = { lost: null, earlier: null };

export const inputKey = ({ to, title, message, urgent, group, room, shared }: SendMailInput): string =>
  JSON.stringify([to, title, message, urgent, group ?? null, room ?? null, shared === true]);

export function noticeFor({ lost, earlier }: MailSenderState, key: string): string | null {
  if (!lost) return earlier;
  return lost.key === key ? LOST : LOST_EDITED;
}

/** 폰은 http로 열려 crypto.randomUUID가 없다. */
const newRequestId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** 다시 붙지 않는 상태. 같은 번호로 다시 누를 길이 없다. */
const isOver = (state: RemoteClientState): boolean => state === "unauthorized" || state === "incompatible";

/**
 * 폰에서 우편을 PC에 부탁한다. 결과를 모르면 번호를 기억해 두고, 같은 글을 다시 누를 때 그 번호를 다시 쓴다.
 * 그러면 PC가 앞의 결과를 돌려주므로 같은 우편이 두 통 들어가지 않는다. 스스로 다시 보내지는 않는다.
 */
export class MailSender {
  /** 지금 PC 앱의 번호. 목록을 받기 전에는 null이고, 그때는 새 우편을 넣지 않는다. */
  run: string | null = null;
  private states: MailSenderStates = {};
  private pending: PendingRequest | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly offs: Array<() => void>;

  constructor(
    private readonly client: Pick<RemoteClient, "state" | "send" | "onMessage" | "onState">,
    private readonly options: { onLateSent(key: DraftKey): void; timeoutMs?: number },
  ) {
    this.offs = [
      client.onMessage((message) => {
        if (message.type === "assistants-sent") this.answered(message.requestId, message.result);
      }),
      client.onState((state) => {
        if (isOver(state)) this.giveUp();
        else if (state !== "open") this.lose();
      }),
    ];
  }

  /** 그 방의 글을 넣는 길. */
  send(draftKey: DraftKey = NEW_ROOM): SendMail {
    return (input) => {
      const key = inputKey(input);
      const { lost } = this.getState(draftKey);
      this.set(draftKey, { lost, earlier: null });
      const run = lost?.key === key ? lost.run : this.run;
      if (run === null) return Promise.reject(new Error(NOT_SENT));
      const request: Request = { requestId: lost?.key === key ? lost.requestId : newRequestId(), run, draftKey, key };
      if (!this.client.send({ type: "assistants-send", requestId: request.requestId, run, mail: input })) {
        return Promise.reject(new Error(NOT_SENT));
      }
      this.set(draftKey, NOTHING_LOST);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => this.lose(), this.options.timeoutMs ?? TIMEOUT_MS);
        this.pending = { ...request, timer, resolve, reject };
      });
    };
  }

  getState(key: DraftKey = NEW_ROOM): MailSenderState {
    return this.states[key] ?? NOTHING_LOST;
  }

  getStates(): MailSenderStates {
    return this.states;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.giveUp();
    this.listeners.clear();
  }

  private set(key: DraftKey, state: MailSenderState): void {
    const before = this.getState(key);
    if (state.lost === before.lost && state.earlier === before.earlier) return;
    this.states = { ...this.states, [key]: state };
    for (const listener of this.listeners) listener();
  }

  private lostOnes(): Request[] {
    return Object.values(this.states).flatMap(({ lost }) => lost ?? []);
  }

  private takePending(): PendingRequest | null {
    const { pending } = this;
    if (pending) clearTimeout(pending.timer);
    this.pending = null;
    return pending;
  }

  private answered(requestId: string, result: RemoteSendResult): void {
    if (this.pending?.requestId === requestId) {
      const pending = this.takePending()!;
      if (result.ok) pending.resolve(result.outcome);
      else pending.reject(new Error(result.message));
      return;
    }
    const lost = this.lostOnes().find((request) => request.requestId === requestId);
    if (lost) this.answeredLate(lost, result);
  }

  /** 글이 그대로면 바로 온 답과 똑같이 처리한다. 고쳤으면 글은 두고 앞 우편의 결과만 알린다. */
  private answeredLate(lost: Request, result: RemoteSendResult): void {
    const { draftKey } = lost;
    if (inputKey(draftInput(draftKey)) !== lost.key) {
      this.set(draftKey, { lost: null, earlier: this.earlierNotice(lost, result) });
      return;
    }
    this.set(draftKey, NOTHING_LOST);
    if (!result.ok) applyFailure(new Error(result.message), draftKey);
    else if (applyOutcome(result.outcome, draftKey)) this.options.onLateSent(draftKey);
  }

  private earlierNotice(lost: Request, result: RemoteSendResult): string {
    // PC 앱이 다시 시작돼 앞의 결과를 잊었다. 들어갔는지 모르므로 PC가 준 이유를 그대로 보인다.
    if (!result.ok) return lost.run === this.run ? EARLIER_FAILED : result.message;
    const failed = result.outcome.results.filter(({ error }) => error !== null).length;
    if (failed === 0) return EARLIER_OK;
    return failed === result.outcome.results.length ? EARLIER_FAILED : EARLIER_PART;
  }

  /** 답을 받지 못했다. 번호를 남겨 같은 글이면 다시 쓴다. */
  private lose(): void {
    const pending = this.takePending();
    if (!pending) return;
    const { requestId, run, draftKey, key } = pending;
    this.set(draftKey, { lost: { requestId, run, draftKey, key }, earlier: null });
    pending.reject(new Error(LOST));
  }

  /** 이 번호를 다시 쓸 수 없게 됐다. 그대로 다시 눌러도 된다는 안내를 남기지 않는다. */
  private giveUp(): void {
    const lostOnes = this.lostOnes();
    for (const key of Object.keys(this.states)) this.set(key, NOTHING_LOST);
    this.takePending()?.reject(new Error(UNKNOWN));
    for (const { draftKey, key } of lostOnes) {
      if (inputKey(draftInput(draftKey)) === key) applyFailure(new Error(UNKNOWN), draftKey);
    }
  }
}
