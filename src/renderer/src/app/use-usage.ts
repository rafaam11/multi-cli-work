import { EMPTY_USAGE_SNAPSHOT, type UsageSnapshot } from "@shared/usage-types";
import { useCallback, useEffect, useState } from "react";

const EMPTY: UsageSnapshot = EMPTY_USAGE_SNAPSHOT;

/** 사이드바 하단 게이지가 보이는 Claude·Codex·Antigravity 구독 사용량. main이 갱신할 때마다 따라온다. */
export function useUsage() {
  const [usage, setUsage] = useState<UsageSnapshot>(EMPTY);

  useEffect(() => {
    let disposed = false;
    void window.multiCliWork.usage
      .state()
      .then((snapshot) => {
        if (!disposed) setUsage(snapshot);
      })
      .catch(() => undefined);
    const unsubscribe = window.multiCliWork.usage.onChange(setUsage);
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  const refresh = useCallback(() => {
    void window.multiCliWork.usage.refresh().then(setUsage).catch(() => undefined);
  }, []);

  return { usage, refresh };
}
