import type { SessionControlHolder, SessionControlView } from "@shared/session-control";
import { useEffect, useState } from "react";

/** 세션 → 지금 입력하는 쪽. 아무도 제어하지 않는 세션은 없다. */
export function useSessionControl(): Readonly<Record<string, SessionControlHolder>> {
  const [holders, setHolders] = useState<Record<string, SessionControlHolder>>({});

  useEffect(() => {
    let disposed = false;
    // 목록을 기다리는 동안 온 소식이 더 새롭다. 늦게 온 목록이 덮지 않게 한다.
    const heard = new Set<string>();
    const apply = ({ sessionId, holder }: SessionControlView) =>
      setHolders((current) => {
        if (holder) return { ...current, [sessionId]: holder };
        if (!(sessionId in current)) return current;
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
    const unsubscribe = window.multiCliWork.terminals.onControl((view) => {
      heard.add(view.sessionId);
      apply(view);
    });
    void window.multiCliWork.terminals
      .controls()
      .then((list) => {
        if (!disposed) list.filter((view) => !heard.has(view.sessionId)).forEach(apply);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  return holders;
}
