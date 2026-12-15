import type { SystemMapSnapshot, SystemNode } from "@shared/system-map-types";

/** 테스트용 노드. 이름이 곧 id다. */
export function node(id: string, patch: Partial<SystemNode> = {}): SystemNode {
  return {
    id,
    title: id,
    kind: "app",
    status: "사용 중",
    phase: "active",
    owner: null,
    updated: null,
    reads: [],
    writes: [],
    runs: [],
    sections: [],
    ...patch,
  };
}

export const readyMap = (nodes: SystemNode[]): SystemMapSnapshot => ({ state: "ready", nodes });
