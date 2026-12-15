import { EMPTY_ASSISTANT_SNAPSHOT, type AssistantSnapshot } from "@shared/assistant-types";
import { useEffect, useState } from "react";

/** 홈을 닫았다 다시 열 때 빈 화면에서 시작하지 않도록 마지막 값을 들고 있는다. */
let last: AssistantSnapshot = EMPTY_ASSISTANT_SNAPSHOT;

/** 테스트용. */
export function resetAssistantSnapshot(): void {
  last = EMPTY_ASSISTANT_SNAPSHOT;
}

/** 지금 스냅샷을 한 번 주고, main이 바뀐 것을 찾을 때마다 새로 준다. */
export function watchAssistants(listener: (snapshot: AssistantSnapshot) => void): () => void {
  const assistants = window.multiCliWork?.assistants;
  // preload에 API가 없으면(옛 preload, 테스트 대역) 아무것도 오지 않는다.
  if (!assistants?.snapshot) return () => undefined;
  let active = true;
  const accept = (next: AssistantSnapshot) => {
    if (!active) return;
    last = next;
    listener(next);
  };
  void assistants.snapshot().then(accept).catch(() => undefined);
  const unsubscribe = assistants.onChanged(accept);
  return () => {
    active = false;
    unsubscribe();
  };
}

/** 비서 우편함 스냅샷. `checkedAt`이 null이면 아직 읽기 전이다. */
export function useAssistantSnapshot(): AssistantSnapshot {
  const [snapshot, setSnapshot] = useState(last);
  useEffect(() => watchAssistants(setSnapshot), []);
  return snapshot;
}

/** 창이 트레이로 숨었거나 최소화됐는지. 이 창은 backgroundThrottling이 꺼져 있어 안 보여도 계속 그린다. */
export function useWindowHidden(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const api = window.multiCliWork?.window;
    if (!api?.onStateChange) return undefined;
    let active = true;
    const accept = (state: { hidden?: boolean }) => {
      if (active) setHidden(state.hidden === true);
    };
    void api.state?.().then(accept).catch(() => undefined);
    const unsubscribe = api.onStateChange(accept);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return hidden;
}

/** "3시간 전" 같은 글자가 홈을 열어 둔 채로 굳지 않게 1분마다 바뀌는 지금. */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
