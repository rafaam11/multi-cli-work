import type { TerminalGrid } from "./size-policy";

/** 고정폭 글꼴의 글자 폭은 대개 0.6em이다. 줄 높이는 xterm처럼 글자 크기 × lineHeight를 올림한다. */
const CELL_WIDTH_EM = 0.6;

/**
 * 새 세션을 띄울 크기. 만드는 시점에는 그 세션의 터미널이 없으므로, 지금 보이는 터미널이 잰 크기를 쓰고,
 * 없으면 앱이 DOM에서 잰 터미널 자리(area)와 글자 크기로 어림한다. 어림이 조금 틀려도 붙자마자 다시 잰다.
 */
export function startSize(input: {
  measured: TerminalGrid | null;
  area: { width: number; height: number } | null;
  fontSize: number;
  lineHeight: number;
}): TerminalGrid | null {
  const { measured, area, fontSize, lineHeight } = input;
  if (measured) return { cols: measured.cols, rows: measured.rows };
  if (!area) return null;
  const cols = Math.floor(area.width / (fontSize * CELL_WIDTH_EM));
  const rows = Math.floor(area.height / Math.ceil(fontSize * lineHeight));
  return cols >= 2 && rows >= 1 ? { cols, rows } : null;
}
