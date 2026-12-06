import type { BoardMessage } from "@shared/board-types";
import { emptyDriveStatus, type DriveStatus } from "@shared/cross-pc-types";
import type { LocalSessionRecord } from "@shared/handoff-types";
import type { LinearFlowSummary } from "@shared/linear-types";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../ipc-error";
import { latestJkMessageBySession } from "./flow-model";

/**
 * 흐름 보기의 구독들. 모두 흐름 보기가 마운트된 동안만 돈다 — 홈이 카드 모드거나 다른 화면이면 아무것도 묻지 않는다.
 * preload에 API가 없으면(옛 preload, 테스트 대역) 조용히 빈 값으로 남는다.
 */

const NO_RECORDS: Readonly<Record<string, LocalSessionRecord>> = {};

/** 세션 id → 로컬 인계 기록(브랜치·변경 파일 수·마지막 요청·마지막 답변). 상태가 바뀔 때마다 main이 갱신한다. */
export function useFlowSessionRecords(): Readonly<Record<string, LocalSessionRecord>> {
  const [records, setRecords] = useState<Readonly<Record<string, LocalSessionRecord>>>(NO_RECORDS);
  useEffect(() => {
    const handoff = window.multiCliWork?.handoff;
    if (!handoff?.local) return undefined;
    let active = true;
    const load = (): void => {
      void handoff
        .local()
        .then((snapshot) => {
          if (!active) return;
          const next: Record<string, LocalSessionRecord> = {};
          for (const record of snapshot.sessions) next[record.sessionId] = record;
          setRecords(next);
        })
        .catch(() => undefined);
    };
    load();
    const unsubscribe = handoff.onChanged(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return records;
}

/** 폴더 하나에서 읽어 두는 보드 메시지 수. 마지막 jk 메시지만 보면 되니 넉넉하다. */
const BOARD_MESSAGES_PER_PROJECT = 200;

/**
 * 세션 id → 마지막 jk 메시지. 처음 보는 메시지 id가 push로 오면 `onNew`를 부른다 — 같은 id로 다시 오는 것은
 * 전달 상태 패치라 신호를 내지 않는다.
 */
export function useFlowBoard(
  projectIds: readonly string[],
  onNew: (message: BoardMessage) => void,
): Readonly<Record<string, BoardMessage>> {
  const [latest, setLatest] = useState<Readonly<Record<string, BoardMessage>>>({});
  const onNewRef = useRef(onNew);
  onNewRef.current = onNew;
  const projectKey = [...projectIds].sort().join("\n");

  useEffect(() => {
    const board = window.multiCliWork?.board;
    if (!board?.onChange) return undefined;
    let active = true;
    const messages = new Map<string, BoardMessage>();
    const seen = new Set<string>();
    const publish = () => setLatest(latestJkMessageBySession([...messages.values()]));
    const unsubscribe = board.onChange((message) => {
      if (!active) return;
      messages.set(message.id, message);
      if (!seen.has(message.id)) {
        seen.add(message.id);
        onNewRef.current(message);
      }
      publish();
    });
    const ids = projectKey ? projectKey.split("\n") : [];
    void Promise.all(ids.map((projectId) => board.list(projectId).catch(() => [] as BoardMessage[]))).then((lists) => {
      if (!active) return;
      for (const list of lists) {
        for (const message of list.slice(-BOARD_MESSAGES_PER_PROJECT)) {
          seen.add(message.id);
          // push로 먼저 온 더 새 사본이 있으면 그대로 둔다.
          if (!messages.has(message.id)) messages.set(message.id, message);
        }
      }
      publish();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [projectKey]);

  return latest;
}

/** 이 PC의 Drive 발행 상태. 발행 시각이 앞으로 나아가면 `onPublished`를 부른다(처음 읽은 값은 제외). */
export function useFlowDriveStatus(onPublished: () => void): DriveStatus {
  const [status, setStatus] = useState<DriveStatus>(emptyDriveStatus);
  const onPublishedRef = useRef(onPublished);
  onPublishedRef.current = onPublished;
  useEffect(() => {
    const handoff = window.multiCliWork?.handoff;
    if (!handoff?.driveStatus) return undefined;
    let active = true;
    let previous: string | null | undefined;
    const load = (): void => {
      void handoff
        .driveStatus()
        .then((next) => {
          if (!active) return;
          if (previous !== undefined && next.lastPublishedAt && next.lastPublishedAt !== previous) {
            onPublishedRef.current();
          }
          previous = next.lastPublishedAt;
          setStatus(next);
        })
        .catch(() => undefined);
    };
    load();
    const unsubscribe = handoff.onDriveStatusChanged(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return status;
}

/** Linear 요약을 다시 묻는 간격. main 캐시도 5분이라 이보다 자주 물어도 새 값이 없다. */
export const LINEAR_FLOW_REFRESH_MS = 5 * 60_000;

const NO_LINEAR_API: LinearFlowSummary = { configured: false, lastError: null, prjKeyByProject: {}, projects: [] };

export interface FlowLinearState {
  summary: LinearFlowSummary | null;
  loading: boolean;
  error: string | null;
  refresh(): void;
}

/** 화면에 그린 폴더들의 PRJ별 Linear 요약. 흐름 보기가 열린 동안 5분마다 다시 묻는다. */
export function useFlowLinear(projectIds: readonly string[]): FlowLinearState {
  const [summary, setSummary] = useState<LinearFlowSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const projectKey = [...projectIds].sort().join("\n");

  useEffect(() => {
    const flowSummary = window.multiCliWork?.linear?.flowSummary;
    if (!flowSummary) {
      setSummary(NO_LINEAR_API);
      return undefined;
    }
    let active = true;
    const ids = projectKey ? projectKey.split("\n") : [];
    const load = (): void => {
      setLoading(true);
      void flowSummary(ids)
        .then((next) => {
          if (!active) return;
          setSummary(next);
          setError(null);
        })
        .catch((cause: unknown) => {
          if (active) setError(errorMessage(cause));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };
    load();
    const timer = setInterval(load, LINEAR_FLOW_REFRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [projectKey, retry]);

  const refresh = useCallback(() => setRetry((value) => value + 1), []);
  return { summary, loading, error, refresh };
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** OS의 "동작 줄이기". 앱 설정의 애니메이션 줄이기와 따로 본다 — 둘 중 하나만 켜져도 흐름 보기는 멈춘다. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(REDUCED_MOTION_QUERY).matches
      : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const update = () => setReduced(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return reduced;
}

/** localStorage에 남는 켜짐/꺼짐 하나. 저장소를 못 쓰면 기본값으로 동작한다. */
export function useStoredFlag(key: string, fallback: boolean): [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? fallback : stored === "1";
    } catch {
      return fallback;
    }
  });
  const update = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        localStorage.setItem(key, next ? "1" : "0");
      } catch {
        // 저장소를 못 쓰면 이번 실행에서만 기억한다.
      }
    },
    [key],
  );
  return [value, update];
}
