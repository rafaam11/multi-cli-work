import type {
  ProcessGroup,
  ProcessKillFailure,
  ProcessKillRequest,
  ProcessKillResult,
  ProcessListSnapshot,
  ProcessOrphan,
  ProcessRow,
  SystemMonitorState,
} from "@shared/system-monitor-types";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { gaugeLevel } from "./usage-format";

/** What the gauge needs from main; tests pass a fake. */
export interface SystemMonitorApi {
  openProcesses(): Promise<ProcessListSnapshot | null>;
  closeProcesses(): Promise<void>;
  onProcesses(listener: (snapshot: ProcessListSnapshot) => void): () => void;
  kill(request: ProcessKillRequest): Promise<ProcessKillResult>;
}

type SortKey = "cpu" | "memory" | "gpu";

/** Main closes a list the window stops asking for; this is well inside its patience. */
const KEEP_OPEN_MS = 10_000;
/** How long a kill button stays armed, and a failure stays on screen. */
const CONFIRM_MS = 3_000;
const FAILURE_MS = 6_000;

const FAILURE_TEXT: Record<ProcessKillFailure, string> = {
  denied: "권한이 없어 끌 수 없습니다",
  gone: "이미 끝난 프로세스입니다",
  protected: "끌 수 없는 프로세스입니다",
  failed: "종료하지 못했습니다",
};

const percent = (value: number): string => `${Math.round(value)}%`;
const percent1 = (value: number): string => `${value.toFixed(1)}%`;

export function formatBytes(bytes: number): string {
  const megabytes = bytes / 1_048_576;
  if (megabytes >= 1_024) return `${(megabytes / 1_024).toFixed(1)}GB`;
  return `${Math.round(megabytes)}MB`;
}

function orphanText(orphan: ProcessOrphan): string {
  return orphan.kind === "left" ? `${orphan.sessionLabel} 세션이 남김` : "고아 추정";
}

const sortValue = (item: { cpuPercent: number; memoryBytes: number; gpuPercent: number | null }, key: SortKey): number =>
  key === "cpu" ? item.cpuPercent : key === "memory" ? item.memoryBytes : (item.gpuPercent ?? 0);

function sorted<T extends { cpuPercent: number; memoryBytes: number; gpuPercent: number | null }>(items: readonly T[], key: SortKey): T[] {
  return [...items].sort((a, b) => sortValue(b, key) - sortValue(a, key) || b.cpuPercent - a.cpuPercent || b.memoryBytes - a.memoryBytes);
}

/**
 * CPU and memory in the title bar, drawn as the same meters as the usage gauge — but filled by what
 * is in use, not by what is left. Opening it lists what is using the machine, busiest first: one
 * line per app or MCW session, opening to its processes, each with a button that ends it on a
 * second press.
 */
export function SystemGauge({ state, api }: { state: SystemMonitorState; api: SystemMonitorApi }) {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<ProcessListSnapshot | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("cpu");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [armed, setArmed] = useState<string | null>(null);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const ask = () =>
      void api
        .openProcesses()
        .then((latest) => {
          if (!disposed && latest) setSnapshot((current) => current ?? latest);
        })
        .catch(() => undefined);
    ask();
    const keepOpen = window.setInterval(ask, KEEP_OPEN_MS);
    const unsubscribe = api.onProcesses((next) => {
      if (!disposed) setSnapshot(next);
    });
    const closeOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", closeOutside);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      disposed = true;
      window.clearInterval(keepOpen);
      unsubscribe();
      window.removeEventListener("mousedown", closeOutside);
      window.removeEventListener("keydown", closeOnEscape);
      void api.closeProcesses().catch(() => undefined);
      setSnapshot(null);
      setArmed(null);
      setFailures(new Map());
    };
  }, [open, api]);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(null), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [armed]);

  useEffect(() => {
    if (failures.size === 0) return;
    const timer = window.setTimeout(() => setFailures(new Map()), FAILURE_MS);
    return () => window.clearTimeout(timer);
  }, [failures]);

  const groups = useMemo(() => (snapshot ? sorted(snapshot.groups, sortKey) : []), [snapshot, sortKey]);

  if (!state.supported || !state.totals) return null;
  const { totals } = state;
  const label = `시스템 사용량: CPU ${percent(totals.cpuPercent)}, 메모리 ${percent(totals.memoryPercent)}`;
  const hasGpu = snapshot ? snapshot.gpuPercent !== null : false;

  const press = (key: string, request: ProcessKillRequest) => {
    if (armed !== key) {
      setArmed(key);
      return;
    }
    setArmed(null);
    void api
      .kill(request)
      .then((result) => {
        if (result.ok) return;
        const reason = result.failed[0]?.reason ?? "failed";
        const text = result.failed.length > 1 ? `${result.failed.length}개: ${FAILURE_TEXT[reason]}` : FAILURE_TEXT[reason];
        setFailures(new Map([[key, text]]));
      })
      .catch(() => setFailures(new Map([[key, FAILURE_TEXT.failed]])));
  };

  const figures = (item: { cpuPercent: number; memoryBytes: number; gpuPercent: number | null }) => (
    <>
      <span className="system-cell" data-level={gaugeLevel(item.cpuPercent)}>{percent1(item.cpuPercent)}</span>
      <span className="system-cell">{formatBytes(item.memoryBytes)}</span>
      {hasGpu ? <span className="system-cell">{item.gpuPercent === null ? "–" : percent1(item.gpuPercent)}</span> : null}
    </>
  );

  const killButton = (key: string, request: ProcessKillRequest, idle: string, confirm: string, name: string) => (
    <button
      type="button"
      className="system-kill"
      data-armed={armed === key || undefined}
      aria-label={armed === key ? `${name} ${confirm}` : `${name} ${idle}`}
      onClick={() => press(key, request)}
    >
      {armed === key ? confirm : idle}
    </button>
  );

  const groupRow = (group: ProcessGroup) => {
    const isOpen = expanded.has(group.id);
    const count = group.processes.length;
    const failure = failures.get(group.id);
    return (
      <li key={group.id} className="system-group" data-kind={group.kind} data-group={group.id}>
        <div className="system-row" data-columns={hasGpu ? 5 : 4}>
          <button
            type="button"
            className="system-name"
            aria-expanded={isOpen}
            onClick={() => {
              const next = new Set(expanded);
              if (isOpen) next.delete(group.id);
              else next.add(group.id);
              setExpanded(next);
            }}
          >
            {isOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            <span className="system-label">{group.label}</span>
            {group.detail ? <span className="system-detail">{group.detail}</span> : null}
            {count > 1 ? <span className="system-detail">{count}</span> : null}
            {group.orphanCount > 0 ? <span className="system-orphan">고아 {group.orphanCount}</span> : null}
          </button>
          {figures(group)}
          {group.killable
            ? group.kind === "session"
              ? killButton(group.id, { kind: "group", groupId: group.id }, "세션 종료", "정말 종료?", group.label)
              : killButton(group.id, { kind: "group", groupId: group.id }, "종료", count > 1 ? `${count}개 모두 종료?` : "정말 종료?", group.label)
            : <span />}
        </div>
        {failure ? <p className="system-failure" role="status">{failure}</p> : null}
        {isOpen ? <ul className="system-processes">{sorted(group.processes, sortKey).map((row) => processRow(group, row))}</ul> : null}
      </li>
    );
  };

  const processRow = (group: ProcessGroup, row: ProcessRow) => {
    const key = `${row.pid}:${row.createdAt}`;
    const failure = failures.get(key);
    return (
      <li key={key}>
        <div className="system-row system-process" data-columns={hasGpu ? 5 : 4}>
          <span className="system-name">
            <span className="system-label">{row.role ?? row.name}</span>
            <span className="system-detail">{row.role ? `${row.name} · ${row.pid}` : `PID ${row.pid}`}</span>
            {row.orphan ? <span className="system-orphan">{orphanText(row.orphan)}</span> : null}
          </span>
          {figures(row)}
          {row.killable
            ? killButton(key, { kind: "process", pid: row.pid, createdAt: row.createdAt }, "종료", "정말 종료?", `${group.label} ${row.role ?? row.name} ${row.pid}`)
            : <span />}
        </div>
        {failure ? <p className="system-failure" role="status">{failure}</p> : null}
      </li>
    );
  };

  const sortButton = (key: SortKey, text: string) => (
    <button type="button" className="system-sort" aria-pressed={sortKey === key} onClick={() => setSortKey(key)}>
      {text}
    </button>
  );

  return (
    <div className="system-gauges" ref={rootRef}>
      <button
        type="button"
        className="usage-gauge-button system-gauge-button"
        aria-label={label}
        title={`${label} — 눌러서 프로세스 목록`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {([["CPU", totals.cpuPercent], ["RAM", totals.memoryPercent]] as const).map(([name, used]) => (
          <span key={name} className="usage-figure" data-level={gaugeLevel(used)}>
            <span className="system-figure-label">{name}</span>
            <span className="usage-meter">
              <span className="usage-meter-fill" style={{ width: `${Math.min(100, Math.max(0, used))}%` }} />
              <span className="usage-meter-value">{percent(used)}</span>
            </span>
          </span>
        ))}
      </button>
      {open ? (
        <div className="usage-popover system-popover" role="dialog" aria-label="시스템 상태">
          <p className="system-summary">
            <span>CPU <strong>{percent(totals.cpuPercent)}</strong></span>
            <span>
              메모리 <strong>{percent(totals.memoryPercent)}</strong> ({formatBytes(totals.memoryUsedBytes)} / {formatBytes(totals.memoryTotalBytes)})
            </span>
            {snapshot && snapshot.gpuPercent !== null ? <span>GPU <strong>{percent(snapshot.gpuPercent)}</strong></span> : null}
          </p>
          {snapshot ? (
            <>
              <div className="system-row system-head" data-columns={hasGpu ? 5 : 4}>
                <span>이름</span>
                {sortButton("cpu", "CPU")}
                {sortButton("memory", "메모리")}
                {hasGpu ? sortButton("gpu", "GPU") : null}
                <span />
              </div>
              <ul className="system-list">{groups.map(groupRow)}</ul>
            </>
          ) : (
            <p className="system-loading" role="status">프로세스를 읽는 중…</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
