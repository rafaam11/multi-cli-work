import { attentionQueue, mailStamp, type AttentionQueue, type HandledMail } from "@shared/assistant-attention";
import type { AssistantMail } from "@shared/assistant-types";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { watchAssistants } from "./use-assistants";

export const HANDLED_KEY = "mcw.assistants.handled";
const MAX_HANDLED = 200;
const TICK_MS = 60_000;

type HandledMails = Readonly<Record<string, HandledMail>>;

/** 내가 답했거나 봤다고 한 우편. 우편함에는 아무것도 쓰지 않으므로 이 PC에만 남는다. */
let handled: HandledMails | null = null;
const listeners = new Set<() => void>();

function readHandled(): HandledMails {
  if (handled) return handled;
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(HANDLED_KEY) ?? "{}");
    const entries = stored && typeof stored === "object" ? Object.entries(stored as Record<string, HandledMail>) : [];
    handled = Object.fromEntries(
      entries.filter(([, mark]) => typeof mark?.stamp === "string" && typeof mark.at === "string" && (mark.how === "replied" || mark.how === "seen")),
    );
  } catch {
    handled = {};
  }
  return handled;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** null이면 표시를 지워 다시 "내가 볼 것"에 올린다. */
export function markMail(mail: AssistantMail, how: HandledMail["how"] | null): void {
  const { [mail.file]: _previous, ...rest } = readHandled();
  const next = how ? { ...rest, [mail.file]: { stamp: mailStamp(mail), at: new Date().toISOString(), how } } : rest;
  handled = Object.fromEntries(
    Object.entries(next)
      .sort(([, left], [, right]) => right.at.localeCompare(left.at))
      .slice(0, MAX_HANDLED),
  );
  try {
    localStorage.setItem(HANDLED_KEY, JSON.stringify(handled));
  } catch {
    // 저장소를 못 쓰면 이번 실행에서만 기억한다.
  }
  for (const listener of listeners) listener();
}

/** 테스트용. */
export function resetHandledMails(): void {
  handled = null;
}

export function useAttentionQueue(mails: readonly AssistantMail[], now: number): AttentionQueue {
  const marks = useSyncExternalStore(subscribe, readHandled);
  return useMemo(() => attentionQueue(mails, marks, now), [mails, marks, now]);
}

/** 홈 버튼에 다는 수. App 전체가 1분마다 다시 그려지지 않도록 수가 바뀔 때만 알린다. */
export function useAttentionCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let mails: readonly AssistantMail[] = [];
    const update = () => setCount(attentionQueue(mails, readHandled(), Date.now()).waiting.length);
    const stopWatching = watchAssistants((snapshot) => {
      mails = snapshot.mails;
      update();
    });
    const unsubscribe = subscribe(update);
    const timer = setInterval(update, TICK_MS);
    return () => {
      stopWatching();
      unsubscribe();
      clearInterval(timer);
    };
  }, []);
  return count;
}
