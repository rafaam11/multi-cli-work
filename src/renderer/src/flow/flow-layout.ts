import { DUET_NODE_ID, MCW_NODE_ID, USER_NODE_ID, type FlowGraph } from "./flow-model";

/**
 * 흐름 그래프의 화면 배치. 의존성 없는 결정적 열 배치다 — 같은 그래프와 폭이면 언제나 같은 좌표가 나와서
 * 상태가 바뀌어도 노드가 튀지 않는다. 좌표는 캔버스 왼쪽 위 기준 CSS 픽셀이다.
 *
 * - 넓음: 나 | MCW | 세션 | 자원 4열. 자원은 이어진 세션들의 가운데 높이 근처에 둔다(선 교차를 줄인다).
 * - 좁음: 왼쪽 좁은 열에 나와 MCW를 위아래로 쌓고, 세션 | 자원 2열을 둔다.
 * 타 PC는 자원 열 맨 아래, 세션들보다 아래에 둔다 — MCW에서 내려와 세션 밑을 지나가는 선이 노드를 가르지 않게.
 * Duet(클라우드 Claude 커밋 수신)도 MCW 밖의 손님이라 타 PC 줄에 맨 앞으로 같이 선다.
 */

export const FLOW_NARROW_BREAKPOINT = 720;
const PAD = 24;
const ROW_GAP = 12;
const SESSION_H = 52;
const RESOURCE_H = 48;
const MIN_WIDTH = 360;

export interface FlowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowLayout {
  width: number;
  height: number;
  narrow: boolean;
  rects: Record<string, FlowRect>;
  /** 엣지 id → SVG path `d`. */
  paths: Record<string, string>;
}

interface Point {
  x: number;
  y: number;
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const fmt = (value: number): string => String(Math.round(value * 10) / 10);
const move = (point: Point): string => `M ${fmt(point.x)} ${fmt(point.y)}`;
const line = (point: Point): string => `L ${fmt(point.x)} ${fmt(point.y)}`;

const rightOf = (rect: FlowRect): Point => ({ x: rect.x + rect.width, y: rect.y + rect.height / 2 });
const leftOf = (rect: FlowRect): Point => ({ x: rect.x, y: rect.y + rect.height / 2 });
const topOf = (rect: FlowRect): Point => ({ x: rect.x + rect.width / 2, y: rect.y });
const bottomOf = (rect: FlowRect): Point => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height });
const centerOf = (rect: FlowRect): Point => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

/** 가로로 나가서 가로로 들어오는 S자 곡선(시작점 제외). 왼쪽으로 가는 곡선도 같은 모양으로 뒤집힌다. */
function horizontalCurve(from: Point, to: Point): string {
  const direction = to.x >= from.x ? 1 : -1;
  const reach = Math.max(24, Math.abs(to.x - from.x) / 2);
  return `C ${fmt(from.x + direction * reach)} ${fmt(from.y)} ${fmt(to.x - direction * reach)} ${fmt(to.y)} ${fmt(to.x)} ${fmt(to.y)}`;
}

function verticalCurve(from: Point, to: Point): string {
  const direction = to.y >= from.y ? 1 : -1;
  const reach = Math.max(12, Math.abs(to.y - from.y) / 2);
  return `C ${fmt(from.x)} ${fmt(from.y + direction * reach)} ${fmt(to.x)} ${fmt(to.y - direction * reach)} ${fmt(to.x)} ${fmt(to.y)}`;
}

/** MCW 밑에서 곧장 내려가 모서리를 돌아 가로로 타 PC에 닿는 길. */
function dropPath(from: Point, to: Point): string {
  const turn = Math.max(8, Math.min(40, (to.x - from.x) / 2));
  const corner = `${fmt(from.x)} ${fmt(to.y)}`;
  return `${move(from)} C ${corner} ${corner} ${fmt(from.x + turn)} ${fmt(to.y)} ${line(to)}`;
}

/** dropPath를 거꾸로 — 타 PC에서 MCW로 올라오는 신호용. */
function risePath(from: Point, to: Point): string {
  const turn = Math.max(8, Math.min(40, (from.x - to.x) / 2));
  const corner = `${fmt(to.x)} ${fmt(from.y)}`;
  return `${move(from)} ${line({ x: to.x + turn, y: from.y })} C ${corner} ${corner} ${fmt(to.x)} ${fmt(to.y)}`;
}

function average(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function layoutFlow(graph: FlowGraph, width: number): FlowLayout {
  const canvasWidth = Math.max(Math.round(width), MIN_WIDTH);
  const narrow = canvasWidth < FLOW_NARROW_BREAKPOINT;
  const rects: Record<string, FlowRect> = {};
  const sessions = graph.nodes.filter((node) => node.kind === "session");
  const resources = graph.nodes.filter((node) => node.kind === "folder" || node.kind === "linear");
  const pcs = [...graph.nodes.filter((node) => node.kind === "duet"), ...graph.nodes.filter((node) => node.kind === "pc")];

  let hubWidth: number;
  let hubHeight: number;
  let sessionX: number;
  let sessionWidth: number;
  let resourceX: number;
  let resourceWidth: number;
  let mcwX: number;

  if (narrow) {
    hubWidth = 88;
    hubHeight = 56;
    const edge = 12;
    const available = canvasWidth - edge * 2 - hubWidth - 28 - 32;
    sessionWidth = Math.round(available * 0.55);
    resourceWidth = available - sessionWidth;
    mcwX = edge;
    sessionX = edge + hubWidth + 28;
    resourceX = sessionX + sessionWidth + 32;
  } else {
    hubWidth = 112;
    hubHeight = 64;
    sessionWidth = clamp(Math.round(canvasWidth * 0.24), 180, 280);
    resourceWidth = clamp(Math.round(canvasWidth * 0.2), 160, 240);
    resourceX = canvasWidth - PAD - resourceWidth;
    const free = Math.max(0, resourceX - (PAD + hubWidth * 2) - sessionWidth);
    mcwX = PAD + hubWidth + free * 0.2;
    sessionX = mcwX + hubWidth + free * 0.4;
  }

  const top = PAD;
  sessions.forEach((node, index) => {
    rects[node.id] = { x: sessionX, y: top + index * (SESSION_H + ROW_GAP), width: sessionWidth, height: SESSION_H };
  });
  const sessionsBottom = sessions.length > 0 ? top + sessions.length * (SESSION_H + ROW_GAP) - ROW_GAP : top;

  if (narrow) {
    rects[USER_NODE_ID] = { x: mcwX, y: top, width: hubWidth, height: hubHeight };
    rects[MCW_NODE_ID] = { x: mcwX, y: top + hubHeight + 32, width: hubWidth, height: hubHeight };
  } else {
    const block = Math.max(sessionsBottom - top, hubHeight);
    const hubY = top + block / 2 - hubHeight / 2;
    rects[USER_NODE_ID] = { x: PAD, y: hubY, width: hubWidth, height: hubHeight };
    rects[MCW_NODE_ID] = { x: mcwX, y: hubY, width: hubWidth, height: hubHeight };
  }

  // 자원: 이어진 세션들의 가운데 높이 순. 이어진 세션이 없는 자원은 뒤로.
  const anchors = new Map<string, number[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== "session-folder" && edge.kind !== "session-linear") continue;
    const source = rects[edge.from];
    if (!source) continue;
    const list = anchors.get(edge.to) ?? [];
    list.push(source.y + source.height / 2);
    anchors.set(edge.to, list);
  }
  const ordered = resources
    .map((node, index) => ({ node, index, ys: anchors.get(node.id) ?? [] }))
    .sort(
      (left, right) =>
        Number(left.ys.length === 0) - Number(right.ys.length === 0) ||
        (left.ys.length && right.ys.length ? average(left.ys) - average(right.ys) : 0) ||
        left.index - right.index,
    );
  let cursor = top;
  for (const { node, ys } of ordered) {
    const desired = ys.length > 0 ? average(ys) - RESOURCE_H / 2 : cursor;
    const y = Math.max(desired, cursor);
    rects[node.id] = { x: resourceX, y, width: resourceWidth, height: RESOURCE_H };
    cursor = y + RESOURCE_H + ROW_GAP;
  }

  const hubBottom = Math.max(rects[USER_NODE_ID].y + hubHeight, rects[MCW_NODE_ID].y + hubHeight);
  let pcY = Math.max(cursor, sessionsBottom + ROW_GAP * 2, hubBottom + ROW_GAP * 2);
  for (const node of pcs) {
    rects[node.id] = { x: resourceX, y: pcY, width: resourceWidth, height: RESOURCE_H };
    pcY += RESOURCE_H + ROW_GAP;
  }

  // 정수 픽셀로 맞춘다 — CSS 위치가 흐려지지 않고, 경로 숫자에 부동소수점 찌꺼기가 남지 않는다.
  for (const rect of Object.values(rects)) {
    rect.x = Math.round(rect.x);
    rect.y = Math.round(rect.y);
    rect.width = Math.round(rect.width);
    rect.height = Math.round(rect.height);
  }

  const paths: Record<string, string> = {};
  for (const edge of graph.edges) {
    const from = rects[edge.from];
    const to = rects[edge.to];
    if (!from || !to) continue;
    if (edge.kind === "user-mcw" && narrow) {
      paths[edge.id] = `${move(bottomOf(from))} ${verticalCurve(bottomOf(from), topOf(to))}`;
    } else if (edge.kind === "mcw-pc" || edge.kind === "mcw-duet") {
      paths[edge.id] = dropPath(bottomOf(from), leftOf(to));
    } else {
      paths[edge.id] = `${move(rightOf(from))} ${horizontalCurve(rightOf(from), leftOf(to))}`;
    }
  }

  const bottom = Math.max(...Object.values(rects).map((rect) => rect.y + rect.height));
  return { width: canvasWidth, height: Math.ceil(bottom + PAD), narrow, rects, paths };
}

const isSession = (id: string): boolean => id.startsWith("session:");
/** MCW 밑에서 내려가는 길로 잇는 노드: 타 PC와 Duet. */
const isPc = (id: string): boolean => id.startsWith("pc:") || id === DUET_NODE_ID;

/**
 * 신호 하나가 지나갈 길(SVG path `d`). 세션끼리는 세션 열 왼쪽으로 부푼 호, 나 → 세션은 MCW를 거쳐 가는 길,
 * 세션 → MCW는 MCW 엣지를 거꾸로, 타 PC와 MCW 사이는 아래로 도는 길이다. 노드가 화면에 없으면 null.
 */
export function signalPath(layout: FlowLayout, from: string, to: string): string | null {
  const source = layout.rects[from];
  const target = layout.rects[to];
  if (!source || !target) return null;

  if (isSession(from) && isSession(to)) {
    const start = leftOf(source);
    const end = leftOf(target);
    const bulge = Math.max(36, Math.abs(end.y - start.y) * 0.35);
    return `${move(start)} C ${fmt(start.x - bulge)} ${fmt(start.y)} ${fmt(end.x - bulge)} ${fmt(end.y)} ${fmt(end.x)} ${fmt(end.y)}`;
  }

  const mcw = layout.rects[MCW_NODE_ID];
  const userToMcw = (user: FlowRect): string =>
    layout.narrow
      ? `${move(bottomOf(user))} ${verticalCurve(bottomOf(user), topOf(mcw))}`
      : `${move(rightOf(user))} ${horizontalCurve(rightOf(user), leftOf(mcw))}`;

  if (from === USER_NODE_ID && to === MCW_NODE_ID) return userToMcw(source);
  if (from === USER_NODE_ID && isSession(to)) {
    return `${userToMcw(source)} ${line(rightOf(mcw))} ${horizontalCurve(rightOf(mcw), leftOf(target))}`;
  }
  if (from === MCW_NODE_ID && isSession(to)) {
    return `${move(rightOf(source))} ${horizontalCurve(rightOf(source), leftOf(target))}`;
  }
  if (isSession(from) && to === MCW_NODE_ID) {
    return `${move(leftOf(source))} ${horizontalCurve(leftOf(source), rightOf(target))}`;
  }
  if (from === MCW_NODE_ID && isPc(to)) return dropPath(bottomOf(source), leftOf(target));
  if (isPc(from) && to === MCW_NODE_ID) return risePath(leftOf(source), bottomOf(target));
  return `${move(centerOf(source))} ${line(centerOf(target))}`;
}
