import { useEffect, useState } from "react";

/** 기준 높이에서 이보다 많이 줄면 소프트 키보드가 올라온 것이다. 주소창·안내 막대 정도는 넘지 않는다. */
const KEYBOARD_SHARE = 0.15;

/**
 * 소프트 키보드가 올라와 있는지. Android WebView(셸이 키보드 여백만큼 틀을 줄인다)와 브라우저는 키보드가
 * 뜨면 visual viewport 높이를 줄인다. 같은 폭에서 가장 높았던 높이를 기준으로 15% 넘게 줄면 열린 것이고,
 * 폭이 바뀌면(폴드를 접거나 펴거나 돌리면) 그때 높이를 새 기준으로 잡는다.
 */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let base = { width: viewport.width, height: viewport.height };
    const update = () => {
      const { width, height } = viewport;
      if (width !== base.width || height > base.height) base = { width, height };
      setOpen(height < base.height * (1 - KEYBOARD_SHARE));
    };
    viewport.addEventListener("resize", update);
    return () => viewport.removeEventListener("resize", update);
  }, []);
  return open;
}
