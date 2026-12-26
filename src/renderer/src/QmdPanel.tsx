import { useCallback, useEffect, useState } from "react";
import type { QmdConfirmable, QmdControl, QmdPreview, QmdState } from "@shared/harness/qmd-types";
import { errorMessage } from "./ipc-error";

function summary(state: QmdState): string {
  if (!state.supported) return "Windows에서만 쓸 수 있습니다";
  if (state.installed === "none") return "설치 안 됨";
  if (state.review) return "확인 필요";
  if (state.installed === "partial") return state.outdated ? "업데이트 필요" : "설치가 덜 끝남";
  return state.running ? "실행 중" : "멈춤";
}

/** 내 문서 검색(qmd)의 설치·상태·제거. 실행 기록과 진행 상황은 하네스 창이 함께 보여 준다. */
export function QmdPanel({ locked, running }: { locked: boolean; running: boolean }) {
  const [state, setState] = useState<QmdState | null>(null);
  const [preview, setPreview] = useState<{ action: QmdConfirmable; content: QmdPreview } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const api = window.multiCliWork.harness.qmd;

  const refresh = useCallback(async () => {
    try {
      setState(await window.multiCliWork.harness.qmd.state());
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, running]);

  const run = async (action: () => Promise<QmdState | void>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      if (next) setState(next);
    } catch (cause) {
      setError(errorMessage(cause));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  if (!state) return error ? <p role="alert" className="harness-error">{error}</p> : null;

  const off = locked || busy || running;
  const allowed = state.supported && state.blocked === null;
  const control = (action: QmdControl) => run(() => api.control(action));
  const open = (action: QmdConfirmable) => run(async () => setPreview({ action, content: await api.preview(action) }));
  const left = state.steps.filter((step) => !step.done);
  const { review } = state;

  return (
    <details className="harness-panel harness-service" open={review !== null || preview !== null || undefined}>
      <summary>
        내 문서 검색 (qmd) <span className="harness-muted">{summary(state)}</span>
      </summary>
      <p>Drive의 메모와 문서를 이 PC에서 색인해 Claude와 Codex가 찾아 쓰게 합니다. 원본은 읽기만 하고, 사본과 모델(약 3GB)은 이 PC에만 둡니다.</p>
      {state.supported && state.blocked ? <p role="note">{state.blocked}</p> : null}
      {allowed && state.settings === "missing" && state.installed === "none" ? (
        <p role="note">Drive에 저장된 설정이 없습니다. qmd를 쓰고 있는 PC의 이 화면에서 “설정을 Drive에 저장”을 먼저 누르세요.</p>
      ) : null}
      {allowed && state.settings === "invalid" ? <p role="alert" className="harness-error">Drive의 설정을 쓸 수 없습니다: {state.settingsProblem}</p> : null}
      {state.installed !== "none" ? (
        <p className="harness-muted">
          문서 {state.documents ?? 0}개 · 마지막 갱신 {state.syncedAt ? new Date(state.syncedAt).toLocaleString("ko-KR") : "없음"} · {state.dir}
        </p>
      ) : null}
      {left.length > 0 ? <p>남은 단계: {left.map((step) => step.title).join(", ")}</p> : null}

      {review ? (
        <section aria-label="제외된 문서 확인">
          <p>
            문서 {review.kept + review.excluded}개 중 {review.excluded}개({Math.round((review.excluded / (review.kept + review.excluded)) * 100)}%)가 제외됐습니다. 맞으면 이어서 설치하세요.
          </p>
          <ul>
            {review.reasons.map(({ why, count }) => (
              <li key={why}>{why}: {count}개</li>
            ))}
          </ul>
        </section>
      ) : null}
      {error ? <p role="alert" className="harness-error">{error}</p> : null}

      {preview ? (
        <section aria-label={preview.action === "save" ? "저장할 설정" : "지울 항목"}>
          <p>{preview.action === "save" ? "아래 내용을 내 Google Drive에 저장합니다. 이 폴더를 함께 쓰는 사람에게도 보입니다." : "아래 항목을 지웁니다. Drive의 원본 문서와 저장된 설정은 그대로 남습니다."}</p>
          <ul>
            {preview.content.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          {preview.content.text ? <pre>{preview.content.text}</pre> : null}
          <div className="confirm-dialog-actions">
            <button type="button" className="text-button" disabled={busy} onClick={() => setPreview(null)}>취소</button>
            <button
              type="button"
              className={`text-button ${preview.action === "save" ? "primary" : "danger"}`}
              disabled={off}
              onClick={() => {
                const { action, content } = preview;
                setPreview(null);
                void run(() => api.confirm(action, content.token));
              }}
            >
              {preview.action === "save" ? "Drive에 저장" : "지우기"}
            </button>
          </div>
        </section>
      ) : state.supported ? (
        <div className="confirm-dialog-actions">
          {state.installed !== "none" ? <button type="button" className="text-button danger" disabled={off} onClick={() => void open("uninstall")}>제거</button> : null}
          {state.canSave ? <button type="button" className="text-button" disabled={off || !allowed} onClick={() => void open("save")}>설정을 Drive에 저장</button> : null}
          {state.running ? <button type="button" className="text-button" disabled={off} onClick={() => void control("stop")}>멈춤</button> : null}
          {state.installed === "full" && !state.running ? <button type="button" className="text-button" disabled={off || !allowed} onClick={() => void control("start")}>시작</button> : null}
          {state.installed === "full" ? <button type="button" className="text-button" disabled={off || !allowed} onClick={() => void control("refresh")}>지금 갱신</button> : null}
          {state.installed !== "full" ? (
            <button
              type="button"
              className="text-button primary"
              disabled={off || !allowed || state.settings === "invalid" || (state.settings === "missing" && !state.canSave)}
              onClick={() => void run(() => api.install(review?.token ?? null))}
            >
              {review ? "확인했고 이어서 설치" : state.installed === "none" ? "설치" : "이어서 설치"}
            </button>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}
