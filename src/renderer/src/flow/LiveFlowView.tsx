import type { AgentView } from "@shared/agent-types";
import type { TerminalSessionView } from "@shared/api-types";
import type { BoardMessage } from "@shared/board-types";
import type { SharedProject } from "@shared/project-types";
import type { SessionIndicators } from "@shared/terminal-types";
import type { WorkProject, WorkProjectRole } from "@shared/work-project-types";
import { duetFlowSummary, duetHasNewCommits, type DuetSnapshot } from "@shared/duet-types";
import { CloudDownload, GitBranch, LayoutGrid, ListTodo, Lock, Monitor, User, Waypoints, Zap, ZapOff } from "lucide-react";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { AgentIcon, GoogleDriveIcon } from "../brand-icons";
import { buildCrossPcView } from "../cross-pc-model";
import { motionDuration } from "../motion-tokens";
import { findAgent } from "../session-labels";
import { SessionSignalsContext, signalClassOf } from "../session-signals";
import { useCrossPcHandoff } from "../use-cross-pc-handoff";
import { useTransientSet } from "../use-transient-set";
import { FlowDetailPanel } from "./FlowDetailPanel";
import { layoutFlow, signalPath } from "./flow-layout";
import {
  DUET_NODE_ID,
  MCW_NODE_ID,
  buildFlowGraph,
  pcNodeId,
  signalsFromBoardMessage,
  type FlowNode,
  type FlowSignal,
} from "./flow-model";
import {
  useFlowBoard,
  useFlowDriveStatus,
  useFlowLinear,
  useFlowSessionRecords,
  usePrefersReducedMotion,
  useStoredFlag,
} from "./use-flow-data";

/** 신호 하나가 화면에 머무는 시간 — CSS의 --motion-duration-signal과 같다. */
export const FLOW_SIGNAL_MS = Math.round(motionDuration.signal * 1000);
export const FLOW_ANIMATIONS_KEY = "mcw.flowView.animations";
/**
 * 상세 패널을 옆에 둘 수 있는 최소 폭. 패널을 빼고도 캔버스가 좁은 배치(나·MCW를 쌓은 3열)로 읽히는 폭이다 —
 * 양쪽 사이드바를 연 보통 창의 본문(약 800px)에서도 옆에 열린다. 이보다 좁으면 캔버스 아래 시트로 연다.
 */
const SIDE_PANEL_MIN_WIDTH = 760;
/** index.css의 .flow-detail 폭과 같다. */
const SIDE_PANEL_WIDTH = 288;
const DEFAULT_WIDTH = 960;

interface LiveFlowViewProps {
  sessions: TerminalSessionView[];
  projects: SharedProject[];
  workProjects: WorkProject[];
  projectMembership: Record<string, { workProjectId: string; role: WorkProjectRole }>;
  agents: AgentView[];
  sessionIndicators?: Readonly<Record<string, SessionIndicators>>;
  excludedWorkProjects: readonly string[];
  /** 앱 설정의 "애니메이션 줄이기". */
  reduceMotion: boolean;
  appVersion: string;
  /** Duet 커밋 수신 스냅샷. 없으면 Duet 노드를 그리지 않는다. */
  duet?: DuetSnapshot | null;
  onSelectSession(session: TerminalSessionView): void;
}

/** 이 요소의 폭(CSS 픽셀). ResizeObserver가 없는 환경(jsdom)에서는 기본값이다. */
function useElementWidth<T extends HTMLElement>(): [RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver((entries) => {
      const next = Math.round(entries[0]?.contentRect.width ?? 0);
      if (next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function progressSuffixFor(indicators: Readonly<Record<string, SessionIndicators>> | undefined) {
  return (sessionId: string): string => {
    const progress = indicators?.[sessionId]?.progress;
    if (!progress) return "";
    if (progress.value !== null && progress.state !== "indeterminate") return ` · ${progress.value}%`;
    return "";
  };
}

function NodeIcon({ node, agents }: { node: FlowNode; agents: readonly AgentView[] }): ReactNode {
  switch (node.kind) {
    case "user":
      return <User size={16} aria-hidden="true" />;
    case "mcw":
      return <LayoutGrid size={16} aria-hidden="true" />;
    case "session":
      return <AgentIcon agent={node.agentId ? findAgent(agents, node.agentId) : undefined} size={16} />;
    case "folder":
      return node.folderRole === "docs" ? <GoogleDriveIcon size={15} /> : <GitBranch size={15} aria-hidden="true" />;
    case "linear":
      return <ListTodo size={15} aria-hidden="true" />;
    case "pc":
      return <Monitor size={15} aria-hidden="true" />;
    case "duet":
      return <CloudDownload size={15} aria-hidden="true" />;
  }
}

const LEGEND: { tone: string; label: string }[] = [
  { tone: "working", label: "작업 중" },
  { tone: "awaiting-input", label: "입력 대기" },
  { tone: "awaiting-approval", label: "승인 대기" },
  { tone: "error", label: "오류" },
];

export function LiveFlowView({
  sessions,
  projects,
  workProjects,
  projectMembership,
  agents,
  sessionIndicators,
  excludedWorkProjects,
  reduceMotion,
  appVersion,
  duet = null,
  onSelectSession,
}: LiveFlowViewProps) {
  const [viewRef, viewWidth] = useElementWidth<HTMLElement>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [animationsOn, setAnimationsOn] = useStoredFlag(FLOW_ANIMATIONS_KEY, true);
  const osReducedMotion = usePrefersReducedMotion();
  const animate = animationsOn && !reduceMotion && !osReducedMotion;
  const completionSignals = useContext(SessionSignalsContext);

  const signals = useTransientSet<string, FlowSignal>(FLOW_SIGNAL_MS);
  const signalSeq = useRef(0);
  const seenSignalKeys = useRef(new Set<string>());
  const flashSignal = signals.flash;
  const emit = useCallback(
    (signal: FlowSignal) => {
      if (signal.key) {
        // 같은 전달의 두 번째 사본은 건너뛴다. 기억은 최근 것만 — 오래 켜 둬도 늘어나지 않게.
        if (seenSignalKeys.current.has(signal.key)) return;
        seenSignalKeys.current.add(signal.key);
        if (seenSignalKeys.current.size > 500) {
          seenSignalKeys.current = new Set([...seenSignalKeys.current].slice(-250));
        }
      }
      signalSeq.current += 1;
      flashSignal(`${signal.from}>${signal.to}#${signalSeq.current}`, signal);
    },
    [flashSignal],
  );

  const records = useFlowSessionRecords();
  const { pcs: pcEntries, hosts } = useCrossPcHandoff();
  const pcs = useMemo(() => buildCrossPcView(pcEntries, hosts, Date.now()), [pcEntries, hosts]);
  const onlinePcs = useRef<string[]>([]);
  onlinePcs.current = pcs.filter((pc) => pc.status === "on").map((pc) => pc.hostId);

  // 다른 PC의 기록이 새로 쓰였으면 그 PC에서 MCW로 신호가 들어온다. 처음 읽은 목록은 신호가 아니다.
  const lastWritten = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const previous = lastWritten.current;
    const next = new Map(pcEntries.map((entry) => [entry.hostId, entry.writtenAt]));
    if (previous) {
      for (const [hostId, writtenAt] of next) {
        const before = previous.get(hostId);
        if (before !== undefined && before !== writtenAt) emit({ from: pcNodeId(hostId), to: MCW_NODE_ID, tone: "arrive" });
      }
    }
    lastWritten.current = next;
  }, [pcEntries, emit]);

  const drive = useFlowDriveStatus(() => {
    for (const hostId of onlinePcs.current) emit({ from: MCW_NODE_ID, to: pcNodeId(hostId), tone: "publish" });
  });

  const folderIds = useMemo(
    () => [...new Set(sessions.flatMap((session) => (session.projectId ? [session.projectId] : [])))],
    [sessions],
  );
  const onBoardMessage = useCallback(
    (message: BoardMessage) => {
      for (const signal of signalsFromBoardMessage(message)) emit(signal);
    },
    [emit],
  );
  const latestJk = useFlowBoard(folderIds, onBoardMessage);
  const linear = useFlowLinear(folderIds);

  // Duet이 새 커밋을 올렸으면 Duet에서 MCW로 신호가 들어온다. 처음 받은 목록은 신호가 아니다.
  const duetSummary = useMemo(() => duetFlowSummary(duet), [duet]);
  const lastDuet = useRef<typeof duetSummary>(null);
  useEffect(() => {
    if (duetHasNewCommits(lastDuet.current, duetSummary)) emit({ from: DUET_NODE_ID, to: MCW_NODE_ID, tone: "arrive" });
    if (duetSummary) lastDuet.current = duetSummary;
  }, [duetSummary, emit]);

  const graph = useMemo(
    () =>
      buildFlowGraph({
        sessions,
        projects,
        workProjects,
        projectMembership,
        agents,
        excludedWorkProjects,
        pcs,
        linear: linear.summary,
        duet: duetSummary,
        progressSuffix: progressSuffixFor(sessionIndicators),
      }),
    [sessions, projects, workProjects, projectMembership, agents, excludedWorkProjects, pcs, linear.summary, duetSummary, sessionIndicators],
  );

  const selected = graph.nodes.find((node) => node.id === selectedId) ?? null;
  const panelMode: "side" | "sheet" = viewWidth >= SIDE_PANEL_MIN_WIDTH ? "side" : "sheet";
  // 캔버스 테두리 1px씩을 빼야 가로 스크롤이 생기지 않는다.
  const canvasWidth = (selected && panelMode === "side" ? viewWidth - SIDE_PANEL_WIDTH - 12 : viewWidth) - 2;
  const layout = useMemo(() => layoutFlow(graph, canvasWidth), [graph, canvasWidth]);

  // 노드가 그래프에서 사라지면(세션 제거 등) 선택도 놓는다.
  useEffect(() => {
    if (selectedId && !graph.nodes.some((node) => node.id === selectedId)) setSelectedId(null);
  }, [graph, selectedId]);

  const activeSignals = [...signals.map.entries()];
  const hitNodes = new Set(activeSignals.flatMap(([, signal]) => [signal.from, signal.to]));

  return (
    <section
      ref={viewRef}
      className={`flow-view panel-${panelMode}${layout.narrow ? " narrow" : ""}`}
      aria-label="실시간 흐름"
    >
      <div className="flow-toolbar">
        <span className="flow-title">
          <Waypoints size={14} aria-hidden="true" />
          <span>LIVE FLOW</span>
        </span>
        <ul className="flow-legend" aria-label="범례">
          {LEGEND.map((item) => (
            <li key={item.tone} className={`tone-${item.tone}`}>
              <span className="flow-legend-swatch" aria-hidden="true" />
              {item.label}
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="flow-motion-toggle"
          aria-pressed={animationsOn}
          onClick={() => setAnimationsOn(!animationsOn)}
          title={
            animationsOn && !animate
              ? "앱 또는 OS 설정에서 애니메이션 줄이기가 켜져 있어 멈춰 있습니다"
              : animationsOn
                ? "흐름 애니메이션 끄기"
                : "흐름 애니메이션 켜기"
          }
        >
          {animationsOn ? <Zap size={13} aria-hidden="true" /> : <ZapOff size={13} aria-hidden="true" />}
          <span>애니메이션</span>
        </button>
      </div>
      <div className="flow-body">
        <div className="flow-canvas" data-animate={animate ? "on" : "off"}>
          <div className="flow-stage" style={{ width: layout.width, height: layout.height }}>
            <svg className="flow-edges" width={layout.width} height={layout.height} aria-hidden="true">
              {graph.edges.map((edge) => {
                const d = layout.paths[edge.id];
                if (!d) return null;
                const hit = !animate && hitNodes.has(edge.from) && hitNodes.has(edge.to);
                return (
                  <path
                    key={edge.id}
                    d={d}
                    className={`flow-edge kind-${edge.kind} tone-${edge.tone}${hit ? " signal-hit" : ""}`}
                  />
                );
              })}
            </svg>
            {graph.nodes.map((node) => {
              const rect = layout.rects[node.id];
              if (!rect) return null;
              const style: CSSProperties = { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
              const classes = [
                "flow-node",
                `kind-${node.kind}`,
                `tone-${node.tone}`,
                node.sessionId ? signalClassOf(completionSignals, node.sessionId) : "",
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
                  <span className="flow-node-icon">
                    <NodeIcon node={node} agents={agents} />
                  </span>
                  <span className="flow-node-copy">
                    <span className="flow-node-label">{node.label}</span>
                    <span className="flow-node-sub">{node.sublabel}</span>
                  </span>
                  {node.excluded ? (
                    <span className="flow-node-lock" title="Drive 발행 제외">
                      <Lock size={11} aria-hidden="true" />
                    </span>
                  ) : null}
                </button>
              );
            })}
            {animate
              ? activeSignals.map(([key, signal]) => {
                  const d = signalPath(layout, signal.from, signal.to);
                  if (!d) return null;
                  return (
                    <span
                      key={key}
                      className={`flow-signal tone-${signal.tone}`}
                      style={{ offsetPath: `path("${d}")` }}
                      aria-hidden="true"
                    />
                  );
                })
              : null}
            {sessions.length === 0 ? <p className="flow-empty">세션을 시작하면 여기에 흐름이 그려집니다</p> : null}
          </div>
        </div>
        {selected ? (
          <FlowDetailPanel
            node={selected}
            mode={panelMode}
            sessions={sessions}
            projects={projects}
            workProjects={workProjects}
            agents={agents}
            records={records}
            latestJk={latestJk}
            indicators={sessionIndicators}
            linear={linear}
            pcs={pcs}
            drive={drive}
            excludedWorkProjects={excludedWorkProjects}
            appVersion={appVersion}
            duet={duet}
            onSelectSession={onSelectSession}
            onClose={() => setSelectedId(null)}
          />
        ) : null}
      </div>
    </section>
  );
}
