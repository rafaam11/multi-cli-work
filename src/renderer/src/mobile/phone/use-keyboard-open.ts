import { useEffect, useState } from "react";

/** 기준 높이에서 이보다 많이 줄면 소프트 키보드가 올라온 것이다. 주소창·안내 막대 정도는 넘지 않는다. */
const KEYBOARD_SHARE = 0.15;

/**
 * 소프트 키보드가 올라와 있는지. Android WebView(셸이 키보드 여백만큼 틀을 줄인다)와 브라우저는 키보드가
 * 뜨면 visual viewport 높이를 줄인다. 같은 폭에서 가장 높았던 높이를 기준으로 15% 넘게 줄면 열린 것이고,
 * 폭이 바뀌면(폴드를 접거나 펴거나 돌리면) 그때 높이를 새 기준으로 잡는다.
 *
 * 높이만 보는 어림이라 알고 두는 경우가 둘 있다(둘 다 한 번씩 덜 맞을 뿐 갇히지 않는다):
 * - 위아래 화면 분할(커버 화면 포함)은 같은 폭에서 높이를 15% 넘게 줄인다. 그러면 키보드가 없어도 열린
 *   것으로 보고 측정을 얼린다 — 터미널은 줄어든 칸에 아래 맞춤으로 잘려 보이고, 폭이 바뀌거나 분할을
 *   풀어 높이가 돌아오면 다시 잰다.
 * - 키보드가 떠 있는 동안 폭이 바뀌면(키보드를 띄운 채 접거나 돌리면) 키보드에 가린 낮은 높이가 새
 *   기준이 된다. 그 순간은 닫힌 것으로 보아 낮은 크기를 한 번 보내고, 키보드가 내려가 높이가 기준을
 *   넘으면 기준을 다시 올려 제 크기를 한 번 더 보낸다.
 * 입력 패널(⌨)이 열린 동안은 이 값과 상관없이 얼린다(PhoneApp `frozen`).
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
