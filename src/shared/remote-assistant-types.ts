import type { SendMailOutcome } from "./assistant-compose";
import type { AssistantSnapshot } from "./assistant-types";

/**
 * 폰 원격의 비서 보기(2026-12-16). 호스트가 welcome.capabilities에 이 값을 실으면 폰이 비서 버튼을 보이고,
 * 보기가 열려 있는 동안만 assistants-subscribe로 받는다. 구버전 호스트에서는 버튼이 숨는다.
 */
export const REMOTE_ASSISTANTS_CAPABILITY = "assistants-v1";

/** 한 번에 싣는 본문 글자 수의 합. 넘으면 오래된 우편부터 본문을 뺀다. */
export const REMOTE_BODY_LIMIT = 500_000;

/** 폴더 경로는 PC 밖으로 나가지 않는다. */
export interface RemoteAssistantSnapshot extends Omit<AssistantSnapshot, "folder"> {
  /** PC 앱이 켜질 때마다 바뀐다. 앞에서 누른 우편의 결과를 PC가 아직 기억하는지 이 값으로 가린다. */
  run: string;
}

/** ok가 false면 우편을 하나도 쓰지 않았다. 비서마다의 성패는 outcome에 있다. */
export type RemoteSendResult = { ok: true; outcome: SendMailOutcome } | { ok: false; message: string };
