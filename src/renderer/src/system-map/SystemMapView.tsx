import type { TerminalSessionView } from "@shared/api-types";
import type { SystemMapSnapshot } from "@shared/system-map-types";
import { AppWindow, Bot, Database, HardDrive, Laptop, Mail, Server, User, type LucideIcon } from "lucide-react";
import { useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import appIcon from "../../../../build/icon.png";
import { AntigravityIcon, ClaudeCodeIcon, CodexIcon, GitHubIcon, GoogleDriveIcon } from "../brand-icons";
import { errorMessage } from "../ipc-error";
import { Panel } from "../orchestra/AssistantDetail";
import { AssistantLogo } from "../orchestra/AssistantLogo";
import { useElementWidth } from "../use-element-width";
import { useLostFocus } from "../use-lost-focus";
import { buildSystemMap, edgePath, KIND_LABEL, layoutSystemMap, linksOf, type MapLink, type MapNode, type SystemMap } from "./system-map-model";

const DEFAULT_WIDTH = 1_000;
/** 이보다 좁으면 이름이 잘려 선 대신 묶음 목록으로 보인다. */
const LINES_MIN_WIDTH = 720;
/** 상세를 옆에 두어도 지도가 선을 그릴 수 있는 폭. 이보다 좁으면 지도 아래에 연다. */
const SIDE_DOCK_MIN_WIDTH = 1_120;
/** orchestra.css의 .orchestra-dock-side 폭과 바깥 여백. */
const SIDE_DOCK_WIDTH = 352;

const KIND_ICON: Record<MapNode["kind"], LucideIcon> = {
  person: User,
  device: Laptop,
  agent: Bot,
  app: AppWindow,
  record: Database,
  channel: Mail,
  storage: HardDrive,
  infra: Server,
};

/** 앱이 이미 로고를 가진 서비스. 나머지는 종류 아이콘이다. */
const BRAND: Record<string, typeof GitHubIcon> = { "claude-code": ClaudeCodeIcon, codex: CodexIcon, antigravity: AntigravityIcon, github: GitHubIcon, "google-drive": GoogleDriveIcon };

function NodeIcon({ node }: { node: MapNode }) {
  if (node.assistant) return <AssistantLogo person={node.assistant} />;
  if (node.id === "mcw") return <img src={appIcon} alt="" width={18} height={18} draggable={false} />;
  const Brand = BRAND[node.id];
  if (Brand) return <Brand size={16} />;
  const Icon = KIND_ICON[node.kind];
  return <Icon size={16} strokeWidth={1.8} aria-hidden="true" />;
}

const nodeLabel = (node: MapNode): string =>
  [node.title, KIND_LABEL[node.kind], node.note ? (node.note.phase === "active" ? null : node.note.status) : "노트 없음"].filter(Boolean).join(", ");

interface NodeButtonProps {
  node: MapNode;
  selected: boolean;
  /** 짚은 노드와 이어지지 않았다. */
  dim?: boolean;
  style?: CSSProperties;
  onSelect(id: string): void;
  onPoint?(id: string | null): void;
}

function NodeButton({ node, selected, dim = false, style, onSelect, onPoint }: NodeButtonProps) {
  const subtitle = node.live ?? (node.note ? (node.note.phase === "active" ? null : node.note.status) : "노트 없음");
  const className = ["system-node", selected ? "sel" : "", dim ? "dim" : "", node.note ? node.note.phase : "no-note", node.live ? "live" : ""].filter(Boolean).join(" ");
  return (
    <button
      type="button"
      className={className}
      style={style}
      aria-pressed={selected}
      aria-label={nodeLabel(node)}
      title={node.title}
      onClick={() => onSelect(node.id)}
      onMouseEnter={() => onPoint?.(node.id)}
      onMouseLeave={() => onPoint?.(null)}
      onFocus={() => onPoint?.(node.id)}
      onBlur={() => onPoint?.(null)}
    >
      <NodeIcon node={node} />
      <span>
        <b>{node.title}</b>
        {subtitle ? <small>{subtitle}</small> : null}
      </span>
    </button>
  );
}

function Links({ title, links, onSelect }: { title: string; links: readonly MapLink[]; onSelect(id: string): void }) {
  if (links.length === 0) return null;
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      <ul className="system-links">
        {links.map(({ node, label }) => (
          <li key={node.id}>
            <button type="button" className="system-link" aria-label={`${node.title}, ${label}`} onClick={() => onSelect(node.id)}>
              <NodeIcon node={node} />
              {node.title}
              <small>{label}</small>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NodeDetail({ map, node, onSelect, onClose }: { map: SystemMap; node: MapNode; onSelect(id: string): void; onClose(): void }) {
  const [error, setError] = useState<string | null>(null);
  const { reaches, reachedBy } = linksOf(map, node.id);
  const { note } = node;
  const openNote = () => {
    setError(null);
    void window.multiCliWork.systemMap.open(node.id).catch((reason: unknown) => setError(errorMessage(reason)));
  };
  return (
    <Panel
      title={node.title}
      meta={
        <>
          {[KIND_LABEL[node.kind], note?.owner].filter(Boolean).join(", ")}
          <br />
          {note ? [note.status, note.updated ? `${note.updated}에 고친 노트` : null].filter(Boolean).join(", ") : "시스템 지도에 아직 노트가 없습니다. 이 앱이 아는 연결만 보입니다."}
        </>
      }
      onClose={onClose}
    >
      <div className="system-detail">
        {note && note.sections.length > 0 ? (
          <dl>
            {note.sections.map(({ heading, body }) => (
              <div key={heading}>
                <dt>{heading}</dt>
                <dd>{body}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <div>
          <Links title="닿는 곳" links={reaches} onSelect={onSelect} />
          <Links title="이것에 닿는 것" links={reachedBy} onSelect={onSelect} />
          {note ? (
            <button type="button" className="orchestra-quiet" onClick={openNote}>
              노트 열기
            </button>
          ) : null}
          {error ? <p role="alert">노트를 열지 못했습니다. {error}</p> : null}
        </div>
      </div>
    </Panel>
  );
}

interface SystemMapViewProps {
  snapshot: SystemMapSnapshot;
  sessions: readonly TerminalSessionView[];
  /** 비서 우편함이 연결돼 있다. */
  assistantMailbox: boolean;
  /** 보기 전환과 같은 줄에 이 보기의 버튼을 둘 자리. 없으면 지도 위에 그린다. */
  toolbar: HTMLElement | null;
  onReload(): void;
}

/** 시스템 지도 노트를 한 장으로. 선은 흐리게 두고, 짚거나 고른 것의 선만 밝힌다. */
export function SystemMapView({ snapshot, sessions, assistantMailbox, toolbar, onReload }: SystemMapViewProps) {
  const [viewRef, width] = useElementWidth<HTMLDivElement>(DEFAULT_WIDTH);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pointed, setPointed] = useState<string | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const trackFocus = useLostFocus(dockRef);

  const alive = sessions.filter((session) => session.status !== "exited" && session.status !== "error");
  const total = alive.length;
  const claude = alive.filter((session) => session.kind === "claude").length;
  const codex = alive.filter((session) => session.kind === "codex").length;
  const agy = alive.filter((session) => session.kind === "agy").length;
  const map = useMemo(
    () => buildSystemMap(snapshot.nodes, { assistantMailbox, sessions: { total, claude, codex, agy } }),
    [snapshot, assistantMailbox, total, claude, codex, agy],
  );
  const nodes = useMemo(() => [...map.lanes.flatMap((lane) => lane.nodes), ...map.stopped], [map]);
  const selected = nodes.find((node) => node.id === selectedId) ?? null;

  const sideDock = width >= SIDE_DOCK_MIN_WIDTH;
  const mapWidth = selected && sideDock ? width - SIDE_DOCK_WIDTH : width;
  const lines = mapWidth >= LINES_MIN_WIDTH;
  const layout = useMemo(() => layoutSystemMap(map, mapWidth), [map, mapWidth]);

  const focus = pointed ?? selected?.id ?? null;
  const touching = new Set(map.edges.flatMap((edge) => (edge.from === focus || edge.to === focus ? [edge.from, edge.to] : [])));
  const isDim = (id: string) => focus !== null && id !== focus && !touching.has(id);
  const select = (id: string) => setSelectedId((current) => (current === id ? null : id));

  const tools = (
    <div className="orchestra-tools">
      <button type="button" className="text-button" onClick={onReload}>
        다시 읽기
      </button>
    </div>
  );

  return (
    <div
      ref={viewRef}
      className="orchestra system-map"
      onFocus={trackFocus}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !selected) return;
        event.stopPropagation();
        setSelectedId(null);
      }}
    >
      {toolbar ? createPortal(tools, toolbar) : tools}
      <div className="orchestra-scene">
        <section aria-label="시스템 지도" className="system-canvas" style={{ width: mapWidth }}>
          {snapshot.state === "loading" ? <p className="orchestra-empty">시스템 지도를 읽는 중입니다.</p> : null}
          {lines ? (
            <div className="system-lanes" style={{ height: layout.height }}>
              <svg aria-hidden="true">
                {map.edges.map((edge) => {
                  const [from, to] = [layout.boxes.get(edge.from), layout.boxes.get(edge.to)];
                  if (!from || !to) return null;
                  const on = focus !== null && (edge.from === focus || edge.to === focus);
                  return <path key={`${edge.from}>${edge.to}:${edge.access}`} className={`system-edge ${edge.access}${on ? " on" : focus ? " off" : ""}`} d={edgePath(from, to)} />;
                })}
              </svg>
              {layout.columns.map((column) => (
                <h3 key={column.title} style={{ left: column.x, width: column.width }}>
                  {column.title}
                </h3>
              ))}
              {map.lanes.flatMap((lane) => lane.nodes).map((node) => {
                const box = layout.boxes.get(node.id)!;
                return (
                  <NodeButton
                    key={node.id}
                    node={node}
                    selected={node.id === selected?.id}
                    dim={isDim(node.id)}
                    style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
                    onSelect={select}
                    onPoint={setPointed}
                  />
                );
              })}
            </div>
          ) : (
            map.lanes
              .filter((lane) => lane.nodes.length > 0)
              .map((lane) => (
                <section key={lane.title} aria-label={lane.title} className="system-group">
                  <h3>{lane.title}</h3>
                  {lane.nodes.map((node) => (
                    <NodeButton key={node.id} node={node} selected={node.id === selected?.id} onSelect={select} />
                  ))}
                </section>
              ))
          )}
          <footer>
            {map.stopped.length > 0 ? (
              <section aria-label="멈춘 것" className="system-group">
                <h3>멈춘 것</h3>
                {map.stopped.map((node) => (
                  <NodeButton key={node.id} node={node} selected={node.id === selected?.id} onSelect={select} />
                ))}
              </section>
            ) : null}
            {lines ? (
              <p className="system-key" aria-hidden="true">
                {(["write", "read", "run"] as const).map((access) => (
                  <span key={access}>
                    <svg viewBox="0 0 28 4">
                      <path className={`system-edge on ${access}`} d="M0,2 H28" />
                    </svg>
                    {{ write: "쓰기", read: "읽기", run: "실행" }[access]}
                  </span>
                ))}
              </p>
            ) : null}
          </footer>
        </section>
        {selected ? (
          <div ref={dockRef} tabIndex={-1} className={sideDock ? "orchestra-dock-side" : "orchestra-dock-below"}>
            <NodeDetail key={selected.id} map={map} node={selected} onSelect={setSelectedId} onClose={() => setSelectedId(null)} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
