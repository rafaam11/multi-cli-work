/** 폰 터미널 글자 크기 단계. 처음은 12px(PHONE_FONT_INDEX)이고 핀치와 세션 메뉴가 같은 단계를 오간다. */
export const PHONE_FONT_SIZES = [9, 10, 11, 12, 13, 14, 16] as const;
export const PHONE_FONT_INDEX = 3;

/** 두 손가락 사이가 이 비율만큼 벌어지거나 좁아질 때마다 한 단계. */
const STEP_RATIO = 1.15;

export function clampFontIndex(index: number): number {
  if (!Number.isFinite(index)) return PHONE_FONT_INDEX;
  return Math.min(PHONE_FONT_SIZES.length - 1, Math.max(0, Math.round(index)));
}

/**
 * 핀치 중의 글자 단계. 시작할 때의 단계와 손가락 사이 거리에서, 지금 거리까지 벌어진 비율을 15% 단위로
 * 센다(로그 비율을 반올림 — 1.16배는 한 단계, 1.32배는 두 단계, 0.86배는 한 단계 작게). 단계 밖으로는 나가지 않는다.
 */
export function pinchFontIndex(startIndex: number, startDistance: number, distance: number): number {
  if (!(startDistance > 0) || !(distance > 0)) return clampFontIndex(startIndex);
  const steps = Math.round(Math.log(distance / startDistance) / Math.log(STEP_RATIO));
  return clampFontIndex(startIndex + steps);
}
