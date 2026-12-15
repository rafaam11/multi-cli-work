export type SideColumn = "date" | "author" | "commit";

export const SIDE_COLUMNS: readonly { id: SideColumn; label: string }[] = [
  { id: "date", label: "날짜" },
  { id: "author", label: "작성자" },
  { id: "commit", label: "커밋" },
];

export interface ColumnSettings {
  widths: Record<SideColumn, number>;
  hidden: SideColumn[];
}

export const DEFAULT_COLUMNS: ColumnSettings = { widths: { date: 128, author: 150, commit: 84 }, hidden: [] };
export const MIN_COLUMN_WIDTH = 56;
const MAX_COLUMN_WIDTH = 480;
/** 제목 열이 이보다 좁아지면 오른쪽 열부터 접는다. */
const MIN_DESCRIPTION_WIDTH = 360;
/** 폭이 모자랄 때 접는 순서. 날짜는 끝까지 남는다. */
const FOLD_ORDER: readonly SideColumn[] = ["commit", "author"];

export const clampColumnWidth = (width: number): number => Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width)));

/** 지금 폭에서 보일 열. 폭을 아직 모르면(0) 설정대로 모두 보인다. */
export function visibleColumns(settings: ColumnSettings, tableWidth: number, graphWidth: number): SideColumn[] {
  let shown = SIDE_COLUMNS.map((column) => column.id).filter((id) => !settings.hidden.includes(id));
  if (tableWidth <= 0) return shown;
  for (const id of FOLD_ORDER) {
    const description = tableWidth - graphWidth - shown.reduce((sum, column) => sum + settings.widths[column], 0);
    if (description >= MIN_DESCRIPTION_WIDTH) break;
    shown = shown.filter((column) => column !== id);
  }
  return shown;
}

const COLUMNS_KEY = "multi-cli-work.git-graph.columns.v1";
const graphWidthKey = (repository: string) => `multi-cli-work.git-graph.graph-width.v1:${repository}`;

export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* unavailable storage */
  }
}

export function loadColumns(): ColumnSettings {
  try {
    const stored = JSON.parse(readStored(COLUMNS_KEY) ?? "null") as Partial<ColumnSettings> | null;
    const width = (id: SideColumn) => {
      const value = stored?.widths?.[id];
      return typeof value === "number" && Number.isFinite(value) ? clampColumnWidth(value) : DEFAULT_COLUMNS.widths[id];
    };
    const hidden = Array.isArray(stored?.hidden) ? stored.hidden : [];
    return {
      widths: { date: width("date"), author: width("author"), commit: width("commit") },
      hidden: SIDE_COLUMNS.map((column) => column.id).filter((id) => hidden.includes(id)),
    };
  } catch {
    return DEFAULT_COLUMNS;
  }
}

export const saveColumns = (settings: ColumnSettings): void => writeStored(COLUMNS_KEY, JSON.stringify(settings));

/** 그래프 열의 폭은 저장소마다 다르다. 끌어 바꾼 적이 없으면 null이고, 그때는 레인 수에 맞춘다. */
export function loadGraphWidth(repository: string): number | null {
  const value = Number(readStored(graphWidthKey(repository)));
  return Number.isFinite(value) && value > 0 ? clampColumnWidth(value) : null;
}

export const saveGraphWidth = (repository: string, width: number | null): void =>
  writeStored(graphWidthKey(repository), width === null ? null : String(width));
