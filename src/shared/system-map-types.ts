/** 시스템 지도 노트에 적힌 종류. */
export const SYSTEM_KINDS = ["person", "device", "agent", "app", "record", "channel", "storage", "infra"] as const;
export type SystemKind = (typeof SYSTEM_KINDS)[number];

/** 서비스, 에이전트, 기기 하나. 노트 하나가 노드 하나다. */
export interface SystemNode {
  /** 노트 파일 이름(확장자 없이). 노트끼리의 링크가 이 이름을 가리킨다. */
  id: string;
  title: string;
  kind: SystemKind;
  /** 노트에 적힌 상태 그대로. */
  status: string;
  phase: "active" | "planned" | "stopped";
  owner: string | null;
  /** 노트를 마지막으로 고친 날(YYYY-MM-DD). */
  updated: string | null;
  /** 이 노드가 읽는 곳, 쓰는 곳, 돌리는 것의 id. 지도에 없는 이름은 빠진다. */
  reads: string[];
  writes: string[];
  runs: string[];
  /** 목표(기기는 역할), 하지 않는 일, 열린 질문. 일반 텍스트다. */
  sections: { heading: string; body: string }[];
}

export interface SystemMapSnapshot {
  /** loading은 렌더러가 아직 읽지 않았을 때만 쓴다. */
  state: "loading" | "ready" | "missing";
  nodes: SystemNode[];
}

export const LOADING_SYSTEM_MAP: SystemMapSnapshot = { state: "loading", nodes: [] };
export const MISSING_SYSTEM_MAP: SystemMapSnapshot = { state: "missing", nodes: [] };
