import type { GitGraphEdge } from "@shared/git-graph-layout";

export const ROW_HEIGHT = 24;
const LANE_WIDTH = 16;
const GUTTER_START = 14;
const GUTTER_END = 10;
/** 레인이 많은 저장소도 그래프가 화면을 다 차지하지 않는다. 넘친 레인은 열 안에서 흐려지고, 열을 끌면 보인다. */
const MAX_AUTO_WIDTH = 300;

export const laneX = (lane: number): number => GUTTER_START + lane * LANE_WIDTH;

export function graphWidthFor(laneCount: number, tableWidth: number): number {
  const limit = tableWidth > 0 ? Math.min(MAX_AUTO_WIDTH, tableWidth * 0.32) : MAX_AUTO_WIDTH;
  return Math.round(Math.max(64, Math.min(fullGraphWidth(laneCount), limit)));
}

/** 한 행 안에서 부드럽게 옆 레인으로 옮겨 간다. 위아래 끝에서는 선이 똑바로 서서 이어지는 직선과 꺾이지 않는다. */
const bend = (x0: number, y0: number, x1: number, y1: number): string => {
  const pull = (y1 - y0) * 0.6;
  return `C ${x0} ${y0 + pull} ${x1} ${y1 - pull} ${x1} ${y1}`;
};

/** 자식 점에서 나와 `viaLane`을 따라 내려가 부모 점으로 들어간다. 꺾이는 곳은 점 바로 아래와 바로 위뿐이다. */
export function edgePath(edge: GitGraphEdge, rowY: (row: number) => number, endY: number): string {
  const [from, via, to] = [laneX(edge.fromLane), laneX(edge.viaLane), laneX(edge.toLane)];
  const top = rowY(edge.fromRow);
  const bottom = edge.toRow === null ? endY : rowY(edge.toRow);
  const bendOut = from !== via ? Math.min(top + ROW_HEIGHT, bottom) : top;
  const bendIn = edge.toRow !== null && via !== to ? Math.max(bottom - ROW_HEIGHT, bendOut) : bottom;
  const parts = [`M ${from} ${top}`];
  if (bendOut !== top) parts.push(bend(from, top, via, bendOut));
  if (bendIn !== bendOut) parts.push(`L ${via} ${bendIn}`);
  if (bendIn !== bottom) parts.push(bend(via, bendIn, to, bottom));
  return parts.join(" ");
}

/** 레인을 하나도 자르지 않을 때의 폭. 열이 이보다 좁으면 오른쪽 끝을 흐린다. */
export const fullGraphWidth = (laneCount: number): number => laneX(Math.max(laneCount, 1) - 1) + LANE_WIDTH / 2 + GUTTER_END;

/** 행과 그 사이에 펼친 상세의 세로 자리. 상세 아래의 행은 상세의 높이만큼 내려간다. */
export interface RowMetrics {
  top(row: number): number;
  center(row: number): number;
  rowAt(y: number): number;
  detailsTop: number | null;
  height: number;
}

export function rowMetrics(count: number, expandedRow: number | null, detailsHeight: number): RowMetrics {
  const detailsTop = expandedRow === null ? null : (expandedRow + 1) * ROW_HEIGHT;
  const top = (row: number) => row * ROW_HEIGHT + (expandedRow !== null && row > expandedRow ? detailsHeight : 0);
  return {
    top,
    center: (row) => top(row) + ROW_HEIGHT / 2,
    rowAt: (y) => {
      let row = Math.floor(y / ROW_HEIGHT);
      if (detailsTop !== null && y >= detailsTop) {
        row = y < detailsTop + detailsHeight ? expandedRow! : Math.floor((y - detailsHeight) / ROW_HEIGHT);
      }
      return Math.max(0, Math.min(count - 1, row));
    },
    detailsTop,
    height: count * ROW_HEIGHT + (expandedRow === null ? 0 : detailsHeight),
  };
}
