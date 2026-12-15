import type { GitGraphLayout } from "@shared/git-graph-layout";
import type { GitGraphCommit, GitGraphHead, GitGraphRef } from "@shared/git-graph-types";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useClampedMenuPosition } from "../context-menu-position";
import { relativeTime } from "../session-labels";
import { useResolvedTheme } from "../theme";
import { useDismissable } from "../use-dismissable";
import { Avatar } from "./CommitDetails";
import { laneColor } from "./graph-colors";
import {
  clampColumnWidth,
  DEFAULT_COLUMNS,
  loadColumns,
  loadGraphWidth,
  readStored,
  saveColumns,
  saveGraphWidth,
  SIDE_COLUMNS,
  visibleColumns,
  writeStored,
  type ColumnSettings,
  type SideColumn,
} from "./graph-columns";
import { splitMatches } from "./graph-find";
import { fullGraphWidth, graphWidthFor, ROW_HEIGHT, rowMetrics } from "./graph-geometry";
import { shortHash } from "./graph-requests";
import { commitDate, isWorkingTree, lineageOf } from "./graph-rows";
import { GraphMenu } from "./GraphMenu";
import { GraphSvg } from "./GraphSvg";
import { refLabels, type RefLabel } from "./ref-labels";
import { RefLabelChip, RefLabels } from "./RefLabels";

/** 화면 위아래로 미리 그려 두는 행. 빨리 굴려도 빈 자리가 보이지 않는다. */
const OVERSCAN = 10;
/** 끝에서 이만큼 남으면 다음 커밋을 부른다. */
const LOAD_MORE_ROWS = 30;
const HEADER_HEIGHT = 28;
/** 크기를 재기 전에 쓰는 화면 높이. 첫 그림이 비지 않게 한다. */
const ASSUMED_HEIGHT = 800;
const DETAILS_KEY = "multi-cli-work.git-graph.details-height.v1";
const DEFAULT_DETAILS_HEIGHT = 250;
const HOVER_DELAY_MS = 160;
const FLASH_MS = 900;

const clampDetailsHeight = (height: number): number => Math.round(Math.max(140, Math.min(720, height)));

/** 펼친 커밋과, Ctrl+클릭으로 함께 고른 커밋. */
export interface Selection {
  hash: string;
  compared: string | null;
}

export interface CommitTableHandle {
  /** 그 커밋이 보이게 굴리고 한 번 반짝인다. 불러온 목록에 없으면 false. */
  reveal(hash: string): boolean;
  focus(): void;
}

interface CommitTableProps {
  rows: readonly GitGraphCommit[];
  layout: GitGraphLayout;
  head: GitGraphHead | null;
  repository: string;
  fresh: ReadonlySet<string>;
  selection: Selection | null;
  /** 펼친 커밋의 상세. `selection`이 목록에 있을 때만 그린다. */
  details: ReactNode;
  pattern: RegExp | null;
  matches: ReadonlySet<string>;
  currentMatch: string | null;
  hasMore: boolean;
  onLoadMore(): void;
  onRowClick(commit: GitGraphCommit, event: MouseEvent): void;
  onRowMenu(commit: GitGraphCommit, event: MouseEvent): void;
  onLabelMenu(label: RefLabel, commit: GitGraphCommit, event: MouseEvent): void;
  onLabelDoubleClick(label: RefLabel): void;
}

type Handlers = Pick<CommitTableProps, "onRowClick" | "onRowMenu" | "onLabelMenu" | "onLabelDoubleClick">;

function ResizeHandle({ label, axis, size, direction, onResize, onReset }: {
  label: string;
  axis: "x" | "y";
  size: number;
  /** 오른쪽·아래로 끌 때 커지면 1, 작아지면 -1. */
  direction: 1 | -1;
  onResize(size: number): void;
  onReset(): void;
}) {
  const start = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const at = (moved: { clientX: number; clientY: number }) => (axis === "x" ? moved.clientX : moved.clientY);
    const from = at(event);
    const move = (moved: globalThis.PointerEvent) => onResize(size + direction * (at(moved) - from));
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };
  return (
    <span
      className={`gg-resize gg-resize-${axis}${direction === -1 ? " gg-resize-start" : ""}`}
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={label}
      title="끌어서 조절, 두 번 누르면 처음 크기로"
      onPointerDown={start}
      onDoubleClick={onReset}
    />
  );
}

function Marked({ text, pattern }: { text: string; pattern: RegExp | null }) {
  if (!pattern) return <>{text}</>;
  return <>{splitMatches(text, pattern).map((part, index) => (index % 2 === 1 ? <mark key={index}>{part}</mark> : part))}</>;
}

interface CommitRowProps extends Handlers {
  commit: GitGraphCommit;
  row: number;
  top: number;
  color: string;
  head: GitGraphHead | null;
  columns: readonly SideColumn[];
  descriptionWidth: number;
  state: "open" | "compared" | null;
  fresh: boolean;
  faded: boolean;
  flashing: boolean;
  pattern: RegExp | null;
  currentMatch: boolean;
  onMoreLabels(labels: RefLabel[], commit: GitGraphCommit, event: MouseEvent): void;
}

const CommitRow = memo(function CommitRow({
  commit,
  row,
  top,
  color,
  head,
  columns,
  descriptionWidth,
  state,
  fresh,
  faded,
  flashing,
  pattern,
  currentMatch,
  onRowClick,
  onRowMenu,
  onLabelMenu,
  onLabelDoubleClick,
  onMoreLabels,
}: CommitRowProps) {
  const labels = useMemo(() => refLabels(commit.refs, head), [commit.refs, head]);
  const changes = isWorkingTree(commit);
  const cell = (column: SideColumn): ReactNode => {
    if (changes) return column === "date" ? "지금" : "";
    switch (column) {
      case "date":
        return commitDate(commit.authoredAt);
      case "author":
        return (
          <>
            <Avatar name={commit.authorName} email={commit.authorEmail} />
            <span className="gg-author-name">
              <Marked text={commit.authorName} pattern={pattern} />
            </span>
          </>
        );
      case "commit":
        return <Marked text={shortHash(commit.hash)} pattern={pattern} />;
    }
  };
  const cellTitle = (column: SideColumn): string | undefined => {
    if (changes) return undefined;
    if (column === "date") return `${commitDate(commit.authoredAt)} (${relativeTime(commit.authoredAt)})`;
    return column === "author" ? `${commit.authorName} <${commit.authorEmail}>` : commit.hash;
  };
  const className = [
    "gg-row",
    head?.hash === commit.hash ? "gg-row-head" : "",
    changes ? "gg-row-changes" : "",
    commit.parents.length > 1 && !commit.refs.some((ref) => ref.kind === "stash") ? "gg-row-merge" : "",
    state === "open" ? "gg-row-open" : state === "compared" ? "gg-row-compared" : "",
    fresh ? "gg-row-fresh" : "",
    faded ? "gg-faded" : "",
    flashing ? "gg-row-flash" : "",
    currentMatch ? "gg-row-match" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={className}
      role="row"
      aria-rowindex={row + 2}
      aria-selected={state !== null}
      data-hash={commit.hash}
      style={{ top, "--gg-lane": color } as CSSProperties}
      onClick={(event) => onRowClick(commit, event)}
      onContextMenu={(event) => {
        event.preventDefault();
        onRowMenu(commit, event);
      }}
    >
      <div className="gg-cell" role="gridcell" aria-label="그래프" />
      <div className="gg-cell gg-description" role="gridcell">
        <RefLabels
          labels={labels}
          descriptionWidth={descriptionWidth}
          onMenu={(label, event) => onLabelMenu(label, commit, event)}
          onDoubleClick={onLabelDoubleClick}
          onMore={(event) => onMoreLabels(labels, commit, event)}
        />
        <span className="gg-subject" title={commit.subject}>
          {commit.subject ? <Marked text={commit.subject} pattern={pattern} /> : <em>제목 없음</em>}
        </span>
      </div>
      {columns.map((column) => (
        <div key={column} className={`gg-cell gg-${column}`} role="gridcell" title={cellTitle(column)}>
          {cell(column)}
        </div>
      ))}
    </div>
  );
});

/** 점 위에 올렸을 때: 이 커밋이 어느 브랜치와 태그에 들어 있는지. */
function LineageTip({ hash, at, includedIn, head }: { hash: string; at: DOMRect; includedIn: readonly GitGraphRef[]; head: GitGraphHead | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const position = useClampedMenuPosition(at.right + 8, at.bottom + 4, ref);
  const labels = refLabels(includedIn, head);
  const inHead = includedIn.some((candidate) => candidate.kind === "head" || (candidate.kind === "local" && candidate.name === head?.branch));
  const shown = labels.slice(0, 14);
  return (
    <div ref={ref} className="gg-tip" role="tooltip" style={{ left: position.x, top: position.y }}>
      <p>
        <code>{shortHash(hash)}</code> {inHead ? "현재 브랜치에 들어 있습니다" : "현재 브랜치에 없습니다"}
      </p>
      {labels.length > 0 ? (
        <div className="gg-tip-refs">
          {shown.map((label) => (
            <span key={label.key} className={`gg-ref gg-ref-${label.kind}${label.kind === "branch" && label.current ? " gg-ref-current" : ""}`}>
              <span className="gg-ref-name">{label.text}</span>
            </span>
          ))}
          {labels.length > shown.length ? <span>외 {labels.length - shown.length}개</span> : null}
        </div>
      ) : (
        <p>이 커밋이 든 브랜치나 태그가 불러온 목록에 없습니다</p>
      )}
    </div>
  );
}

interface MoreLabels {
  x: number;
  y: number;
  labels: RefLabel[];
  commit: GitGraphCommit;
}

/** `+N`을 눌렀을 때 그 커밋의 이름표를 모두. 줄 안의 것과 똑같이 우클릭하고 두 번 누를 수 있다. */
function MoreLabelsPopover({ more, onClose, onLabelMenu, onLabelDoubleClick }: { more: MoreLabels; onClose(): void } & Pick<Handlers, "onLabelMenu" | "onLabelDoubleClick">) {
  const ref = useDismissable(onClose);
  const position = useClampedMenuPosition(more.x, more.y, ref);
  useEffect(() => {
    ref.current?.focus();
  }, [ref]);
  return (
    <div
      ref={ref}
      className="gg-more-refs"
      role="dialog"
      aria-label="이 커밋의 이름표"
      tabIndex={-1}
      style={{ left: position.x, top: position.y }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      {more.labels.map((label) => (
        <RefLabelChip
          key={label.key}
          label={label}
          onMenu={(target, event) => onLabelMenu(target, more.commit, event)}
          onDoubleClick={(target) => {
            onClose();
            onLabelDoubleClick(target);
          }}
        />
      ))}
    </div>
  );
}

export const CommitTable = forwardRef<CommitTableHandle, CommitTableProps>(function CommitTable(props, ref) {
  const { rows, layout, head, repository, fresh, selection, details, pattern, matches, currentMatch, hasMore, onLoadMore } = props;
  const theme = useResolvedTheme();
  const scroller = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: ASSUMED_HEIGHT });
  /** 행 높이로 끊은 값. 한 행 안에서 굴리는 동안에는 다시 그리지 않는다. */
  const [scrollTop, setScrollTop] = useState(0);
  const [columns, setColumns] = useState<ColumnSettings>(loadColumns);
  const [storedGraphWidth, setStoredGraphWidth] = useState<number | null>(() => loadGraphWidth(repository));
  const [detailsHeight, setDetailsHeight] = useState(() => clampDetailsHeight(Number(readStored(DETAILS_KEY)) || DEFAULT_DETAILS_HEIGHT));
  const [columnMenu, setColumnMenu] = useState<{ x: number; y: number } | null>(null);
  const [more, setMore] = useState<MoreLabels | null>(null);
  const [hovered, setHovered] = useState<{ hash: string; at: DOMRect } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight || ASSUMED_HEIGHT });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const graphWidth = storedGraphWidth ?? graphWidthFor(layout.laneCount, size.width);
  const shownColumns = visibleColumns(columns, size.width, graphWidth);
  const sideWidth = shownColumns.reduce((sum, column) => sum + columns.widths[column], 0);
  const descriptionWidth = size.width > 0 ? size.width - graphWidth - sideWidth : 600;

  const openRow = useMemo(() => {
    const row = selection ? rows.findIndex((commit) => commit.hash === selection.hash) : -1;
    return row === -1 ? null : row;
  }, [rows, selection?.hash]);
  const metrics = useMemo(() => rowMetrics(rows.length, openRow, detailsHeight), [rows.length, openRow, detailsHeight]);
  const viewport = size.height - HEADER_HEIGHT;
  const first = Math.max(0, metrics.rowAt(scrollTop) - OVERSCAN);
  const last = Math.max(0, Math.min(rows.length - 1, metrics.rowAt(scrollTop + viewport) + OVERSCAN));

  const readScroll = () => {
    const top = scroller.current?.scrollTop ?? 0;
    setScrollTop(top - (top % ROW_HEIGHT));
  };

  useEffect(() => {
    if (hasMore && last >= rows.length - LOAD_MORE_ROWS) onLoadMore();
  }, [hasMore, last, rows.length, onLoadMore]);

  /*
   * 목록이 바뀌어도 보던 커밋은 제자리에 있다. 위에 새 커밋이 생기거나, 위쪽에 펼쳐 둔 상세가 닫히면 그만큼
   * 같이 굴린다. 맨 위를 보고 있을 때는 새 커밋이 보이게 그대로 둔다.
   */
  const drawn = useRef({ rows, metrics, openHash: null as string | null });
  useLayoutEffect(() => {
    const before = drawn.current;
    const openHash = openRow === null ? null : rows[openRow]!.hash;
    drawn.current = { rows, metrics, openHash };
    const element = scroller.current;
    if (!element || (before.rows === rows && before.metrics === metrics)) return;
    const opened = openHash !== null && openHash !== before.openHash;
    const anchor = opened ? openHash : element.scrollTop < ROW_HEIGHT ? null : before.rows[before.metrics.rowAt(element.scrollTop)]?.hash;
    if (anchor) {
      const was = before.rows.findIndex((commit) => commit.hash === anchor);
      const is = rows.findIndex((commit) => commit.hash === anchor);
      const moved = was === -1 || is === -1 ? 0 : metrics.top(is) - before.metrics.top(was);
      if (moved !== 0) element.scrollTop += moved;
    }
    if (opened) {
      const top = metrics.top(openRow!);
      const bottom = top + ROW_HEIGHT + detailsHeight;
      if (bottom > element.scrollTop + viewport) element.scrollTop = bottom - viewport;
      if (top < element.scrollTop) element.scrollTop = top;
    }
    readScroll();
  }, [rows, metrics]);

  useImperativeHandle(
    ref,
    () => ({
      reveal(hash) {
        const row = rows.findIndex((commit) => commit.hash === hash);
        const element = scroller.current;
        if (row === -1 || !element) return false;
        const top = metrics.top(row);
        if (top < element.scrollTop || top + ROW_HEIGHT > element.scrollTop + viewport) {
          element.scrollTop = Math.max(0, top - viewport / 2);
          readScroll();
        }
        setFlash(hash);
        return true;
      },
      focus: () => scroller.current?.focus({ preventScroll: true }),
    }),
    [rows, metrics, viewport],
  );

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);

  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();
  const onHover = useCallback((hash: string | null, at?: DOMRect) => {
    clearTimeout(hoverTimer.current);
    if (!hash || !at) setHovered(null);
    // 지나가는 마우스마다 그래프 전체가 깜빡이지 않게 잠깐 머물러야 밝힌다.
    else hoverTimer.current = setTimeout(() => setHovered({ hash, at }), HOVER_DELAY_MS);
  }, []);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const lineage = useMemo(() => {
    const found = hovered ? lineageOf(rows, hovered.hash) : null;
    return found && found.hashes.size > 0 ? found : null;
  }, [rows, hovered]);

  /** 행마다 넘기는 손잡이는 늘 같은 함수다. 부르는 때에 가장 최근의 것을 쓴다. */
  const latest = useRef(props);
  latest.current = props;
  const handlers = useMemo<Handlers>(
    () => ({
      onRowClick: (commit, event) => latest.current.onRowClick(commit, event),
      onRowMenu: (commit, event) => latest.current.onRowMenu(commit, event),
      onLabelMenu: (label, commit, event) => latest.current.onLabelMenu(label, commit, event),
      onLabelDoubleClick: (label) => latest.current.onLabelDoubleClick(label),
    }),
    [],
  );
  const onMoreLabels = useCallback((labels: RefLabel[], commit: GitGraphCommit, event: MouseEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    setMore({ x: box.left, y: box.bottom + 4, labels, commit });
  }, []);
  const closeMore = useCallback(() => setMore(null), []);
  const closeColumnMenu = useCallback(() => setColumnMenu(null), []);

  const changeColumns = (next: ColumnSettings) => {
    setColumns(next);
    saveColumns(next);
  };
  const changeGraphWidth = (width: number | null) => {
    const next = width === null ? null : clampColumnWidth(width);
    setStoredGraphWidth(next);
    saveGraphWidth(repository, next);
  };
  const changeDetailsHeight = (height: number) => {
    const next = clampDetailsHeight(height);
    setDetailsHeight(next);
    writeStored(DETAILS_KEY, String(next));
  };

  const template = [`${graphWidth}px`, "minmax(0, 1fr)", ...shownColumns.map((column) => `${columns.widths[column]}px`)].join(" ");
  return (
    <>
      <div
        ref={scroller}
        className="gg-table"
        role="grid"
        aria-label="커밋 목록"
        aria-rowcount={hasMore ? -1 : rows.length + 1}
        tabIndex={0}
        style={{ "--gg-columns": template } as CSSProperties}
        onScroll={() => {
          readScroll();
          onHover(null);
        }}
      >
        <div
          className="gg-header"
          role="row"
          aria-rowindex={1}
          style={{ height: HEADER_HEIGHT }}
          onContextMenu={(event) => {
            event.preventDefault();
            setColumnMenu({ x: event.clientX, y: event.clientY });
          }}
        >
          <div role="columnheader">
            그래프
            <ResizeHandle label="그래프 열 폭" axis="x" size={graphWidth} direction={1} onResize={changeGraphWidth} onReset={() => changeGraphWidth(null)} />
          </div>
          <div role="columnheader">설명</div>
          {SIDE_COLUMNS.filter((column) => shownColumns.includes(column.id)).map(({ id, label }) => (
            <div key={id} role="columnheader">
              <ResizeHandle
                label={`${label} 열 폭`}
                axis="x"
                size={columns.widths[id]}
                direction={-1}
                onResize={(width) => changeColumns({ ...columns, widths: { ...columns.widths, [id]: clampColumnWidth(width) } })}
                onReset={() => changeColumns({ ...columns, widths: { ...columns.widths, [id]: DEFAULT_COLUMNS.widths[id] } })}
              />
              {label}
            </div>
          ))}
        </div>
        <div className="gg-body" role="rowgroup" style={{ height: metrics.height + (hasMore ? ROW_HEIGHT : 0) }}>
          {rows.slice(first, last + 1).map((commit, offset) => {
            const row = first + offset;
            return (
              <CommitRow
                key={commit.hash}
                commit={commit}
                row={row}
                top={metrics.top(row)}
                color={laneColor(layout.nodes[row]?.colorIndex ?? 0, theme)}
                head={head}
                columns={shownColumns}
                descriptionWidth={descriptionWidth}
                state={row === openRow ? "open" : openRow !== null && commit.hash === selection?.compared ? "compared" : null}
                fresh={fresh.has(commit.hash)}
                faded={lineage !== null && !lineage.hashes.has(commit.hash)}
                flashing={flash === commit.hash}
                pattern={matches.has(commit.hash) ? pattern : null}
                currentMatch={currentMatch === commit.hash}
                onMoreLabels={onMoreLabels}
                {...handlers}
              />
            );
          })}
          {rows.length > 0 ? (
            <GraphSvg
              rows={rows}
              layout={layout}
              first={first}
              last={last}
              width={graphWidth}
              overflowing={fullGraphWidth(layout.laneCount) > graphWidth}
              metrics={metrics}
              headHash={head?.hash ?? null}
              lineage={lineage?.hashes ?? null}
              onHover={onHover}
              onNodeClick={(row, event) => props.onRowClick(rows[row]!, event)}
              onNodeMenu={(row, event) => {
                event.preventDefault();
                props.onRowMenu(rows[row]!, event);
              }}
            />
          ) : null}
          {metrics.detailsTop !== null ? (
            <section className="gg-details" aria-label="커밋 상세" style={{ top: metrics.detailsTop, left: graphWidth, height: detailsHeight }}>
              {details}
              <ResizeHandle
                label="상세 높이"
                axis="y"
                size={detailsHeight}
                direction={1}
                onResize={changeDetailsHeight}
                onReset={() => changeDetailsHeight(DEFAULT_DETAILS_HEIGHT)}
              />
            </section>
          ) : null}
          {hasMore ? (
            <p className="gg-more" style={{ top: metrics.height, left: graphWidth, height: ROW_HEIGHT }}>
              커밋을 더 불러오는 중
            </p>
          ) : null}
        </div>
      </div>
      {hovered && lineage ? <LineageTip hash={hovered.hash} at={hovered.at} includedIn={lineage.includedIn} head={head} /> : null}
      {more ? (
        <MoreLabelsPopover more={more} onClose={closeMore} onLabelMenu={props.onLabelMenu} onLabelDoubleClick={props.onLabelDoubleClick} />
      ) : null}
      {columnMenu ? (
        <GraphMenu
          menu={{
            ...columnMenu,
            label: "보일 열",
            toggles: SIDE_COLUMNS.map(({ id, label }) => ({
              id,
              label,
              checked: !columns.hidden.includes(id),
              toggle: () =>
                changeColumns({
                  ...columns,
                  hidden: columns.hidden.includes(id) ? columns.hidden.filter((hidden) => hidden !== id) : [...columns.hidden, id],
                }),
            })),
          }}
          onChoose={() => undefined}
          onClose={closeColumnMenu}
        />
      ) : null}
    </>
  );
});
