/*
 * 세션 주소(#session=<id>). 배치는 앱이 고른다(main.tsx·phone/·desk/) — 여기에는 해시 도우미만 남았다.
 */

/** `#session=<id>` — 셸이 알림 등에서 특정 세션을 바로 열 때 쓴다. */
export function sessionIdFromHash(hash: string): string | null {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get("session");
  return value && value.length > 0 ? value : null;
}

export function sessionHash(sessionId: string): string {
  return `#${new URLSearchParams({ session: sessionId }).toString()}`;
}
