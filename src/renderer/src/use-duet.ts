import { EMPTY_DUET_SNAPSHOT, type DuetSnapshot } from "@shared/duet-types";
import { useEffect, useState } from "react";

/**
 * Duet 커밋 수신 스냅샷. main이 한 바퀴 돌 때마다(기본 5분) 새로 온다. preload에 API가 없으면(옛 preload,
 * 테스트 대역) 꺼진 빈 값으로 남는다.
 */
export function useDuetSnapshot(): DuetSnapshot {
  const [snapshot, setSnapshot] = useState<DuetSnapshot>(EMPTY_DUET_SNAPSHOT);
  useEffect(() => {
    const duet = window.multiCliWork?.duet;
    if (!duet?.snapshot) return undefined;
    let active = true;
    void duet
      .snapshot()
      .then((next) => {
        if (active) setSnapshot(next);
      })
      .catch(() => undefined);
    const unsubscribe = duet.onChanged((next) => {
      if (active) setSnapshot(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return snapshot;
}

/** 지금 한 바퀴. 실패는 조용히 넘긴다 — 다음 주기에 다시 돈다. */
export function refreshDuet(): void {
  void window.multiCliWork?.duet?.refresh?.().catch(() => undefined);
}
