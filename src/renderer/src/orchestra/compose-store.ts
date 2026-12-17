import { cleanMessage, cleanTitle, COMPOSE_ORDER, type SendMailInput, type SendMailOutcome, type SendMailResult } from "@shared/assistant-compose";
import type { AssistantId } from "@shared/assistant-types";
import { useSyncExternalStore } from "react";
import { errorMessage } from "../ipc-error";

/** 우편함에 넣는 길. PC는 앱에 바로, 폰은 PC를 거쳐 넣는다. */
export type SendMail = (input: SendMailInput) => Promise<SendMailOutcome>;

export interface ComposeDraft {
  to: AssistantId[];
  title: string;
  message: string;
  urgent: boolean;
}

export interface ComposeState {
  draft: ComposeDraft;
  sending: boolean;
  /** 일부만 실패한 묶음. 무엇이든 바꾸면 null이 되어 새 묶음으로 나간다. */
  retry: { group: string; done: AssistantId[]; failed: SendMailResult[] } | null;
  /** 요청 전체가 안 된 이유. */
  error: string | null;
  /** 보낸 일에서 펼친 묶음과, 방금 넣어 안내를 보일 묶음. */
  openGroup: string | null;
  justSent: string | null;
}

const EMPTY_DRAFT: ComposeDraft = { to: [], title: "", message: "", urgent: false };
const EMPTY: ComposeState = { draft: EMPTY_DRAFT, sending: false, retry: null, error: null, openGroup: null, justSent: null };

/**
 * 쓰던 우편. 패널을 닫거나 다른 보기로 가도 남고, 앱을 끄면 사라진다.
 * 넣는 중에 패널을 닫아도 결과가 여기에 남아 다시 열었을 때 보인다.
 */
let state = EMPTY;
const listeners = new Set<() => void>();

function set(patch: Partial<ComposeState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCompose(): ComposeState {
  return useSyncExternalStore(subscribe, () => state);
}

export function canSend({ to, title, message }: ComposeDraft): boolean {
  return to.length > 0 && cleanTitle(title) !== "" && cleanMessage(message) !== "";
}

/** 넣는 중에는 아무 일도 하지 않는다. 보낸 글과 화면의 글이 달라지지 않게 한다. */
export function editDraft(patch: Partial<ComposeDraft>): void {
  if (state.sending) return;
  set({ draft: { ...state.draft, ...patch }, retry: null, error: null });
}

/** 지금 글 그대로의 요청. 일부만 들어갔던 묶음이면 같은 묶음으로 나머지를 넣는다. */
export function draftInput(): SendMailInput {
  const { draft, retry } = state;
  return {
    ...draft,
    to: COMPOSE_ORDER.filter((id) => draft.to.includes(id)),
    ...(retry ? { group: retry.group } : {}),
  };
}

/** 넣은 결과를 글에 반영한다. 모두 들어갔으면 글을 비우고 true. 일부만 들어갔으면 글을 남기고 실패한 비서만 고른 채로 둔다. */
export function applyOutcome({ group, results }: SendMailOutcome): boolean {
  const failed = results.filter((result) => result.error !== null);
  if (failed.length === 0) {
    set({ draft: EMPTY_DRAFT, sending: false, retry: null, error: null, openGroup: group, justSent: group });
    return true;
  }
  const done = results.filter((result) => result.error === null).map((result) => result.to);
  set({
    draft: { ...state.draft, to: failed.map((result) => result.to) },
    sending: false,
    retry: { group, done: [...(state.retry?.done ?? []), ...done], failed },
    error: null,
  });
  return false;
}

export function applyFailure(reason: unknown): void {
  set({ sending: false, error: errorMessage(reason) });
}

/** 고른 비서들에게 넣는다. 모두 들어갔으면 true. */
export async function sendDraft(send: SendMail): Promise<boolean> {
  if (state.sending || !canSend(state.draft)) return false;
  const input = draftInput();
  set({ sending: true, error: null });
  try {
    return applyOutcome(await send(input));
  } catch (reason) {
    applyFailure(reason);
    return false;
  }
}

/** 보낸 일의 묶음을 펼치거나 접는다. 방금 넣었다는 안내는 한 번 여닫으면 내린다. */
export function toggleGroup(group: string): void {
  set({ openGroup: state.openGroup === group ? null : group, justSent: null });
}

/** 테스트용. */
export function resetCompose(): void {
  state = EMPTY;
}
