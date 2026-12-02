import type { CrossPcReadResult, PcSessionSummary } from "@shared/cross-pc-types";
import { buildHandoffPrompt } from "@shared/handoff-prompt";
import { cutUtf16 } from "@shared/text-cut";
import { useEffect, useState } from "react";

interface Props {
  hostId: string;
  pcName: string;
  statusLabel: string;
  remoteRegistered: boolean;
  summary: PcSessionSummary;
  others: PcSessionSummary[];
  onClose(): void;
}

/** The read outcome of one session; `result` null means the file has not arrived or the read failed. */
interface Loaded {
  sessionId: string;
  result: CrossPcReadResult | null;
}

type CopyStatus = "copied" | "failed" | null;

function Section({ title, at, children }: { title: string; at?: string; children: React.ReactNode }) {
  return (
    <section className="cross-pc-panel-section">
      <h3>
        {title}
        {at ? <span className="cross-pc-panel-at"> {at}</span> : null}
      </h3>
      {children}
    </section>
  );
}

function GitSection({ git }: { git: NonNullable<CrossPcReadResult["file"]["git"]> }) {
  const sync =
    git.ahead === null || git.behind === null ? "upstream 없음" : `ahead ${git.ahead} / behind ${git.behind}`;
  return (
    <Section title="git">
      <p className="cross-pc-panel-meta">
        {git.branch} @ {git.head.slice(0, 7)} · {sync} · {git.remote ?? "원격 없음"}
      </p>
      {git.ahead !== null && git.ahead > 0 ? (
        <p className="cross-pc-panel-warn">원래 PC에 푸시하지 않은 커밋 {git.ahead}개</p>
      ) : null}
      {git.changedCount !== null && git.changedCount > 0 ? (
        <p className="cross-pc-panel-warn">원래 PC에 커밋하지 않은 변경 {git.changedCount}개</p>
      ) : null}
      {git.changedFiles === null ? (
        <p className="cross-pc-panel-note">변경 파일을 읽지 못했습니다</p>
      ) : git.changedFiles.length > 0 ? (
        <table className="cross-pc-panel-files">
          <tbody>
            {git.changedFiles.map((file) => (
              <tr key={`${file.status}:${file.path}`}>
                <td>{file.status}</td>
                <td>{file.path}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </Section>
  );
}

function Body({ file }: { file: CrossPcReadResult["file"] }) {
  const prompt = file.lastPrompt;
  const reply = file.lastReply;
  return (
    <>
      <Section title="마지막 요청" at={prompt?.at}>
        {prompt ? (
          <>
            <pre className="cross-pc-panel-text">{prompt.text}</pre>
            {prompt.truncated ? <p className="cross-pc-panel-note">(앞부분만 남음)</p> : null}
          </>
        ) : (
          <p className="cross-pc-panel-note">요청 기록 없음</p>
        )}
      </Section>
      <Section title="마지막 답변" at={reply?.at}>
        {reply && !file.replyMatchesPrompt ? (
          <p className="cross-pc-panel-warn">이 답변은 위 요청에 대한 것이 아닐 수 있습니다.</p>
        ) : null}
        {reply?.text != null ? (
          <>
            <pre className="cross-pc-panel-text">{reply.text}</pre>
            {reply.truncated ? <p className="cross-pc-panel-note">(앞부분만 남음)</p> : null}
          </>
        ) : (
          <p className="cross-pc-panel-note">(답변 없음)</p>
        )}
      </Section>
      {file.git ? (
        <GitSection git={file.git} />
      ) : (
        <Section title="git">
          <p className="cross-pc-panel-note">git 정보 없음</p>
        </Section>
      )}
    </>
  );
}

export function CrossPcHandoffPanel({
  hostId,
  pcName,
  statusLabel,
  remoteRegistered,
  summary,
  others,
  onClose,
}: Props) {
  // The group never changes while the panel is open; `currentId` picks which session is on screen.
  const group = [summary, ...others];
  const [currentId, setCurrentId] = useState(summary.sessionId);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>(null);
  const current = group.find((item) => item.sessionId === currentId) ?? summary;
  const pending = loaded?.sessionId !== currentId;
  const result = pending ? null : loaded.result;
  const switchable = group.filter((item) => item.sessionId !== currentId);

  useEffect(() => {
    let active = true;
    // A rejected read is the same as a handoff that has not arrived (R29).
    const read = new Promise<CrossPcReadResult | null>((resolve) =>
      resolve(window.multiCliWork.handoff.read(hostId, currentId)),
    ).catch(() => null);
    void read.then((value) => {
      if (active) setLoaded({ sessionId: currentId, result: value });
    });
    return () => {
      active = false;
    };
  }, [hostId, currentId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const switchTo = (sessionId: string) => {
    setCurrentId(sessionId);
    setCopyStatus(null);
  };

  const copy = () => {
    if (!result) return;
    const text = buildHandoffPrompt(result.file, { localPath: result.localPath });
    void Promise.resolve()
      .then(() => window.multiCliWork.clipboard.writeText(text))
      .then(
        () => setCopyStatus("copied"),
        () => setCopyStatus("failed"),
      );
  };

  return (
    <div className="modal-backdrop">
      <section className="confirm-dialog cross-pc-panel" role="dialog" aria-modal="true" aria-label="다른 PC에서 하던 일">
        <header className="cross-pc-panel-head">
          <h2>
            {pcName} · {statusLabel}
          </h2>
          <p className="cross-pc-panel-project">{current.project.name}</p>
          {current.workProject ? <p>업무 프로젝트: {current.workProject}</p> : null}
          <p>원래 경로: {current.project.path}</p>
          {result ? <p>이 PC 경로: {result.localPath ?? "이 PC에 없음"}</p> : null}
        </header>
        <div className="cross-pc-panel-body">
          {result ? (
            <Body file={result.file} />
          ) : pending ? null : (
            <>
              <p className="cross-pc-panel-note">아직 Drive에서 받지 못했습니다. 잠시 뒤 다시 여세요.</p>
              {current.lastPrompt ? <pre className="cross-pc-panel-text">{current.lastPrompt.text}</pre> : null}
            </>
          )}
          {switchable.length > 0 ? (
            <Section title="같은 프로젝트의 다른 세션">
              <ul className="cross-pc-panel-others">
                {switchable.map((item) => (
                  <li key={item.sessionId}>
                    <button type="button" onClick={() => switchTo(item.sessionId)}>
                      <span>{item.label}</span>
                      <span className="cross-pc-panel-at">{item.lastPrompt ? cutUtf16(item.lastPrompt.text.replace(/\s+/g, " ").trim(), 60).text : "요청 기록 없음"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
        <footer className="confirm-dialog-actions">
          {copyStatus ? (
            <span className="cross-pc-panel-status" role="status">
              {copyStatus === "copied" ? "복사했습니다" : "복사하지 못했습니다"}
            </span>
          ) : null}
          <button type="button" disabled={!result} onClick={copy}>
            인계문 복사
          </button>
          {remoteRegistered ? (
            <button
              type="button"
              onClick={() => void Promise.resolve(window.multiCliWork.remoteHosts.open(hostId)).catch(() => undefined)}
            >
              원격으로 열기
            </button>
          ) : null}
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </footer>
      </section>
    </div>
  );
}
