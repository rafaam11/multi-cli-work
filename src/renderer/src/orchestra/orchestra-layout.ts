import type { AssistantId } from "@shared/assistant-types";
import type { StageLetter } from "./orchestra-model";

export type Point = readonly [number, number];

export const STAGE_HEIGHT = 560;
const SMALL_WIDTH = 820;
/** 로고(48), 진행 중 테두리(15), 그 위를 도는 편지의 반폭(11)이 무대 안에 들게 하는 가장자리. */
const EDGE = 78;
const ME_ORBIT = 76;
const DIAL = { rx: 168, ry: 92 };

export interface StageLayout {
  width: number;
  /** 좁은 무대. 이름표와 선의 휘는 정도가 달라진다. */
  small: boolean;
  points: Record<AssistantId | "me" | "sessions", Point>;
}

const clamp = (min: number, value: number, max: number) => Math.max(min, Math.min(max, value));

export function layoutStage(width: number): StageLayout {
  const small = width < SMALL_WIDTH;
  const cx = width / 2 - (small ? 0 : 20);
  const cy = 288;
  const rx = Math.min(clamp(180, width * 0.325, 370), cx - EDGE);
  return {
    width,
    small,
    points: {
      me: [cx, cy],
      pickle: [cx, 88],
      muse: [cx - rx, cy - 22],
      duet: [cx + rx, cy - 22],
      dots: [cx, 482],
      sessions: small ? [Math.min(cx + rx - 14, width - 84), 496] : [Math.min(cx + rx + 40, width - 112), 470],
    },
  };
}

/** 두 비서를 잇는 곡선의 조절점. 가운데의 나를 비켜 간다. */
function control(layout: StageLayout, a: AssistantId, b: AssistantId): Point {
  const { points, small } = layout;
  const [cx, cy] = points.me;
  const mx = (points[a][0] + points[b][0]) / 2;
  const my = (points[a][1] + points[b][1]) / 2;
  const pair = new Set([a, b]);
  if (pair.has("pickle") && pair.has("dots")) return [cx - Math.min(250, (points.duet[0] - cx) * 0.78), my];
  if (pair.has("muse") && pair.has("duet")) return [mx, cy + 168];
  const bow = small ? 0.06 : 0.3;
  return [mx + (mx - cx) * bow, my + (my - cy) * bow];
}

const text = ([x, y]: Point) => `${Math.round(x)},${Math.round(y)}`;

export function linkPath(layout: StageLayout, from: AssistantId, to: AssistantId): string {
  return `M${text(layout.points[from])} Q${text(control(layout, from, to))} ${text(layout.points[to])}`;
}

export function pointOnLink(layout: StageLayout, from: AssistantId, to: AssistantId, t: number): Point {
  const [x1, y1] = layout.points[from];
  const [x2, y2] = layout.points[to];
  const [qx, qy] = control(layout, from, to);
  const u = 1 - t;
  return [u * u * x1 + 2 * u * t * qx + t * t * x2, u * u * y1 + 2 * u * t * qy + t * t * y2];
}

/** 편지가 멈춰 있을 자리. 진행 중인 편지는 움직임이 꺼졌을 때만 여기에 선다. */
export function letterPoint(layout: StageLayout, letter: Pick<StageLetter, "place" | "from" | "to" | "index" | "count">): Point {
  const { points } = layout;
  const { from, to, index, count } = letter;
  if (letter.place === "orbit") {
    const [x, y] = points[to];
    return [x + 63, y + 26 - index * 20];
  }
  if (letter.place === "line") {
    const t = Math.max(0.2, 0.68 - index * 0.12);
    if (from && from !== to) return pointOnLink(layout, from, to, t);
    const [mx, my] = points.me;
    return [mx + (points[to][0] - mx) * t, my + (points[to][1] - my) * t];
  }
  const step = Math.min(34, 180 / Math.max(1, count - 1));
  const angle = ((-90 + (index - (count - 1) / 2) * step) * Math.PI) / 180;
  return [points.me[0] + Math.cos(angle) * ME_ORBIT, points.me[1] + Math.sin(angle) * ME_ORBIT];
}

/** 나를 둘러싼 24시간 눈금 위의 자리. 자정이 위, 시계 방향. */
export function dialPoint(layout: StageLayout, minuteOfDay: number, scale = 1): Point {
  const angle = (minuteOfDay / 1440) * Math.PI * 2 - Math.PI / 2;
  const [x, y] = layout.points.me;
  return [x + Math.cos(angle) * DIAL.rx * scale, y + Math.sin(angle) * DIAL.ry * scale];
}

export const DIAL_RADIUS = DIAL;
