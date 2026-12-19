import { ASSISTANT_IDS, ASSISTANTS, type AssistantId } from "@shared/assistant-types";
import type { SystemKind, SystemNode } from "@shared/system-map-types";

export const KIND_LABEL: Record<SystemKind, string> = {
  person: "사람",
  device: "기기",
  agent: "에이전트",
  app: "앱",
  record: "기록",
  channel: "메일",
  storage: "저장소",
  infra: "기반 서비스",
};

/** 왼쪽에서 오른쪽으로, 부리는 쪽에서 쌓이는 쪽으로. */
const LANES: readonly { title: string; kinds: readonly SystemKind[] }[] = [
  { title: "사람과 기기", kinds: ["person", "device"] },
  { title: "에이전트", kinds: ["agent"] },
  { title: "앱", kinds: ["app"] },
  { title: "기록과 메일", kinds: ["record", "channel"] },
  { title: "저장소와 기반", kinds: ["storage", "infra"] },
];

const MAILBOX_ID = "assistant-mailbox";

export interface MapNode {
  id: string;
  title: string;
  kind: SystemKind;
  /** null이면 지도에 노트가 없고 이 앱이 아는 것만 보인다. */
  note: SystemNode | null;
  assistant: AssistantId | null;
  /** 지금 이 PC에서 도는 것. */
  live: string | null;
}

export interface MapEdge {
  from: string;
  to: string;
  access: "write" | "read" | "run";
  reads: boolean;
}

export interface SystemMap {
  lanes: { title: string; nodes: MapNode[] }[];
  /** 멈추거나 보관한 것. 선을 긋지 않는다. */
  stopped: MapNode[];
  edges: MapEdge[];
}

export interface MapContext {
  /** 비서 우편함이 연결돼 있다. 노트가 없는 비서와 우편함을 지도에 더한다. */
  assistantMailbox?: boolean;
  sessions?: { total: number; claude: number; codex: number; agy?: number };
}

/** 노트가 말하는 비서. 노트 이름이 `claude-duet`이든 제목이 "피클"이든 같은 비서로 본다. */
function assistantOf(node: SystemNode): AssistantId | null {
  if (node.kind !== "agent") return null;
  const slug = (text: string) => text.toLowerCase().replace(/[\s_]+/g, "-");
  return (
    ASSISTANT_IDS.find((id) => [id, slug(ASSISTANTS[id].name), ASSISTANTS[id].nickname].some((name) => name === slug(node.id) || name === slug(node.title))) ?? null
  );
}

function edgesOf(node: SystemNode): MapEdge[] {
  return [
    ...node.runs.map((to) => ({ from: node.id, to, access: "run" as const, reads: false })),
    ...node.writes.map((to) => ({ from: node.id, to, access: "write" as const, reads: node.reads.includes(to) })),
    ...node.reads.filter((to) => !node.writes.includes(to)).map((to) => ({ from: node.id, to, access: "read" as const, reads: true })),
  ];
}

/** 이어진 것끼리 가까운 높이에 오도록 레인마다 순서를 정한다. 이어진 것이 없으면 맨 아래다. */
function untangle(lanes: MapNode[][], edges: readonly MapEdge[]): void {
  const neighbours = new Map<string, string[]>();
  for (const { from, to } of edges) {
    neighbours.set(from, [...(neighbours.get(from) ?? []), to]);
    neighbours.set(to, [...(neighbours.get(to) ?? []), from]);
  }
  for (let round = 0; round < 6; round += 1) {
    const height = new Map(lanes.flatMap((lane) => lane.map((node, index) => [node.id, (index + 0.5) / lane.length] as const)));
    for (const lane of lanes) {
      const pull = (node: MapNode) => {
        const others = neighbours.get(node.id);
        return others ? others.reduce((sum, id) => sum + (height.get(id) ?? 0.5), 0) / others.length : 2;
      };
      const pulls = new Map(lane.map((node) => [node.id, pull(node)]));
      lane.sort((left, right) => pulls.get(left.id)! - pulls.get(right.id)!);
    }
  }
}

export function buildSystemMap(notes: readonly SystemNode[], { assistantMailbox = false, sessions }: MapContext = {}): SystemMap {
  const running = (id: string) => (id === "mcw" ? sessions?.total : id === "claude-code" ? sessions?.claude : id === "codex" ? sessions?.codex : id === "antigravity" ? sessions?.agy : 0) ?? 0;
  const nodes: MapNode[] = notes.map((note) => ({
    id: note.id,
    title: note.title,
    kind: note.kind,
    note,
    assistant: assistantOf(note),
    live: running(note.id) > 0 ? `세션 ${running(note.id)}개` : null,
  }));
  const stoppedIds = new Set(notes.filter((note) => note.phase === "stopped").map((note) => note.id));
  const edges = notes.flatMap(edgesOf).filter((edge) => !stoppedIds.has(edge.from) && !stoppedIds.has(edge.to));

  if (assistantMailbox) {
    const add = (id: string, title: string, kind: SystemKind, assistant: AssistantId | null) => {
      nodes.push({ id, title, kind, note: null, assistant, live: null });
      return id;
    };
    const mailbox = add(MAILBOX_ID, "비서 우편함", "channel", null);
    for (const assistant of ASSISTANT_IDS) {
      const known = nodes.find((node) => node.assistant === assistant)?.id ?? add(`assistant-${assistant}`, ASSISTANTS[assistant].name, "agent", assistant);
      if (!stoppedIds.has(known)) edges.push({ from: known, to: mailbox, access: "write", reads: true });
    }
    if (nodes.some((node) => node.id === "mcw")) edges.push({ from: "mcw", to: mailbox, access: "write", reads: true });
  }

  const lanes = LANES.map(({ title, kinds }) => ({ title, nodes: nodes.filter((node) => kinds.includes(node.kind) && !stoppedIds.has(node.id)) }));
  untangle(lanes.map((lane) => lane.nodes), edges);
  return { lanes, stopped: nodes.filter((node) => stoppedIds.has(node.id)), edges };
}

export interface MapLink {
  node: MapNode;
  label: string;
}

const accessLabel = (edge: MapEdge): string => (edge.access === "run" ? "실행" : edge.access === "read" ? "읽기" : edge.reads ? "읽기와 쓰기" : "쓰기");

/** 한 노드가 닿는 곳과 그 노드에 닿는 것. */
export function linksOf(map: SystemMap, id: string): { reaches: MapLink[]; reachedBy: MapLink[] } {
  const nodes = new Map(map.lanes.flatMap((lane) => lane.nodes).map((node) => [node.id, node]));
  const link = (edge: MapEdge, other: string): MapLink[] => {
    const node = nodes.get(other);
    return node ? [{ node, label: accessLabel(edge) }] : [];
  };
  return {
    reaches: map.edges.filter((edge) => edge.from === id).flatMap((edge) => link(edge, edge.to)),
    reachedBy: map.edges.filter((edge) => edge.to === id).flatMap((edge) => link(edge, edge.from)),
  };
}

// ── 자리 ─────────────────────────────────────────────────────────────────────────────────

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const PAD = 28;
const HEADER = 46;
const NODE_HEIGHT = 40;
const ROW = 58;

export interface MapLayout {
  boxes: Map<string, Box>;
  columns: { title: string; x: number; width: number }[];
  height: number;
}

/** 레인을 폭에 고르게 놓고, 노드가 적은 레인은 성기게 펼쳐 높이를 맞춘다. */
export function layoutSystemMap(map: SystemMap, width: number): MapLayout {
  const gap = Math.max(34, Math.min(110, width * 0.065));
  const column = (width - PAD * 2 - gap * (map.lanes.length - 1)) / map.lanes.length;
  const inner = Math.max(...map.lanes.map((lane) => lane.nodes.length), 1) * ROW;
  const boxes = new Map<string, Box>();
  const columns = map.lanes.map((lane, index) => {
    const x = PAD + index * (column + gap);
    const pitch = Math.min(inner / Math.max(1, lane.nodes.length), ROW * 1.7);
    const top = HEADER + (inner - pitch * lane.nodes.length) / 2;
    lane.nodes.forEach((node, row) => {
      boxes.set(node.id, { x, y: top + pitch * (row + 0.5) - NODE_HEIGHT / 2, width: column, height: NODE_HEIGHT });
    });
    return { title: lane.title, x, width: column };
  });
  return { boxes, columns, height: HEADER + inner + PAD / 2 };
}

/** 두 노드를 잇는 곡선. 같은 레인 안에서는 왼쪽으로 돌아간다. */
export function edgePath(from: Box, to: Box): string {
  const y1 = Math.round(from.y + from.height / 2);
  const y2 = Math.round(to.y + to.height / 2);
  if (from.x === to.x) {
    const bend = Math.round(from.x - Math.min(30, 14 + Math.abs(y2 - y1) * 0.08));
    return `M${Math.round(from.x)},${y1} C${bend},${y1} ${bend},${y2} ${Math.round(to.x)},${y2}`;
  }
  const rightward = to.x > from.x;
  const x1 = Math.round(rightward ? from.x + from.width : from.x);
  const x2 = Math.round(rightward ? to.x : to.x + to.width);
  const pull = Math.round((x2 - x1) * 0.45);
  return `M${x1},${y1} C${x1 + pull},${y1} ${x2 - pull},${y2} ${x2},${y2}`;
}
