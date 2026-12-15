import { useEffect, useRef, type FocusEvent, type RefObject } from "react";

/**
 * 누른 버튼이나 줄이 화면에서 사라지면 초점이 문서 밖으로 떨어져 Esc와 Tab이 끊긴다. 그때 `target`이 초점을 받는다.
 * 돌려준 핸들러를 지켜볼 영역의 `onFocus`에 단다.
 */
export function useLostFocus(target: RefObject<HTMLElement>): (event: FocusEvent) => void {
  const focused = useRef<Element | null>(null);
  // 무엇이 사라졌는지는 그린 뒤에야 알 수 있어 그릴 때마다 본다.
  useEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    if (document.activeElement === document.body) target.current?.focus({ preventScroll: true });
  });
  return (event) => {
    focused.current = event.target;
  };
}
