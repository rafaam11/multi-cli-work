import { EMPTY_USAGE_SNAPSHOT, type UsageIssues, type UsageSnapshot } from "@shared/usage-types";
import { useCallback, useEffect, useState } from "react";

const EMPTY: UsageSnapshot = EMPTY_USAGE_SNAPSHOT;

/** 타이틀바 게이지가 보이는 Claude·Codex·Antigravity 구독 사용량. main이 갱신할 때마다 따라온다. */
export function useUsage() {
  const [usage, setUsage] = useState<UsageSnapshot>(EMPTY);
  const [refreshing, setRefreshing] = useState(false);
  const [issues, setIssues] = useState<UsageIssues>({});
  /** 요청 자체가 실패했다 — 어느 제공자인지는 알 수 없다. */
  const [refreshFailed, setRefreshFailed] = useState(false);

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

  const run = useCallback((request: Promise<{ snapshot: UsageSnapshot; issues: UsageIssues }>) => {
    setRefreshing(true);
    void request
      .then((result) => {
        setUsage(result.snapshot);
        setIssues(result.issues);
        setRefreshFailed(false);
      })
      .catch(() => setRefreshFailed(true))
      .finally(() => setRefreshing(false));
  }, []);

  /** 창을 열 때 — 1분에 한 번까지만 실제로 읽는다. */
  const refresh = useCallback(() => run(window.multiCliWork.usage.refresh()), [run]);
  /** 새로 읽기 버튼 — 언제나 읽는다. */
  const forceRefresh = useCallback(() => run(window.multiCliWork.usage.refresh({ force: true })), [run]);

  return { usage, refreshing, issues, refreshFailed, refresh, forceRefresh };
}
