import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DOCTOR_SECTIONS, DOCTOR_SECTION_LABELS, type DoctorSection } from "@shared/harness/doctor-types";
import {
  HARNESS_BUILTIN_SOURCE,
  type HarnessComparison,
  type HarnessEvent,
  type HarnessPc,
  type HarnessPublishPreview,
  type HarnessSkippedItem,
  type HarnessState,
  type InstallRunResult,
  type InstallStep,
} from "@shared/harness/harness-view-types";
import { INSTALL_OUTCOME_LABELS } from "@shared/harness/install-types";
import { useConfirmDialog } from "./confirm-dialog";
import { errorMessage } from "./ipc-error";
import { followUps } from "./harness-follow-up";
import { QmdPanel } from "./QmdPanel";

const MAX_LOG_LINES = 500;

interface Row {
  id: string;
  section: DoctorSection;
  title: string;
  detail: string;
  here: string;
  there: string;
  /** 없으면 같은 항목이다. */
  todo: string | null;
  step: InstallStep;
}

function stepRow(step: InstallStep): Row {
  const base = { id: step.id, section: step.section, title: step.title, detail: step.detail, there: "있음", step };
  if (step.state === "ok" || step.state === "info" || step.state === "skipped") return { ...base, here: "있음", todo: null };
  const here = step.state === "missing" ? "없음" : step.state === "drift" ? "다름" : "확인 못 함";
  return { ...base, here, todo: step.manual ? "직접 하기" : step.state === "missing" ? "설치" : "맞추기" };
}

function pcLabel(pc: HarnessPc): string {
  if (pc.error) return `${pc.pcName} (읽을 수 없음)`;
  return `${pc.pcName}${pc.self ? " (이 PC)" : ""}${pc.stale ? " (오래됨)" : ""}`;
}

function defaultSource(pcs: readonly HarnessPc[]): string {
  const usable = pcs.filter((pc) => !pc.self && !pc.error).sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return usable[0]?.hostId ?? HARNESS_BUILTIN_SOURCE;
}

function SkippedList({ items, title }: { items: readonly HarnessSkippedItem[]; title: string }) {
  if (items.length === 0) return null;
  return (
    <details className="harness-skipped">
      <summary>
        {title} {items.length}개
      </summary>
      <ul>
        {items.map((item) => (
          <li key={`${item.section}:${item.name}`}>
            <strong>{item.name}</strong> {item.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** 이 PC의 플러그인·MCP·스킬·도구·설정을 다른 PC와 비교하고, 고른 항목만 맞춘다. */
export function HarnessView({ onClose }: { onClose(): void }) {
  const [state, setState] = useState<HarnessState | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [comparison, setComparison] = useState<HarnessComparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [reload, setReload] = useState(0);
  const [diffOnly, setDiffOnly] = useState(true);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [publishPanel, setPublishPanel] = useState<HarnessPublishPreview | "off" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ total: number; index: number; title: string } | null>(null);
  const [result, setResult] = useState<{ run: InstallRunResult; next: string[] } | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const dialog = useRef<HTMLDivElement>(null);
  const stepsRef = useRef<readonly InstallStep[]>([]);
  /** 이번 실행에서 시작한 단계의 이름. 비교 표에 없는 문서 검색 단계도 이름으로 보여 준다. */
  const titlesRef = useRef(new Map<string, string>());
  const running = state?.running ?? false;

  const refreshState = useCallback(async () => {
    try {
      const next = await window.multiCliWork.harness.state();
      setState(next);
      setSource((current) => current ?? defaultSource(next.pcs));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);

  useEffect(() => {
    void refreshState();
    return window.multiCliWork.harness.onEvent((event: HarnessEvent) => {
      if (event.type === "state") void refreshState();
      else if (event.type === "run-start") {
        setProgress({ total: event.total, index: 0, title: "" });
        setLog([]);
        setResult(null);
      } else if (event.type === "step-start") {
        titlesRef.current.set(event.id, event.title);
        setProgress((current) => ({ total: current?.total ?? event.index + 1, index: event.index, title: event.title }));
        setLog((lines) => [...lines, `▶ ${event.title}`].slice(-MAX_LOG_LINES));
      } else if (event.type === "log") setLog((lines) => [...lines, event.line].slice(-MAX_LOG_LINES));
      else if (event.type === "run-done") {
        setProgress(null);
        setResult({ run: event.result, next: followUps(event.result, stepsRef.current) });
      }
    });
  }, [refreshState]);

  // 비교 대상이 바뀌거나 설치가 끝나면 다시 비교한다. 설치 중에는 main이 비교를 받지 않는다.
  useEffect(() => {
    if (source === null || running) return;
    let current = true;
    setComparing(true);
    setError(null);
    window.multiCliWork.harness
      .compare(source)
      .then((next) => {
        if (!current) return;
        stepsRef.current = next.steps;
        setComparison(next);
        setSelected(new Set());
      })
      .catch((cause: unknown) => {
        if (!current) return;
        setComparison(null);
        setError(errorMessage(cause));
      })
      .finally(() => {
        if (current) setComparing(false);
      });
    return () => {
      current = false;
    };
  }, [source, running, reload]);

  useEffect(() => {
    dialog.current?.focus();
  }, []);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !confirmDialog) onClose();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [confirmDialog, onClose]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const setPublish = (enabled: boolean, removeFile: boolean) =>
    run(async () => {
      setState(await window.multiCliWork.harness.setPublish(enabled, removeFile));
      setPublishPanel(null);
    });

  const rows = comparison ? comparison.steps.map(stepRow) : [];
  const differing = rows.filter((row) => row.todo !== null);
  const visible = diffOnly ? differing : rows;
  const actionable = rows.filter((row) => row.step.actionable);
  const chosen = actionable.filter((row) => selected.has(row.id));

  const toggle = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };

  const install = async () => {
    if (!comparison || chosen.length === 0) return;
    const confirmed = await confirm({
      title: `항목 ${chosen.length}개를 이 PC에 적용할까요?`,
      message: chosen.map((row) => `${row.todo}: ${row.title}`).join("\n"),
      confirmLabel: "적용",
    });
    if (!confirmed) return;
    setLog([]);
    setResult(null);
    await run(async () => {
      try {
        await window.multiCliWork.harness.apply(comparison.token, chosen.map((row) => row.id));
      } catch (cause) {
        // 거절되면 지금 상태로 다시 비교해 두고 이유를 남긴다.
        setProgress(null);
        setReload((value) => value + 1);
        throw cause;
      }
    });
  };

  const sourcePc = state?.pcs.find((pc) => pc.hostId === source);
  const locked = busy || running;
  const openPreview = () => run(async () => setPublishPanel(await window.multiCliWork.harness.preview()));

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={dialog} className="confirm-dialog harness-dialog" role="dialog" aria-modal="true" aria-label="하네스" tabIndex={-1}>
        <h2>하네스</h2>
        <p>플러그인·MCP·스킬·도구·설정을 다른 PC와 비교하고, 고른 항목만 이 PC에 맞춥니다. 로그인과 비밀값은 옮기지 않습니다.</p>

        <div className="harness-controls">
          <label>
            비교할 PC{" "}
            <select value={source ?? ""} disabled={locked || state === null} onChange={(event) => setSource(event.target.value)}>
              <option value={HARNESS_BUILTIN_SOURCE}>앱 기본 목록</option>
              {state?.pcs.map((pc) => (
                <option key={pc.hostId} value={pc.hostId} disabled={Boolean(pc.error)} title={pc.error}>
                  {pcLabel(pc)}
                </option>
              ))}
            </select>
          </label>
          {sourcePc?.updatedAt ? <span className="harness-muted">갱신 {new Date(sourcePc.updatedAt).toLocaleString("ko-KR")}</span> : null}
          <button type="button" className="text-button compact" disabled={locked || comparing} onClick={() => { void refreshState(); setReload((value) => value + 1); }}>
            다시 비교
          </button>
          <label className="harness-publish">
            <input
              type="checkbox"
              checked={state?.publish ?? false}
              disabled={locked || state === null || (!state.driveReady && !state.publish)}
              onChange={() => (state?.publish ? setPublishPanel("off") : void openPreview())}
            />{" "}
            이 PC 목록을 Drive에 올리기
          </label>
        </div>
        {state?.location ? <p className="harness-muted harness-location">Drive 위치: {state.location}</p> : null}
        {source === HARNESS_BUILTIN_SOURCE ? <p className="harness-muted">앱 기본 목록은 처음 쓰는 PC에 필요한 기본 도구입니다. 개인 설정은 들어 있지 않습니다.</p> : null}
        {state?.publishPaused ? (
          <div className="harness-panel" role="alert">
            <p>올리기를 켰을 때와 Drive가 달라 이 PC의 목록을 올리지 않고 있습니다. 이 Drive에도 올리려면 내용을 확인하고 다시 켜세요.</p>
            <button type="button" className="text-button compact" disabled={locked} onClick={() => void openPreview()}>
              내용 보고 다시 켜기
            </button>
          </div>
        ) : null}
        {state && !state.driveReady ? <p>Google Drive 폴더를 찾지 못해 다른 PC의 목록을 볼 수 없습니다. 설정 › PC · 프로필에서 위치를 지정하세요.</p> : null}
        {state?.publishError ? <p role="alert" className="harness-error">올리지 못했습니다: {state.publishError}</p> : null}

        {publishPanel === "off" ? (
          <section className="harness-panel" aria-label="올리기 끄기">
            <p>
              {state?.publishPaused
                ? "올리기를 끕니다. 전에 쓰던 Drive에 올린 목록은 그대로 남습니다."
                : "Drive에 올린 이 PC의 목록도 지울까요? 남겨 두면 다른 PC에서 마지막 목록을 계속 볼 수 있습니다."}
            </p>
            <div className="confirm-dialog-actions">
              <button type="button" className="text-button" onClick={() => setPublishPanel(null)}>취소</button>
              <button type="button" className="text-button" disabled={busy} onClick={() => void setPublish(false, false)}>끄고 남겨 두기</button>
              {state?.publishPaused ? null : (
                <button type="button" className="text-button danger" disabled={busy} onClick={() => void setPublish(false, true)}>끄고 지우기</button>
              )}
            </div>
          </section>
        ) : publishPanel ? (
          <section className="harness-panel" aria-label="올라갈 내용">
            <p>아래 내용이 Google Drive에 올라가고, 바뀔 때마다 갱신됩니다. 직접 확인한 뒤 켜세요.</p>
            {publishPanel.files.map((file) => (
              <details key={file.path}>
                <summary>{file.path}</summary>
                <pre>{file.text}</pre>
              </details>
            ))}
            <SkippedList items={publishPanel.skipped} title="올리지 않는 항목" />
            <div className="confirm-dialog-actions">
              <button type="button" className="text-button" onClick={() => setPublishPanel(null)}>취소</button>
              <button type="button" className="text-button primary" disabled={busy} onClick={() => void setPublish(true, false)}>올리기 켜기</button>
            </div>
          </section>
        ) : null}

        {error ? <p role="alert" className="harness-error">{error}</p> : null}

        <div className="harness-body">
          <QmdPanel locked={busy || comparing} running={running} />
          {comparison ? (
            <>
              <div className="harness-summary">
                <span role="status">{comparing ? "비교 중…" : differing.length === 0 ? "고른 PC의 항목이 모두 있습니다" : `차이 ${differing.length}개 · 전체 ${rows.length}개`}</span>
                <label>
                  <input type="checkbox" checked={diffOnly} onChange={() => setDiffOnly((value) => !value)} /> 차이만 보기
                </label>
              </div>
              {visible.length > 0 ? (
                <table className="harness-table">
                  <thead>
                    <tr>
                      <th aria-label="선택" />
                      <th>이름</th>
                      <th>이 PC</th>
                      <th>고른 PC</th>
                      <th>할 일</th>
                    </tr>
                  </thead>
                  {DOCTOR_SECTIONS.filter((section) => visible.some((row) => row.section === section)).map((section) => (
                    <tbody key={section}>
                      <tr className="harness-section">
                        <th colSpan={5} scope="rowgroup">{DOCTOR_SECTION_LABELS[section]}</th>
                      </tr>
                      {visible.filter((row) => row.section === section).map((row) => (
                        <Fragment key={row.id}>
                          <tr>
                            <td>
                              {row.step.actionable ? (
                                <input type="checkbox" aria-label={`${row.title} 선택`} checked={selected.has(row.id)} disabled={locked} onChange={() => setSelected((current) => toggle(current, row.id))} />
                              ) : null}
                            </td>
                            <td>
                              {row.step.actions.length > 0 ? (
                                <button type="button" className="text-button link" aria-expanded={expanded.has(row.id)} onClick={() => setExpanded((current) => toggle(current, row.id))}>
                                  {row.title}
                                </button>
                              ) : (
                                row.title
                              )}
                              {row.todo && row.detail ? <small>{row.detail}</small> : null}
                            </td>
                            <td>{row.here}</td>
                            <td>{row.there}</td>
                            <td>{row.todo ?? "같음"}</td>
                          </tr>
                          {expanded.has(row.id) ? (
                            <tr className="harness-actions">
                              <td />
                              <td colSpan={4}>
                                {row.step.actions.map((action, index) => (
                                  <div key={index}>
                                    <code>{action.summary}</code>
                                    {action.diff ? <pre>{action.diff}</pre> : null}
                                  </div>
                                ))}
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      ))}
                    </tbody>
                  ))}
                </table>
              ) : null}
              {comparison.onlyHere.length > 0 ? (
                <details className="harness-skipped">
                  <summary>이 PC에만 있는 항목 {comparison.onlyHere.length}개</summary>
                  <ul>
                    {comparison.onlyHere.map((item) => (
                      <li key={item.id}>
                        <strong>{item.title}</strong> {DOCTOR_SECTION_LABELS[item.section]}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              <SkippedList items={comparison.skipped} title="고른 PC에만 있고 옮길 수 없는 항목" />
            </>
          ) : comparing ? (
            <p role="status">비교 중…</p>
          ) : null}

          {result ? (
            <section className="harness-panel" aria-label="적용 결과">
              <strong>{result.run.cancelled ? "취소했습니다" : "끝났습니다"}</strong>
              <ul>
                {result.run.results.map((entry) => (
                  <li key={entry.id} className={entry.outcome === "failed" ? "harness-error" : undefined}>
                    {titlesRef.current.get(entry.id) ?? stepsRef.current.find((step) => step.id === entry.id)?.title ?? entry.id}: {INSTALL_OUTCOME_LABELS[entry.outcome]}
                    {entry.outcome === "failed" ? ` (${entry.detail})` : ""}
                  </li>
                ))}
              </ul>
              {result.next.length > 0 ? (
                <>
                  <strong>직접 할 일</strong>
                  <ul>{result.next.map((line) => <li key={line}>{line}</li>)}</ul>
                </>
              ) : null}
            </section>
          ) : null}
          {log.length > 0 ? (
            <details className="harness-log" open={running}>
              <summary>실행 기록</summary>
              <pre>{log.join("\n")}</pre>
            </details>
          ) : null}
        </div>

        <footer className="confirm-dialog-actions">
          {running ? (
            <>
              <span className="harness-progress" role="status">{progress ? `${progress.index + 1}/${progress.total} ${progress.title}` : "설치 중…"}</span>
              <button type="button" className="text-button danger" onClick={() => void window.multiCliWork.harness.cancel()}>설치 취소</button>
            </>
          ) : (
            <>
              <button type="button" className="text-button" disabled={locked || actionable.length === 0} onClick={() => setSelected(chosen.length === actionable.length ? new Set() : new Set(actionable.map((row) => row.id)))}>
                {actionable.length > 0 && chosen.length === actionable.length ? "선택 해제" : "모두 선택"}
              </button>
              <button type="button" className="text-button primary" disabled={locked || comparing || chosen.length === 0} onClick={() => void install()}>
                고른 {chosen.length}개 적용
              </button>
            </>
          )}
          <button type="button" className="text-button" onClick={onClose}>닫기</button>
        </footer>
      </div>
      {confirmDialog}
    </div>,
    document.body,
  );
}
