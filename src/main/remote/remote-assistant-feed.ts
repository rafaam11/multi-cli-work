import { randomUUID } from "node:crypto";
import { movedAt } from "../../shared/assistant-attention";
import type { SendMailInput, SendMailOutcome } from "../../shared/assistant-compose";
import type { AssistantMail, AssistantSnapshot } from "../../shared/assistant-types";
import { REMOTE_BODY_LIMIT, type RemoteAssistantSnapshot, type RemoteSendResult } from "../../shared/remote-assistant-types";
import { sendMailInput } from "../ipc-validation";

export const RESTARTED = "PC 앱이 다시 시작돼 앞의 우편이 들어갔는지 알 수 없습니다. 보낸 일에 없으면 다시 넣으세요.";
export const INVALID = "우편 내용을 확인하지 못했습니다. 고쳐서 다시 넣으세요.";
export const OMITTED = "본문은 PC에서 볼 수 있습니다.";
const RESULT_MEMORY = 200;

export interface RemoteAssistantFeedOptions {
  /** 설정에서 비서 우편함을 켰는지. 껐으면 폰에 비서 보기를 알리지 않는다. */
  enabled(): boolean;
  snapshot(): AssistantSnapshot;
  send(input: SendMailInput): Promise<SendMailOutcome>;
  run?: string;
}

const bodySize = (mail: AssistantMail): number =>
  mail.sections.reduce((sum, section) => sum + section.heading.length + section.body.length, 0);

/** 최근에 움직인 우편부터 본문을 싣는다. 한 번 넘치면 그보다 오래된 본문은 모두 뺀다. 목록의 순서는 그대로다. */
function withinLimit(mails: AssistantMail[]): AssistantMail[] {
  const omitted = new Set<AssistantMail>();
  let total = 0;
  for (const mail of [...mails].sort((left, right) => movedAt(right).localeCompare(movedAt(left)))) {
    total += bodySize(mail);
    if (total > REMOTE_BODY_LIMIT) omitted.add(mail);
  }
  if (omitted.size === 0) return mails;
  return mails.map((mail) => (omitted.has(mail) ? { ...mail, sections: [{ heading: "본문", body: OMITTED }] } : mail));
}

/** 폰에 비서 우편함을 보이고, 폰이 부탁한 우편을 넣는다. 쓰는 규칙은 PC 화면과 같은 검사와 쓰기 코드가 정한다. */
export class RemoteAssistantFeed {
  private readonly run: string;
  private readonly listeners = new Set<(snapshot: RemoteAssistantSnapshot) => void>();
  /** 기기와 요청 번호별 결과. 넣는 중인 것도 들어 있다. */
  private readonly results = new Map<string, Promise<RemoteSendResult>>();

  constructor(private readonly options: RemoteAssistantFeedOptions) {
    this.run = options.run ?? randomUUID();
  }

  enabled(): boolean {
    return this.options.enabled();
  }

  subscribe(listener: (snapshot: RemoteAssistantSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.current());
    return () => {
      this.listeners.delete(listener);
    };
  }

  changed(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.current();
    for (const listener of this.listeners) listener(snapshot);
  }

  /**
   * 폰은 답을 받지 못하면 같은 번호로 다시 보낸다. 같은 번호에는 우편을 한 번만 쓴다.
   * 기억하기 전에 기다리면 그 사이에 온 같은 요청이 한 번 더 쓰므로, 여기서는 await하지 않는다.
   */
  send(deviceId: string, requestId: string, run: string, mail: unknown): Promise<RemoteSendResult> {
    const key = `${deviceId} ${requestId}`;
    const known = this.results.get(key);
    if (known) return known;
    if (run !== this.run) return Promise.resolve({ ok: false, message: RESTARTED });
    let input: SendMailInput;
    try {
      input = sendMailInput(mail);
    } catch {
      return Promise.resolve({ ok: false, message: INVALID });
    }
    const result = this.options.send(input).then(
      (outcome): RemoteSendResult => ({ ok: true, outcome }),
      (reason: unknown): RemoteSendResult => {
        // 거절은 파일을 하나도 쓰기 전에만 난다. 잊어야 같은 번호로 다시 넣을 수 있다.
        this.results.delete(key);
        return { ok: false, message: reason instanceof Error ? reason.message : String(reason) };
      },
    );
    this.results.set(key, result);
    if (this.results.size > RESULT_MEMORY) this.results.delete(this.results.keys().next().value as string);
    return result;
  }

  private current(): RemoteAssistantSnapshot {
    const { folder: _folder, ...snapshot } = this.options.snapshot();
    return { ...snapshot, mails: withinLimit(snapshot.mails), run: this.run };
  }
}
