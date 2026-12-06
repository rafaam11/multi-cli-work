import { useCallback, useEffect, useRef, useState } from "react";
import { sessionHash, sessionIdFromHash } from "../wide-layout";

/** 이 앱이 세션 화면으로 쌓은 history 항목 표시. 이 항목에서 목록으로 가는 것은 history.back()이다. */
export const SESSION_ENTRY = { mcw: "session" } as const;

export function isSessionEntry(state: unknown): boolean {
  return typeof state === "object" && state !== null && (state as { mcw?: unknown }).mcw === "session";
}

export function listUrl(): string {
  return window.location.pathname + window.location.search;
}

/**
 * 링크(알림)로 세션을 바로 열었으면 목록 항목을 그 아래에 깔아 둔다 — 뒤로가기 한 번이면 목록이다.
 * 이 앱이 이미 표시해 둔 항목(세션·서랍·시트)이면 건드리지 않는다.
 */
export function placeListUnder(): void {
  const sessionId = sessionIdFromHash(window.location.hash);
  if (!sessionId || window.history.state != null) return;
  window.history.replaceState(null, "", listUrl());
  window.history.pushState(SESSION_ENTRY, "", sessionHash(sessionId));
}

export interface PhoneHistory {
  /** 해시가 가리키는 세션. 목록에 없는 세션일 수도 있다(그때 화면은 목록이다). */
  openId: string | null;
  /** 목록 화면에서 열면 새 항목을, 세션 화면끼리 옮기면 지금 항목을 바꾼다. */
  showSession(sessionId: string): void;
  /** 세션 항목이면 뒤로 가고, 아니면 지금 항목을 목록 주소로 바꾼다. */
  showList(): void;
}

/**
 * 폰의 세션 화면은 history 항목 하나다 — Android 뒤로가기(WebView goBack)가 호스트 목록이 아니라 세션
 * 목록으로 돌아오게. 목록이 옆에 서는 레일(`listBeside`)은 세션을 바꿔도 항목을 쌓지 않고 해시만 바꾼다.
 * 레일에서 접어 좁은 화면이 되면 그때 목록 항목을 아래에 깐다.
 */
export function usePhoneHistory(listBeside: boolean): PhoneHistory {
  const [openId, setOpenId] = useState<string | null>(() => sessionIdFromHash(window.location.hash));
  const besideRef = useRef(listBeside);
  besideRef.current = listBeside;
  /**
   * 목록으로 가는 뒤로가기가 아직 도착하지 않았다(popstate 전). 다시 붙으면 목록과 removed가 잇달아 와서
   * showList가 두 번 불린다 — 두 번 뒤로 가면 목록을 지나 PC 목록까지 간다.
   */
  const backPending = useRef(false);

  useEffect(() => {
    if (!listBeside) placeListUnder();
  }, [listBeside]);

  useEffect(() => {
    const onPopState = () => {
      backPending.current = false;
      setOpenId(sessionIdFromHash(window.location.hash));
    };
    // 셸이 열려 있는 창에 다른 세션을 가리키는 링크를 다시 로드하면 해시만 바뀌고, 브라우저가 새 항목을 만든다.
    const onHashChange = () => {
      const sessionId = sessionIdFromHash(window.location.hash);
      if (sessionId && window.history.state == null) window.history.replaceState(SESSION_ENTRY, "", window.location.hash);
      setOpenId(sessionId);
    };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  const showSession = useCallback((sessionId: string) => {
    if (!besideRef.current && !isSessionEntry(window.history.state)) {
      window.history.pushState(SESSION_ENTRY, "", sessionHash(sessionId));
    } else {
      window.history.replaceState(window.history.state, "", sessionHash(sessionId));
    }
    setOpenId(sessionId);
  }, []);

  const showList = useCallback(() => {
    if (isSessionEntry(window.history.state)) {
      if (backPending.current) return;
      backPending.current = true;
      window.history.back();
      return;
    }
    window.history.replaceState(window.history.state, "", listUrl());
    setOpenId(null);
  }, []);

  return { openId, showSession, showList };
}
