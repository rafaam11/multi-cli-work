import { WORKING_TREE, type GitGraphFile, type GitGraphFileDiff, type GitGraphRange } from "@shared/git-graph-types";
import { ArrowLeft, ChevronLeft, ChevronRight, Columns2, FileWarning, LoaderCircle, Rows2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../ipc-error";
import { monaco, monacoThemeName } from "../monaco-setup";
import { MONACO_DIFF_TYPOGRAPHY } from "../renderer-typography";
import { useResolvedTheme } from "../theme";
import { LineStat, STATUS_LABELS, statusClass } from "./FileTree";
import { graphApi } from "./graph-api";
import { readStored, writeStored } from "./graph-columns";
import { shortHash } from "./graph-requests";

const LAYOUT_KEY = "multi-cli-work.git-graph.diff-layout.v1";

const endName = (hash: string | null): string => (hash === null ? "없음" : hash === WORKING_TREE ? "작업 폴더" : shortHash(hash));

export interface OpenDiff {
  range: GitGraphRange;
  /** 이전·다음으로 넘길 순서대로. */
  files: GitGraphFile[];
  index: number;
}

interface DiffTabProps {
  diff: OpenDiff;
  /** 작업 폴더와 비교할 때만 뜻이 있다. 바뀌면 파일을 다시 읽는다. */
  version: unknown;
  onIndex(index: number): void;
  onClose(): void;
}

export function DiffTab({ diff, version, onIndex, onClose }: DiffTabProps) {
  const { range, files, index } = diff;
  const file = files[index]!;
  const [content, setContent] = useState<{ key: string; value: GitGraphFileDiff } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sideBySide, setSideBySide] = useState(() => readStored(LAYOUT_KEY) !== "inline");
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<ReturnType<typeof monaco.editor.createDiffEditor> | null>(null);
  const theme = useResolvedTheme();
  const key = `${range.from}..${range.to}:${file.path}`;
  const live = range.to === WORKING_TREE ? version : null;

  useEffect(() => {
    let stale = false;
    setError(null);
    graphApi()
      .fileDiff({ ...range, path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}) })
      .then(
        (value) => {
          if (stale) return;
          // 내용이 그대로면 편집기를 건드리지 않는다. 보던 자리가 움직인다.
          setContent((previous) =>
            previous?.key === key && previous.value.original === value.original && previous.value.modified === value.modified
              ? previous
              : { key, value },
          );
        },
        (cause: unknown) => {
          if (!stale) setError(errorMessage(cause));
        },
      );
    return () => {
      stale = true;
    };
  }, [key, live]);

  useEffect(() => {
    monaco.editor.setTheme?.(monacoThemeName(theme));
  }, [theme]);

  useEffect(() => {
    if (!container.current) return;
    const created = monaco.editor.createDiffEditor(container.current, {
      automaticLayout: true,
      readOnly: true,
      minimap: { enabled: false },
      renderSideBySide: sideBySide,
      useInlineViewWhenSpaceIsLimited: false,
      scrollBeyondLastLine: false,
      ...MONACO_DIFF_TYPOGRAPHY,
    });
    editor.current = created;
    return () => {
      editor.current = null;
      created.dispose();
    };
  }, []);

  useEffect(() => {
    editor.current?.updateOptions({ renderSideBySide: sideBySide });
  }, [sideBySide]);

  const shown = content?.key === key ? content.value : null;
  const shownKey = useRef<string | null>(null);
  useEffect(() => {
    const target = editor.current;
    if (!target || !shown || shown.binary) return;
    const original = monaco.editor.createModel(shown.original);
    const modified = monaco.editor.createModel(shown.modified);
    const view = shownKey.current === key ? target.saveViewState() : null;
    target.setModel({ original, modified });
    target.restoreViewState(view);
    shownKey.current = key;
    return () => {
      if (editor.current) editor.current.setModel(null);
      original.dispose();
      modified.dispose();
    };
  }, [shown, key]);

  return (
    <section className="gg-diff" aria-label={`${file.path} 변경 내용`}>
      <header className="gg-diff-header">
        <button type="button" className="text-button compact" onClick={onClose} title="그래프로 돌아가기 (Esc)">
          <ArrowLeft size={13} aria-hidden="true" />
          <span>그래프</span>
        </button>
        <span className={`gg-diff-path ${statusClass(file.status)}`} title={`${file.oldPath ? `${file.oldPath} → ` : ""}${file.path} — ${STATUS_LABELS[file.status]}`}>
          <bdi>{file.path}</bdi>
        </span>
        <LineStat additions={file.additions} deletions={file.deletions} />
        <span className="gg-diff-range">
          {endName(range.from)} → {endName(range.to)}
        </span>
        <span className="gg-controls-space" />
        <button
          type="button"
          className="icon-button"
          aria-label="이전 파일"
          title="이전 파일 (Alt+←)"
          disabled={index === 0}
          onClick={() => onIndex(index - 1)}
        >
          <ChevronLeft size={15} />
        </button>
        <span className="gg-diff-count">
          {index + 1} / {files.length}
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label="다음 파일"
          title="다음 파일 (Alt+→)"
          disabled={index === files.length - 1}
          onClick={() => onIndex(index + 1)}
        >
          <ChevronRight size={15} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={sideBySide ? "한 줄로 보기" : "나란히 보기"}
          title={sideBySide ? "한 줄로 보기" : "나란히 보기"}
          onClick={() => {
            writeStored(LAYOUT_KEY, sideBySide ? "inline" : null);
            setSideBySide(!sideBySide);
          }}
        >
          {sideBySide ? <Rows2 size={14} /> : <Columns2 size={14} />}
        </button>
      </header>
      {shown?.truncated ? <p className="gg-banner">파일이 커서 앞부분만 보입니다</p> : null}
      <div className="gg-diff-body">
        <div className="gg-diff-editor" ref={container} />
        {error ? (
          <p className="gg-state gg-state-cover" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            {error}
          </p>
        ) : !shown ? (
          <p className="gg-state gg-state-cover">
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
            불러오는 중
          </p>
        ) : shown.binary ? (
          <p className="gg-state gg-state-cover">
            <FileWarning size={14} aria-hidden="true" />
            글로 된 파일이 아니라 비교할 수 없습니다
          </p>
        ) : null}
      </div>
    </section>
  );
}
