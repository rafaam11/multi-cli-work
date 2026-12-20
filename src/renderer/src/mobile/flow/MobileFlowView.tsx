import { ArrowLeft, CloudDownload, GitBranch, LayoutGrid, ListTodo, Lock, Monitor, User, Waypoints, Zap, ZapOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { DUET_NODE_ID, MCW_NODE_ID, pcNodeId, type FlowSignal } from "@shared/flow-signals";
import { duetHasNewCommits } from "@shared/duet-types";
import type { RemoteFlowSignal, RemoteFlowSnapshot } from "@shared/remote-flow-types";
import { AgentIcon, GoogleDriveIcon } from "../../brand-icons";
import { buildCrossPcView, type CrossPcPcView } from "../../cross-pc-model";
import { layoutFlow, signalPath } from "../../flow/flow-layout";
import { buildFlowGraph, type FlowNode } from "../../flow/flow-model";
import { usePrefersReducedMotion, useStoredFlag } from "../../flow/use-flow-data";
import { motionDuration } from "../../motion-tokens";
import { useTransientSet } from "../../use-transient-set";
import type { RemoteClient } from "../remote-client";
import { remoteAgent } from "../session-list-model";
import { MobileFlowDetail } from "./MobileFlowDetail";
import { useRemoteFlow } from "./use-remote-flow";
import "./mobile-flow.css";

/**
 * 폰·원격 웹의 흐름 보기(2026-12-11). 데스크톱 LiveFlowView와 같은 그래프·배치(buildFlowGraph·layoutFlow)를
 * 호스트가 보낸 한 장으로 그린다. 화면 전체를 덮고, 노드 상세는 좁으면 아래 시트, 넓으면 옆 패널로 연다.
 * 보드 신호는 호스트가 보내고, 다른 PC 도착·Drive 발행 신호는 데스크톱처럼 앞뒤 장을 비교해 여기서 낸다.
 */

export const MOBILE_FLOW_ANIMATIONS_KEY = "mcw.mobile.flowAnimations";
export const MOBILE_FLOW_SIGNAL_MS = Math.round(motionDuration.signal * 1000);
/** 상세를 옆에 둘 최소 폭 — 데스크톱 흐름 보기와 같다. */
const SIDE_PANEL_MIN_WIDTH = 760;
/** mobile-flow.css의 .mf-detail-side 폭과 같다. */
const SIDE_PANEL_WIDTH = 288;
const DEFAULT_WIDTH = 390;

export interface MobileFlowViewProps {
  client: RemoteClient;
  /** 네이티브 폰 앱의 흐름 탭에 끼워 넣었을 때 true. 닫기 버튼을 숨기고 Esc로 창을 닫지 않는다. */
  embedded?: boolean;
  onClose(): void;
  onOpenSession(sessionId: string): void;
}

function useElementWidth<T extends HTMLElement>(): [RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    if (element.clientWidth > 0) setWidth(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function NodeIcon({ node }: { node: FlowNode }): ReactNode {
  switch (node.kind) {
    case "user":
      return <User size={15} aria-hidden="true" />;
    case "mcw":
      return <LayoutGrid size={15} aria-hidden="true" />;
    case "session":
      return <AgentIcon agent={remoteAgent({ kind: node.agentId ?? "shell" })} size={15} />;
    case "folder":
      return node.folderRole === "docs" ? <GoogleDriveIcon size={14} /> : <GitBranch size={14} aria-hidden="true" />;
    case "linear":
      return <ListTodo size={14} aria-hidden="true" />;
    case "pc":
      return <Monitor size={14} aria-hidden="true" />;
    case "duet":
      return <CloudDownload size={14} aria-hidden="true" />;
  }
}

const LEGEND: { tone: string; label: string }[] = [
  { tone: "working", label: "작업" },
  { tone: "awaiting-input", label: "입력" },
  { tone: "awaiting-approval", label: "승인" },
  { tone: "error", label: "오류" },
];

/** 원격 흐름의 다른 PC 기록을 데스크톱 모델에 넣을 모양으로. 요청 문구는 호스트가 이미 뺐다. */
export function remotePcView(flow: RemoteFlowSnapshot, now: number): CrossPcPcView[] {
  const entries = flow.pcs.map((entry) => ({
    ...entry,
    sessions: entry.sessions.map((session) => ({ ...session, lastPrompt: null })),
  }));
  const hosts = Object.entries(flow.hostLinks).map(([hostId, link]) => ({ hostId, link }));
  return buildCrossPcView(entries, hosts, now);
}

export function MobileFlowView({ client, embedded = false, onClose, onOpenSession }: MobileFlowViewProps) {
  const [viewRef, viewWidth] = useElementWidth<HTMLDivElement>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [animationsOn, setAnimationsOn] = useStoredFlag(MOBILE_FLOW_ANIMATIONS_KEY, true);
  const reducedMotion = usePrefersReducedMotion();
  const animate = animationsOn && !reducedMotion;

  const signals = useTransientSet<string, FlowSignal>(MOBILE_FLOW_SIGNAL_MS);
  const signalSeq = useRef(0);
  const seenKeys = useRef(new Set<string>());
  const flashSignal = signals.flash;
  const emit = useCallback(
    (signal: FlowSignal | RemoteFlowSignal) => {
      if (signal.key) {
        if (seenKeys.current.has(signal.key)) return;
        seenKeys.current.add(signal.key);
        if (seenKeys.current.size > 500) seenKeys.current = new Set([...seenKeys.current].slice(-250));
      }
      signalSeq.current += 1;
      flashSignal(`${signal.from}>${signal.to}#${signalSeq.current}`, signal);
    },
    [flashSignal],
  );

  const flow = useRemoteFlow(client, emit);
  const now = useMemo(() => Date.now(), [flow]);
  const pcs = useMemo(() => (flow ? remotePcView(flow, now) : []), [flow, now]);

  // 앞 장과 비교한 신호: 다른 PC의 기록이 새로 쓰였으면 도착, Drive 발행 시각이 나아갔으면 켜진 PC로 발행.
  const previous = useRef<RemoteFlowSnapshot | null>(null);
  useEffect(() => {
    if (!flow) return;
    const before = previous.current;
    previous.current = flow;
    if (!before) return;
    const written = new Map(before.pcs.map((entry) => [entry.hostId, entry.writtenAt]));
    for (const entry of flow.pcs) {
      const was = written.get(entry.hostId);
      if (was !== undefined && was !== entry.writtenAt) emit({ from: pcNodeId(entry.hostId), to: MCW_NODE_ID, tone: "arrive" });
    }
    // Duet이 새 커밋을 올렸으면 Duet에서 MCW로 도착. 구버전 호스트는 duet을 싣지 않는다.
    if (duetHasNewCommits(before.duet ?? null, flow.duet ?? null)) emit({ from: DUET_NODE_ID, to: MCW_NODE_ID, tone: "arrive" });
    const published = flow.drive.lastPublishedAt;
    if (published && before.drive.lastPublishedAt && published > before.drive.lastPublishedAt) {
      for (const pc of pcs) if (pc.status === "on") emit({ from: MCW_NODE_ID, to: pcNodeId(pc.hostId), tone: "publish" });
    }
  }, [flow, pcs, emit]);

  const graph = useMemo(
    () =>
      flow
        ? buildFlowGraph({
            sessions: flow.sessions,
            projects: flow.projects,
            workProjects: flow.workProjects,
            projectMembership: flow.projectMembership,
            agents: flow.agents,
            excludedWorkProjects: flow.excludedWorkProjects,
            pcs,
            linear: flow.linear,
            duet: flow.duet ?? null,
          })
        : null,
    [flow, pcs],
  );

  const selected = graph?.nodes.find((node) => node.id === selectedId) ?? null;
  const panelMode: "side" | "sheet" = viewWidth >= SIDE_PANEL_MIN_WIDTH ? "side" : "sheet";
  const canvasWidth = (selected && panelMode === "side" ? viewWidth - SIDE_PANEL_WIDTH - 8 : viewWidth) - 2;
  const layout = useMemo(() => (graph ? layoutFlow(graph, canvasWidth) : null), [graph, canvasWidth]);

  useEffect(() => {
    if (selectedId && graph && !graph.nodes.some((node) => node.id === selectedId)) setSelectedId(null);
  }, [graph, selectedId]);

  // 원격 웹(키보드)에서는 Esc로 상세부터, 다음에 화면을 닫는다. 탭에 끼워 넣었을 때는 상세만 닫는다.
  const latest = useRef({ selectedId, onClose, embedded });
  latest.current = { selectedId, onClose, embedded };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (latest.current.selectedId) setSelectedId(null);
      else if (!latest.current.embedded) latest.current.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const activeSignals = [...signals.map.entries()];
  const hitNodes = new Set(activeSignals.flatMap(([, signal]) => [signal.from, signal.to]));

  return (
    <div
      ref={viewRef}
      className={`flow-view mf-screen panel-${panelMode}`}
      role={embedded ? "region" : "dialog"}
      aria-modal={embedded ? undefined : "true"}
      aria-label="실시간 흐름"
    >
      <header className="mf-bar">
        {embedded ? null : (
          <button type="button" className="mf-icon" onClick={onClose} aria-label="흐름 닫기">
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
        )}
        <span className="mf-title">
          <Waypoints size={13} aria-hidden="true" />
          <span>LIVE FLOW</span>
        </span>
        <ul className="mf-legend" aria-label="범례">
          {LEGEND.map((item) => (
            <li key={item.tone} className={`tone-${item.tone}`}>
              <span className="mf-swatch" aria-hidden="true" />
              {item.label}
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="mf-icon mf-motion"
          aria-pressed={animationsOn}
          aria-label={animationsOn ? "흐름 애니메이션 끄기" : "흐름 애니메이션 켜기"}
          title={animationsOn && !animate ? "기기 설정에서 애니메이션 줄이기가 켜져 있어 멈춰 있습니다" : undefined}
          onClick={() => setAnimationsOn(!animationsOn)}
        >
          {animationsOn ? <Zap size={14} aria-hidden="true" /> : <ZapOff size={14} aria-hidden="true" />}
        </button>
      </header>
      <div className="mf-body">
        <div className="mf-canvas" data-animate={animate ? "on" : "off"}>
          {flow && graph && layout ? (
            <div className="mf-stage" style={{ width: layout.width, height: layout.height }}>
              <svg className="mf-edges" width={layout.width} height={layout.height} aria-hidden="true">
                {graph.edges.map((edge) => {
                  const d = layout.paths[edge.id];
                  if (!d) return null;
                  const hit = !animate && hitNodes.has(edge.from) && hitNodes.has(edge.to);
                  return <path key={edge.id} d={d} className={`mf-edge kind-${edge.kind} tone-${edge.tone}${hit ? " signal-hit" : ""}`} />;
                })}
              </svg>
              {graph.nodes.map((node) => {
                const rect = layout.rects[node.id];
                if (!rect) return null;
                const style: CSSProperties = { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
                const classes = [
                  "mf-node",
                  `kind-${node.kind}`,
                  `tone-${node.tone}`,
                  !animate && hitNodes.has(node.id) ? "signal-hit" : "",
                  node.id === selectedId ? "selected" : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <button
                    key={node.id}
                    type="button"
                    className={classes}
                    style={style}
                    aria-pressed={node.id === selectedId}
                    aria-label={`${node.label}, ${node.sublabel}${node.excluded ? ", Drive 발행 제외" : ""}`}
                    onClick={() => setSelectedId(node.id === selectedId ? null : node.id)}
                  >
                    <span className="mf-node-icon">
                      <NodeIcon node={node} />
                    </span>
                    <span className="mf-node-copy">
                      <span className="mf-node-label">{node.label}</span>
                      <span className="mf-node-sub">{node.sublabel}</span>
                    </span>
                    {node.excluded ? (
                      <span className="mf-node-lock" title="Drive 발행 제외">
                        <Lock size={10} aria-hidden="true" />
                      </span>
                    ) : null}
                  </button>
                );
              })}
              {animate
                ? activeSignals.map(([key, signal]) => {
                    const d = signalPath(layout, signal.from, signal.to);
                    if (!d) return null;
                    return <span key={key} className={`mf-signal tone-${signal.tone}`} style={{ offsetPath: `path("${d}")` }} aria-hidden="true" />;
                  })
                : null}
              {flow.sessions.length === 0 ? <p className="mf-empty-canvas">세션을 시작하면 여기에 흐름이 그려집니다</p> : null}
            </div>
          ) : (
            <p className="mf-loading" role="status">
              흐름을 불러오는 중입니다
            </p>
          )}
        </div>
        {flow && selected ? (
          <MobileFlowDetail
            node={selected}
            flow={flow}
            pcs={pcs}
            now={now}
            mode={panelMode}
            onOpenSession={onOpenSession}
            onClose={() => setSelectedId(null)}
          />
        ) : null}
      </div>
    </div>
  );
}
