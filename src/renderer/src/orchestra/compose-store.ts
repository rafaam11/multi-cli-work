import { cleanMessage, cleanTitle, COMPOSE_ORDER, type SendMailInput, type SendMailOutcome, type SendMailResult } from "@shared/assistant-compose";
import type { AssistantId } from "@shared/assistant-types";
import { useSyncExternalStore } from "react";
import { errorMessage } from "../ipc-error";

/** 우편함에 넣는 길. PC는 앱에 바로, 폰은 PC를 거쳐 넣는다. */
export type SendMail = (input: SendMailInput) => Promise<SendMailOutcome>;

/** 쓰던 글의 열쇠. 새 방의 첫 우편이면 NEW_ROOM, 이어 말하는 우편이면 그 방의 번호다. */
export type DraftKey = string;
export const NEW_ROOM = "new";

export interface ComposeDraft {
  to: AssistantId[];
  title: string;
  message: string;
  urgent: boolean;
  /** 공유 회의록으로 넣는다. 방에서만 보이고 기본은 꺼짐이다. 넣은 뒤에도 그 방에서는 켜 둔 채로 남는다. */
  shared: boolean;
}

/** 쓰던 글 하나. 방마다 따로 있다. */
interface Slot {
  draft: ComposeDraft;
  /** 일부만 실패한 묶음. 무엇이든 바꾸면 null이 되어 새 묶음으로 나간다. */
  retry: { group: string; done: AssistantId[]; failed: SendMailResult[] } | null;
  /** 요청 전체가 안 된 이유. */
  error: string | null;
}

interface Shared {
  /** 보낸 일에서 펼친 묶음과, 방금 넣어 안내를 보일 묶음. */
  openGroup: string | null;
  justSent: string | null;
}

export interface ComposeState extends Slot, Shared {
  /** 어느 칸에서든 넣는 중이다. 우편은 앱 전체에서 한 번에 하나만 넣는다. */
  sending: boolean;
}

interface Store extends Shared {
  slots: Readonly<Record<DraftKey, Slot>>;
  /** 지금 넣는 중인 칸. */
  sending: DraftKey | null;
}

const EMPTY_DRAFT: ComposeDraft = { to: [], title: "", message: "", urgent: false, shared: false };
const EMPTY_SLOT: Slot = { draft: EMPTY_DRAFT, retry: null, error: null };
const EMPTY: Store = { slots: {}, sending: null, openGroup: null, justSent: null };

/**
 * 쓰던 우편. 패널을 닫거나 다른 보기로 가도 남고, 앱을 끄면 사라진다.
 * 넣는 중에 패널을 닫아도 결과가 여기에 남아 다시 열었을 때 보인다.
 */
let state = EMPTY;
const listeners = new Set<() => void>();

function set(patch: Partial<Store>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

const slotOf = (key: DraftKey): Slot => state.slots[key] ?? EMPTY_SLOT;

const withSlot = (key: DraftKey, patch: Partial<Slot>): Pick<Store, "slots"> => ({
  slots: { ...state.slots, [key]: { ...slotOf(key), ...patch } },
});

/** 이 칸이 넣는 중이었으면 끝낸다. 늦게 온 답이 다른 방의 넣기를 끝내면 안 된다. */
const ended = (key: DraftKey): Pick<Store, "sending"> => ({ sending: state.sending === key ? null : state.sending });

const inOrder = (ids: readonly AssistantId[]): AssistantId[] => COMPOSE_ORDER.filter((id) => ids.includes(id));

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCompose(key: DraftKey = NEW_ROOM): ComposeState {
  const { slots, sending, openGroup, justSent } = useSyncExternalStore(subscribe, () => state);
  return { ...(slots[key] ?? EMPTY_SLOT), sending: sending !== null, openGroup, justSent };
}

export function canSend({ to, title, message }: ComposeDraft): boolean {
  return to.length > 0 && cleanTitle(title) !== "" && cleanMessage(message) !== "";
}

/** 넣는 중에는 아무 일도 하지 않는다. 보낸 글과 화면의 글이 달라지지 않게 한다. */
export function editDraft(patch: Partial<ComposeDraft>, key: DraftKey = NEW_ROOM): void {
  if (state.sending !== null) return;
  set(withSlot(key, { draft: { ...slotOf(key).draft, ...patch }, retry: null, error: null }));
}

/** 방의 이어 말하기 칸을 처음 열 때 채워 둘 것. 이미 쓰던 글이 있으면 그대로 둔다. */
export function startRoomDraft(room: string, start: Pick<ComposeDraft, "to" | "title">): void {
  if (state.slots[room]) return;
  set(withSlot(room, { draft: { ...EMPTY_DRAFT, ...start } }));
}

/** 지금 글 그대로의 요청. 일부만 들어갔던 묶음이면 같은 묶음으로 나머지를 넣는다. */
export function draftInput(key: DraftKey = NEW_ROOM): SendMailInput {
  const { draft, retry } = slotOf(key);
  const { shared, ...rest } = draft;
  const inRoom = key !== NEW_ROOM;
  return {
    ...rest,
    to: inOrder(draft.to),
    ...(retry ? { group: retry.group } : {}),
    ...(inRoom ? { room: key } : {}),
    ...(inRoom && shared ? { shared: true } : {}),
  };
}

/**
 * 넣은 결과를 글에 반영한다. 모두 들어갔으면 글을 비우고 true. 일부만 들어갔으면 글을 남기고 실패한 비서만 고른 채로 둔다.
 * 방에서는 바로 이어 말할 수 있게 받는 비서와 제목을 남긴다.
 */
export function applyOutcome({ group, results }: SendMailOutcome, key: DraftKey = NEW_ROOM): boolean {
  const { draft, retry } = slotOf(key);
  const failed = results.filter((result) => result.error !== null);
  const done = [...(retry?.done ?? []), ...results.filter((result) => result.error === null).map((result) => result.to)];
  if (failed.length === 0) {
    const next = key === NEW_ROOM ? EMPTY_DRAFT : { ...draft, to: inOrder(done), message: "", urgent: false };
    set({ ...withSlot(key, { draft: next, retry: null, error: null }), ...ended(key), openGroup: group, justSent: group });
    return true;
  }
  set({
    ...withSlot(key, { draft: { ...draft, to: failed.map((result) => result.to) }, retry: { group, done, failed }, error: null }),
    ...ended(key),
  });
  return false;
}

export function applyFailure(reason: unknown, key: DraftKey = NEW_ROOM): void {
  set({ ...withSlot(key, { error: errorMessage(reason) }), ...ended(key) });
}

/** 고른 비서들에게 넣는다. 모두 들어갔으면 true. */
export async function sendDraft(send: SendMail, key: DraftKey = NEW_ROOM): Promise<boolean> {
  if (state.sending !== null || !canSend(slotOf(key).draft)) return false;
  const input = draftInput(key);
  set({ ...withSlot(key, { error: null }), sending: key });
  try {
    return applyOutcome(await send(input), key);
  } catch (reason) {
    applyFailure(reason, key);
    return false;
  }
}

/** 방금 모두 들어간 묶음의 번호. 새 방의 첫 우편이었으면 이것이 방 번호다. */
export function lastSentGroup(): string | null {
  return state.justSent;
}

/** 보낸 일의 묶음을 펼치거나 접는다. 방금 넣었다는 안내는 한 번 여닫으면 내린다. */
export function toggleGroup(group: string): void {
  set({ openGroup: state.openGroup === group ? null : group, justSent: null });
}

/** 테스트용. */
export function resetCompose(): void {
  state = EMPTY;
}
