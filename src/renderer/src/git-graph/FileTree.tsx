import type { GitGraphFile, GitGraphFileStatus } from "@shared/git-graph-types";
import { ChevronDown, ChevronRight, FolderTree, List } from "lucide-react";
import { useMemo, useState, type CSSProperties, type MouseEvent } from "react";
import { FileIcon, FolderIcon } from "../file-icons";
import { fileTreeRows, totalStat, type FileTreeRow } from "./file-tree";
import { readStored, writeStored } from "./graph-columns";

const VIEW_KEY = "multi-cli-work.git-graph.file-view.v1";

export const STATUS_LABELS: Record<GitGraphFileStatus, string> = {
  M: "수정",
  A: "추가",
  D: "삭제",
  R: "이름 변경",
  U: "충돌",
  "?": "추적하지 않는 새 파일",
};

/** `?`는 클래스 이름에 못 쓴다. */
export const statusClass = (status: GitGraphFileStatus): string => `gg-status-${status === "?" ? "new" : status.toLowerCase()}`;

export function LineStat({ additions, deletions }: { additions: number | null; deletions: number | null }) {
  if (additions === null || deletions === null) return null;
  return (
    <span className="gg-stat">
      <span className="gg-stat-add">+{additions.toLocaleString("ko-KR")}</span>
      <span className="gg-stat-del">−{deletions.toLocaleString("ko-KR")}</span>
    </span>
  );
}

const extensionOf = (name: string): string | null => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? null;

interface FileTreeProps {
  files: readonly GitGraphFile[];
  /** diff 탭에 열려 있는 파일. */
  openPath: string | null;
  onOpen(file: GitGraphFile): void;
  onMenu(file: GitGraphFile, event: MouseEvent): void;
}

export function FileTree({ files, openPath, onOpen, onMenu }: FileTreeProps) {
  const [asList, setAsList] = useState(() => readStored(VIEW_KEY) === "list");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const total = useMemo(() => totalStat(files), [files]);
  const rows = useMemo<FileTreeRow[]>(
    () => (asList ? files.map((file) => ({ kind: "file", key: file.path, name: file.path, depth: 0, file })) : fileTreeRows(files, closed)),
    [files, closed, asList],
  );

  const toggleFolder = (key: string) =>
    setClosed((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <>
      <header className="gg-files-header">
        <span>파일 {files.length.toLocaleString("ko-KR")}개</span>
        <LineStat {...total} />
        <button
          type="button"
          className="icon-button gg-files-view"
          aria-label={asList ? "폴더로 묶어 보기" : "목록으로 보기"}
          title={asList ? "폴더로 묶어 보기" : "목록으로 보기"}
          onClick={() => {
            writeStored(VIEW_KEY, asList ? null : "list");
            setAsList(!asList);
          }}
        >
          {asList ? <FolderTree size={14} /> : <List size={14} />}
        </button>
      </header>
      {files.length === 0 ? <p className="gg-state">바뀐 파일이 없습니다</p> : null}
      <div className="gg-files">
        {rows.map((row) =>
          row.kind === "folder" ? (
            <button
              key={`folder:${row.key}`}
              type="button"
              className="gg-file gg-folder"
              aria-expanded={row.open}
              style={{ "--gg-depth": row.depth } as CSSProperties}
              onClick={() => toggleFolder(row.key)}
            >
              {row.open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              <FolderIcon name={row.name.split("/").at(-1)!} open={row.open} size={14} />
              <span className="gg-file-name">{row.name}</span>
            </button>
          ) : (
            <button
              key={row.key}
              type="button"
              className={`gg-file ${statusClass(row.file.status)}${row.file.path === openPath ? " gg-file-open" : ""}`}
              style={{ "--gg-depth": row.depth } as CSSProperties}
              title={`${row.file.oldPath ? `${row.file.oldPath} → ` : ""}${row.file.path} — ${STATUS_LABELS[row.file.status]}`}
              onClick={() => onOpen(row.file)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onMenu(row.file, event);
              }}
            >
              <span className="gg-file-twist" />
              <FileIcon name={row.file.path.split("/").at(-1)!} extension={extensionOf(row.file.path)} size={14} />
              <span className="gg-file-name">{row.name}</span>
              <LineStat additions={row.file.additions} deletions={row.file.deletions} />
              <span className="gg-file-status" aria-label={STATUS_LABELS[row.file.status]}>
                {row.file.status}
              </span>
            </button>
          ),
        )}
      </div>
    </>
  );
}
