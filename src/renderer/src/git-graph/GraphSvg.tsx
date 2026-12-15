import type { GitGraphLayout } from "@shared/git-graph-layout";
import type { GitGraphCommit } from "@shared/git-graph-types";
import type { MouseEvent } from "react";
import { useResolvedTheme } from "../theme";
import { laneColor } from "./graph-colors";
import { edgePath, laneX, ROW_HEIGHT, type RowMetrics } from "./graph-geometry";
import { isStash, isWorkingTree } from "./graph-rows";

const NODE_RADIUS = 4;

export interface GraphSvgProps {
  rows: readonly GitGraphCommit[];
  layout: GitGraphLayout;
  /** 지금 그리는 행의 범위(양 끝 포함). */
  first: number;
  last: number;
  width: number;
  /** 레인이 열보다 넓다. 잘린 자리를 흐려서 더 있다는 것을 보인다. */
  overflowing: boolean;
  metrics: RowMetrics;
  headHash: string | null;
  /** 이어진 커밋만 밝게. null이면 모두 밝다. */
  lineage: ReadonlySet<string> | null;
  /** 점 위에 올렸다. `at`은 그 점이 화면에 있는 자리. */
  onHover(hash: string | null, at?: DOMRect): void;
  onNodeClick(row: number, event: MouseEvent): void;
  onNodeMenu(row: number, event: MouseEvent): void;
}

/** 커밋 점과 선. 화면에 걸친 만큼만 그리고, SVG의 높이도 그만큼이다 — 만 개짜리 저장소에서도 무겁지 않다. */
export function GraphSvg({ rows, layout, first, last, width, overflowing, metrics, headHash, lineage, onHover, onNodeClick, onNodeMenu }: GraphSvgProps) {
  const theme = useResolvedTheme();
  const color = (index: number) => laneColor(index, theme);
  const rowY = metrics.center;
  const top = metrics.top(first);
  // 아직 안 불러온 부모로 가는 선은 목록 끝을 조금 지나서 흐려진다.
  const endY = metrics.height + ROW_HEIGHT;
  const height = Math.max(0, (last >= rows.length - 1 ? endY : metrics.top(last + 1)) - top);
  const inLineage = (hash: string | undefined) => lineage === null || (hash !== undefined && lineage.has(hash));

  const edges = layout.edges
    .filter((edge) => edge.fromRow <= last + 1 && (edge.toRow === null || edge.toRow >= first - 1))
    .map((edge) => {
      const child = rows[edge.fromRow]!;
      const parent = edge.toRow === null ? undefined : rows[edge.toRow]!.hash;
      const lit = inLineage(child.hash) && (parent === undefined || inLineage(parent));
      return {
        key: `${child.hash}:${edge.viaLane}:${edge.toLane}:${edge.isMerge ? "m" : "p"}`,
        d: edgePath(edge, rowY, endY),
        stroke: color(edge.colorIndex),
        className: [
          isWorkingTree(child) ? "gg-edge-pending" : isStash(child) ? "gg-edge-stash" : "",
          edge.toRow === null ? "gg-edge-open" : "",
          lit ? "" : "gg-faded",
        ]
          .filter(Boolean)
          .join(" "),
      };
    });

  return (
    <svg
      className={`gg-graph${overflowing ? " gg-graph-overflowing" : ""}`}
      style={{ top }}
      width={width}
      height={height}
      viewBox={`0 ${top} ${width} ${height}`}
      aria-hidden="true"
    >
      {/* 빛무리는 같은 선을 굵고 옅게 한 번 더 그린 것이다. 흐림 필터는 스크롤할 때마다 다시 계산돼 무겁다. */}
      <g className="gg-edges-glow">
        {edges.map((edge) => (
          <path key={edge.key} className={edge.className} d={edge.d} stroke={edge.stroke} />
        ))}
      </g>
      <g className="gg-edges">
        {edges.map((edge) => (
          <path key={edge.key} className={edge.className} d={edge.d} stroke={edge.stroke} />
        ))}
      </g>
      {layout.nodes.slice(first, last + 1).map((node) => {
        const commit = rows[node.row]!;
        const x = laneX(node.lane);
        const y = rowY(node.row);
        const stroke = color(node.colorIndex);
        const head = node.hash === headHash;
        return (
          <g
            key={node.hash}
            className={`gg-node${head ? " gg-node-head" : ""}${inLineage(node.hash) ? "" : " gg-faded"}`}
            onMouseEnter={(event) => onHover(node.hash, event.currentTarget.getBoundingClientRect())}
            onMouseLeave={() => onHover(null)}
            onClick={(event) => onNodeClick(node.row, event)}
            onContextMenu={(event) => onNodeMenu(node.row, event)}
          >
            {head ? <circle className="gg-node-pulse" cx={x} cy={y} r={NODE_RADIUS + 2} stroke={stroke} /> : null}
            {isWorkingTree(commit) ? (
              <circle className="gg-node-hollow" cx={x} cy={y} r={NODE_RADIUS} stroke={stroke} />
            ) : isStash(commit) ? (
              <>
                <circle className="gg-node-hollow" cx={x} cy={y} r={NODE_RADIUS + 0.5} stroke={stroke} />
                <circle cx={x} cy={y} r={1.8} fill={stroke} />
              </>
            ) : head ? (
              <>
                <circle className="gg-node-hollow" cx={x} cy={y} r={NODE_RADIUS + 1.5} stroke={stroke} />
                <circle cx={x} cy={y} r={NODE_RADIUS - 1} fill={stroke} />
              </>
            ) : (
              <circle className="gg-node-dot" cx={x} cy={y} r={NODE_RADIUS} fill={stroke} />
            )}
            <circle className="gg-node-hit" cx={x} cy={y} r={ROW_HEIGHT / 2 - 1} />
          </g>
        );
      })}
    </svg>
  );
}
