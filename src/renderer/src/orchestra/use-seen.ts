import { mailStamp } from "@shared/assistant-attention";
import type { AssistantMail } from "@shared/assistant-types";
import { type RefObject, useEffect, useRef } from "react";

const THRESHOLDS = Array.from({ length: 51 }, (_, index) => index / 50);
/** 절반이 보이거나, 긴 말풍선이면 이 높이만큼 보이면 본 것으로 친다. */
const SEEN_RATIO = 0.5;
const SEEN_HEIGHT = 120;

/**
 * 답이 화면에 보이고 앱 창이 앞에 있을 때 한 번 알린다.
 * 비서가 답을 고치면 다시 알린다. onSeen이 없으면 지켜보지 않는다.
 */
export function useSeen(target: RefObject<Element>, mail: AssistantMail, onSeen?: (mail: AssistantMail) => void): void {
  const latest = useRef({ mail, onSeen });
  latest.current = { mail, onSeen };
  const stamp = mailStamp(mail);
  const watching = onSeen !== undefined;

  // `stamp`가 바뀌면 고쳐 쓴 답이므로 처음부터 다시 지켜본다.
  useEffect(() => {
    const element = target.current;
    if (!watching || !element || typeof IntersectionObserver === "undefined") return;
    let visible = false;
    let told = false;
    const check = () => {
      if (told || !visible || !document.hasFocus()) return;
      told = true;
      latest.current.onSeen?.(latest.current.mail);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        visible = last.isIntersecting && (last.intersectionRatio >= SEEN_RATIO || last.intersectionRect.height >= SEEN_HEIGHT);
        check();
      },
      { threshold: THRESHOLDS },
    );
    observer.observe(element);
    window.addEventListener("focus", check);
    return () => {
      observer.disconnect();
      window.removeEventListener("focus", check);
    };
  }, [target, stamp, watching]);
}
