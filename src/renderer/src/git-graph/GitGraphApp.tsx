import type { GitGraphAction, GitGraphActionType, GitGraphCommit, GitGraphFile, GitGraphHead, GitGraphRange } from "@shared/git-graph-types";
import { Copy, GitGraph, LoaderCircle, Minus, Square, TriangleAlert, X } from "lucide-react";
import { MotionConfig } from "motion/react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { errorMessage } from "../ipc-error";
import { showToast, Toaster } from "../toast";
import { ActionDialog } from "./ActionDialog";
import { CommitDetails } from "./CommitDetails";
import { CommitTable, type CommitTableHandle, type Selection } from "./CommitTable";
import { ControlBar } from "./ControlBar";
import type { OpenDiff } from "./DiffTab";
import { filesInTreeOrder } from "./file-tree";
import { FindWidget } from "./FindWidget";
import { graphApi } from "./graph-api";
import { findPattern, findRows, type FindOptions } from "./graph-find";
import { labelDoubleClick, labelMenu, rowMenu, trackedRemote, type MenuChoice } from "./graph-menus";
import { abortRequest, changesFiles, doneMessage, plainRequest, pushBranchRequest, type ActionRequest } from "./graph-requests";
import { relatedRow } from "./graph-rows";
import { GraphMenu, type OpenMenu } from "./GraphMenu";
import { TagDialog } from "./TagDialog";
import { useAppearance } from "./use-appearance";
import { useGraphData } from "./use-graph-data";

/** Monaco는 크다. 파일을 처음 열 때 불러온다. */
const DiffTab = lazy(() => import("./DiffTab").then((module) => ({ default: module.DiffTab })));

const NO_FIND: FindOptions = { text: "", matchCase: false, regex: false };
const NO_MATCHES: ReadonlySet<string> = new Set();

interface OpenDialog {
  request: ActionRequest;
  sessions: string[];
  /** 창을 열 때 화면이 보던 HEAD. 그사이 바뀌었으면 main이 거절한다. */
  head: GitGraphHead | null;
}

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let stale = false;
    const apply = (state: { maximized: boolean }) => {
      if (!stale) setMaximized(state.maximized);
    };
    void graphApi().windowState().then(apply, () => undefined);
    const stop = graphApi().onWindowState(apply);
    return () => {
      stale = true;
      stop();
    };
  }, []);
  return (
    <div className="window-controls">
      <button type="button" aria-label="최소화" onClick={() => void graphApi().minimize()}>
        <Minus size={15} />
      </button>
      <button type="button" aria-label={maximized ? "이전 크기로 복원" : "최대화"} onClick={() => void graphApi().toggleMaximize()}>
        {maximized ? <Copy size={13} /> : <Square size={13} />}
      </button>
      <button type="button" className="window-close" aria-label="닫기" onClick={() => void graphApi().close()}>
        <X size={16} />
      </button>
    </div>
  );
}

export function GitGraphApp() {
  const { reduceMotion } = useAppearance();
  const data = useGraphData();
  const { context, snapshot, rows, layout, refresh } = data;
  const table = useRef<CommitTableHandle>(null);

  const [selection, setSelection] = useState<Selection | null>(null);
  const [diff, setDiff] = useState<OpenDiff | null>(null);
  const [diffShown, setDiffShown] = useState(false);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [running, setRunning] = useState<GitGraphActionType | null>(null);
  const [find, setFind] = useState<FindOptions | null>(null);
  const [findRequest, setFindRequest] = useState(0);
  const [match, setMatch] = useState<string | null>(null);

  // 다른 워크트리로 바뀌었다. 앞의 폴더에서 연 것은 모두 닫는다.
  const root = context?.root;
  useEffect(() => {
    setSelection(null);
    setDiff(null);
    setMenu(null);
    setDialog(null);
    setTag(null);
  }, [root]);

  const showError = (title: string, cause: unknown) => showToast({ tone: "error", title, detail: errorMessage(cause) });

  /* ───── Git 작업 ───── */

  const runningRef = useRef(false);
  /** 실패하면 까닭을 돌려준다. 어느 쪽이든 그래프를 다시 읽는다. */
  const execute = async (action: GitGraphAction, head: GitGraphHead | null): Promise<string | null> => {
    if (runningRef.current) return "앞의 Git 작업이 아직 끝나지 않았습니다";
    runningRef.current = true;
    setRunning(action.type);
    let failure: string | null = null;
    try {
      await graphApi().run(action, head);
      const title = doneMessage(action);
      if (title) showToast({ tone: "success", title });
    } catch (cause) {
      failure = errorMessage(cause);
    }
    const after = await refresh();
    runningRef.current = false;
    setRunning(null);
    // 충돌로 멈춘 것은 다시 눌러 고칠 일이 아니다. 창을 닫고 위쪽 상태 줄에 맡긴다.
    if (failure && after?.operation) {
      setDialog(null);
      showToast({ tone: "warning", title: "충돌이 나서 멈췄습니다", detail: failure });
      return null;
    }
    return failure;
  };

  const runNow = async (action: GitGraphAction) => {
    const failure = await execute(action, snapshot?.head ?? null);
    if (failure) showError("Git 작업을 하지 못했습니다", failure);
  };

  const ask = (request: ActionRequest, sessions: string[]) => {
    setDialogError(null);
    setDialog({ request, sessions, head: snapshot?.head ?? null });
  };

  const choose = async (choice: MenuChoice) => {
    if (choice.type === "tag-details") return setTag(choice.tag);
    if (choice.type === "copy") {
      try {
        await graphApi().copyText(choice.text);
        showToast({ tone: "success", title: "복사했습니다", detail: choice.text.split("\n")[0] });
      } catch (cause) {
        showError("복사하지 못했습니다", cause);
      }
      return;
    }
    const sessions = await graphApi().workingSessions().catch(() => []);
    if (choice.type === "ask") ask(choice.request, sessions);
    else if (sessions.length > 0 && changesFiles(choice.action)) ask(plainRequest(choice.title, choice.confirmLabel, choice.action), sessions);
    else await runNow(choice.action);
  };

  /* ───── 보기 ───── */

  const goTo = (hash: string) => {
    if (table.current?.reveal(hash)) return;
    showToast({
      tone: "warning",
      title: "이 커밋은 지금 목록에 없습니다",
      detail: data.query.branches ? "브랜치를 걸러 보고 있습니다. 모든 브랜치로 바꿔 보세요" : "아래로 굴려 더 불러오면 나타납니다",
    });
  };
  const openCommit = (hash: string) => setSelection({ hash, compared: null });
  const goToAndOpen = (hash: string) => {
    if (rows.some((commit) => commit.hash === hash)) openCommit(hash);
    goTo(hash);
  };
  const goToHead = () => {
    if (snapshot?.head) goTo(snapshot.head.hash);
  };

  const onRowClick = (commit: GitGraphCommit, event: MouseEvent) => {
    if ((event.ctrlKey || event.metaKey) && selection && selection.hash !== commit.hash) {
      setSelection({ hash: selection.hash, compared: selection.compared === commit.hash ? null : commit.hash });
    } else if (selection?.hash === commit.hash && selection.compared === null) setSelection(null);
    else openCommit(commit.hash);
  };

  const closeMenu = useCallback(() => setMenu(null), []);
  const openRowMenu = (commit: GitGraphCommit, event: MouseEvent) => {
    if (snapshot) setMenu({ x: event.clientX, y: event.clientY, label: "커밋 메뉴", entries: rowMenu(commit, snapshot) });
  };

  const openFile = (range: GitGraphRange, files: GitGraphFile[], file: GitGraphFile) => {
    const ordered = filesInTreeOrder(files);
    setDiff({ range, files: ordered, index: Math.max(0, ordered.findIndex((candidate) => candidate.path === file.path)) });
    setDiffShown(true);
  };
  const closeDiff = () => {
    setDiff(null);
    setDiffShown(false);
    table.current?.focus();
  };
  const showingDiff = diff !== null && diffShown;

  /* ───── 찾기 ───── */

  const pattern = useMemo(() => (find ? findPattern(find) : null), [find]);
  const validPattern = pattern instanceof RegExp ? pattern : null;
  const found = useMemo(() => (validPattern ? findRows(rows, validPattern).map((row) => rows[row]!.hash) : []), [rows, validPattern]);
  const foundSet = useMemo(() => (found.length > 0 ? new Set(found) : NO_MATCHES), [found]);
  const matchIndex = Math.max(0, match ? found.indexOf(match) : 0);

  const showMatch = (index: number) => {
    const hash = found[index];
    if (!hash) return;
    setMatch(hash);
    table.current?.reveal(hash);
  };
  // 찾는 말이 바뀌면 첫 결과로. 목록만 새로 읽은 것은 보던 자리를 움직이지 않는다.
  useEffect(() => {
    setMatch(null);
    showMatch(0);
  }, [validPattern]);

  const openFind = () => {
    setDiffShown(false);
    setFind((previous) => previous ?? NO_FIND);
    setFindRequest((value) => value + 1);
  };
  const closeFind = () => {
    setFind(null);
    setMatch(null);
    table.current?.focus();
  };

  /* ───── 단축키 ───── */

  const onKey = (event: KeyboardEvent) => {
    const control = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (dialog || tag) return;
    if (key === "f5" || (control && key === "r")) {
      event.preventDefault();
      void refresh();
    } else if (control && key === "f") {
      event.preventDefault();
      openFind();
    } else if (control && key === "h") {
      event.preventDefault();
      setDiffShown(false);
      goToHead();
    } else if (key === "escape") {
      if (showingDiff) closeDiff();
      else if (find) closeFind();
      else setSelection(null);
    } else if (showingDiff) {
      const step = event.altKey && key === "arrowleft" ? -1 : event.altKey && key === "arrowright" ? 1 : 0;
      if (step === 0) return;
      event.preventDefault();
      const index = diff.index + step;
      if (index >= 0 && index < diff.files.length) setDiff({ ...diff, index });
    } else if ((key === "arrowup" || key === "arrowdown") && selection && !(event.target instanceof HTMLInputElement)) {
      const row = rows.findIndex((commit) => commit.hash === selection.hash);
      if (row === -1) return;
      event.preventDefault();
      const up = key === "arrowup";
      const next = control ? relatedRow(rows, row, up ? "child" : "parent") : row + (up ? -1 : 1);
      const commit = next === null ? undefined : rows[next];
      if (commit) openCommit(commit.hash);
    }
  };
  const latestKey = useRef(onKey);
  latestKey.current = onKey;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => latestKey.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  /* ───── 그리기 ───── */

  const selectedRow = selection ? rows.findIndex((commit) => commit.hash === selection.hash) : -1;
  const comparedRow = selection?.compared ? rows.findIndex((commit) => commit.hash === selection.compared) : -1;
  const branch = snapshot?.head?.branch ?? null;
  const openedFile = diff?.files[diff.index] ?? null;

  return (
    <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
      <div className="gg-window">
        <header className="title-bar gg-title-bar">
          <div className="gg-title" title={root}>
            <GitGraph size={15} aria-hidden="true" />
            <span>{context?.label ?? "Git Graph"}</span>
          </div>
          <div className="gg-tabs" role="tablist" aria-label="열린 화면">
            <button
              type="button"
              className="gg-tab"
              role="tab"
              aria-selected={!showingDiff}
              onClick={() => {
                setDiffShown(false);
                table.current?.focus();
              }}
            >
              Git Graph
            </button>
            {openedFile ? (
              <span className={`gg-tab-group${showingDiff ? " gg-tab-active" : ""}`}>
                <button type="button" className="gg-tab" role="tab" aria-selected={showingDiff} title={openedFile.path} onClick={() => setDiffShown(true)}>
                  {openedFile.path.split("/").at(-1)}
                </button>
                <button type="button" className="gg-tab-close" aria-label="파일 탭 닫기" title="닫기 (Esc)" onClick={closeDiff}>
                  <X size={12} />
                </button>
              </span>
            ) : null}
          </div>
          <WindowControls />
        </header>
        {running || (data.loading && !snapshot) ? <div className="gg-progress" role="progressbar" aria-label="Git 작업 중" /> : null}

        <main className="gg-main">
          {/* 파일을 보는 동안에도 표는 그대로 둔다. 돌아왔을 때 보던 자리와 펼친 커밋이 남아 있다. */}
          <div className={`gg-view${showingDiff ? " gg-view-hidden" : ""}`}>
            <ControlBar
              snapshot={snapshot}
              chosenBranches={data.query.branches}
              includeRemotes={data.query.includeRemotes}
              loading={data.loading}
              running={running}
              onChooseBranches={data.setBranches}
              onIncludeRemotes={data.setIncludeRemotes}
              onPull={() => void choose({ type: "run", action: { type: "pull" }, title: "원격의 새 커밋을 받을까요?", confirmLabel: "Pull" })}
              onPush={() => {
                if (snapshot && branch) void choose({ type: "ask", request: pushBranchRequest(branch, snapshot.remotes, trackedRemote(branch, snapshot)) });
              }}
              onFetch={() => void runNow({ type: "fetch" })}
              onFind={openFind}
              onRefresh={() => void refresh()}
              onGoToHead={goToHead}
            />
            {snapshot?.operation ? (
              <div className="gg-banner gg-banner-warning" role="status">
                <TriangleAlert size={14} aria-hidden="true" />
                <span>{snapshot.operation} 작업이 멈춰 있습니다. 터미널에서 충돌을 고치고 이어 가거나, 중단할 수 있습니다.</span>
                <button
                  type="button"
                  className="text-button compact danger"
                  onClick={() => void choose({ type: "ask", request: abortRequest(snapshot.operation!) })}
                >
                  중단…
                </button>
              </div>
            ) : null}
            {data.error ? (
              <div className="gg-banner gg-banner-error" role="alert">
                <TriangleAlert size={14} aria-hidden="true" />
                <span>{data.error}</span>
                <button type="button" className="text-button compact" onClick={() => void refresh()}>
                  다시 읽기
                </button>
              </div>
            ) : null}
            {find ? (
              <FindWidget
                options={find}
                onChange={setFind}
                invalid={pattern === "invalid"}
                count={found.length}
                current={matchIndex}
                partial={snapshot?.hasMore ?? false}
                focusRequest={findRequest}
                onStep={(delta) => showMatch((matchIndex + delta + found.length) % found.length)}
                onClose={closeFind}
              />
            ) : null}
            {snapshot && context && rows.length > 0 ? (
              <CommitTable
                key={context.repository}
                ref={table}
                rows={rows}
                layout={layout}
                head={snapshot.head}
                repository={context.repository}
                fresh={data.fresh}
                selection={selection}
                pattern={validPattern}
                matches={foundSet}
                currentMatch={find && found.length > 0 ? found[matchIndex]! : null}
                hasMore={snapshot.hasMore}
                onLoadMore={data.loadMore}
                onRowClick={onRowClick}
                onRowMenu={openRowMenu}
                onLabelMenu={(label, commit, event) =>
                  setMenu({ x: event.clientX, y: event.clientY, label: `${label.text} 메뉴`, entries: labelMenu(label, commit, snapshot) })
                }
                onLabelDoubleClick={(label) => {
                  const choice = labelDoubleClick(label, snapshot);
                  if (choice) void choose(choice);
                }}
                details={
                  selectedRow === -1 ? null : (
                    <CommitDetails
                      commit={rows[selectedRow]!}
                      compared={comparedRow === -1 ? null : rows[comparedRow]!}
                      comparedIsNewer={comparedRow !== -1 && comparedRow < selectedRow}
                      snapshot={snapshot}
                      openPath={openedFile?.path ?? null}
                      onOpenFile={openFile}
                      onFileMenu={(file, event) =>
                        setMenu({
                          x: event.clientX,
                          y: event.clientY,
                          label: "파일 메뉴",
                          entries: [
                            { id: "copy-path", label: "파일 경로 복사", icon: "copy", choice: { type: "copy", text: file.path } },
                            {
                              id: "copy-name",
                              label: "파일 이름 복사",
                              icon: "copy",
                              choice: { type: "copy", text: file.path.split("/").at(-1)! },
                            },
                          ],
                        })
                      }
                      onGoTo={goToAndOpen}
                      onCopy={(text) => void choose({ type: "copy", text })}
                      onClose={() => setSelection(null)}
                    />
                  )
                }
              />
            ) : data.error ? null : (
              <p className="gg-state gg-state-cover">
                {snapshot ? (
                  "아직 커밋이 없는 저장소입니다"
                ) : (
                  <>
                    <LoaderCircle size={15} className="spin" aria-hidden="true" />
                    커밋을 읽는 중
                  </>
                )}
              </p>
            )}
          </div>
          {showingDiff ? (
            <Suspense fallback={<p className="gg-state gg-state-cover">불러오는 중</p>}>
              <DiffTab diff={diff} version={snapshot} onIndex={(index) => setDiff({ ...diff, index })} onClose={closeDiff} />
            </Suspense>
          ) : null}
        </main>

        {menu ? <GraphMenu key={`${menu.x}:${menu.y}:${menu.label}`} menu={menu} onChoose={(choice) => void choose(choice)} onClose={closeMenu} /> : null}
        {dialog ? (
          <ActionDialog
            key={dialog.request.title}
            request={dialog.request}
            sessions={dialog.sessions}
            busy={running !== null}
            error={dialogError}
            onCancel={() => setDialog(null)}
            onSubmit={(action) => {
              setDialogError(null);
              void execute(action, dialog.head).then((failure) => {
                if (failure) setDialogError(failure);
                else setDialog(null);
              });
            }}
          />
        ) : null}
        {tag ? <TagDialog tag={tag} onClose={() => setTag(null)} /> : null}
        <Toaster />
      </div>
    </MotionConfig>
  );
}
