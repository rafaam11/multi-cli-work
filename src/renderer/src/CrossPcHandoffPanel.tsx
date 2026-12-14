import type { CrossPcReadResult, PcSessionSummary, ResumeLocalState, ResumePlan } from "@shared/cross-pc-types";
import { buildHandoffPrompt } from "@shared/handoff-prompt";
import { cutUtf16 } from "@shared/text-cut";
import { useEffect, useRef, useState } from "react";
import { claimBadge, latestClaim } from "./cross-pc-model";
import { errorMessage } from "./ipc-error";

interface Props {
  hostId: string;
  pcName: string;
  statusLabel: string;
  remoteRegistered: boolean;
  summary: PcSessionSummary;
  others: PcSessionSummary[];
  onClose(): void;
  /** A session was opened on this PC from the shown one; the parent moves to it and closes the panel. */
  onResumed(sessionId: string): void;
}

/** The read outcome of one session; `result` null means the file has not arrived or the read failed. */
interface Loaded {
  sessionId: string;
  result: CrossPcReadResult | null;
}

/**
 * The resume plan of one session. `request` counts plans asked for, so a plan from before a failed
 * resume (its token already spent) is never shown as current. `plan` null means planning failed.
 */
interface Planned {
  sessionId: string;
  request: number;
  plan: ResumePlan | null;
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

function HereSection({ here, register }: { here: ResumeLocalState; register: boolean }) {
  const unknown = "알 수 없음";
  return (
    <Section title="이 PC 상태">
      <p className="cross-pc-panel-meta">
        열 위치: {here.openPath} ({here.openKind === "worktree" ? "worktree" : "프로젝트 루트"})
      </p>
      <p className="cross-pc-panel-meta">브랜치: {here.branch ?? unknown}</p>
      {here.branchMismatch ? (
        <p className="cross-pc-panel-warn">
          브랜치 다름: 원래 {here.branchMismatch.source}, 이 PC {here.branchMismatch.local ?? unknown}. 브랜치는 바꾸지
          않았다.
        </p>
      ) : null}
      <p className="cross-pc-panel-meta">
        이 PC의 커밋 안 한 변경: {here.changedCount === null ? "읽지 못함" : `${here.changedCount}개`}
      </p>
      {register ? <p className="cross-pc-panel-note">이어받으면 이 폴더를 프로젝트로 등록합니다</p> : null}
    </Section>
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
  onResumed,
}: Props) {
  // The group never changes while the panel is open; `currentId` picks which session is on screen.
  const group = [summary, ...others];
  const [currentId, setCurrentId] = useState(summary.sessionId);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>(null);
  const [planRequest, setPlanRequest] = useState(0);
  const [planned, setPlanned] = useState<Planned | null>(null);
  const [agent, setAgent] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const current = group.find((item) => item.sessionId === currentId) ?? summary;
  const pending = loaded?.sessionId !== currentId;
  const result = pending ? null : loaded.result;
  const switchable = group.filter((item) => item.sessionId !== currentId);
  const planPending = planned === null || planned.sessionId !== currentId || planned.request !== planRequest;
  const plan = planPending ? undefined : planned.plan;
  const ready = plan?.state === "ready" ? plan : null;
  const usable = (id: string | null) => (ready && id !== null && ready.agents.some((item) => item.id === id) ? id : null);
  const chosen = usable(agent) ?? usable(ready?.defaultAgent ?? null);
  const canResume = ready !== null && !running && ready.agents.some((item) => item.id === chosen && item.available);
  const claim = plan && plan.state !== "not-arrived" ? latestClaim(plan.claims, hostId, currentId) : null;

  // Callbacks finish after awaits; they act only if the panel still shows what they were started for.
  const mounted = useRef(true);
  const latest = useRef({ currentId, planRequest });
  latest.current = { currentId, planRequest };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const request = planRequest;
    const load = new Promise<ResumePlan>((resolve) => resolve(window.multiCliWork.handoff.resumePlan(hostId, currentId)));
    void load.then(
      (value) => {
        if (active) setPlanned({ sessionId: currentId, request, plan: value });
      },
      () => {
        if (active) setPlanned({ sessionId: currentId, request, plan: null });
      },
    );
    return () => {
      active = false;
    };
  }, [hostId, currentId, planRequest]);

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
    setResumeError(null);
  };

  const copyText = (text: string) => {
    void Promise.resolve()
      .then(() => window.multiCliWork.clipboard.writeText(text))
      .then(
        () => setCopyStatus("copied"),
        () => setCopyStatus("failed"),
      );
  };

  const copy = () => {
    if (!result) return;
    copyText(buildHandoffPrompt(result.file, { localPath: result.localPath }));
  };

  const chooseFolder = () => {
    const sessionId = currentId;
    const request = planRequest;
    setResumeError(null);
    const choice = new Promise<ResumePlan | null>((resolve) =>
      resolve(window.multiCliWork.handoff.chooseFolder(hostId, sessionId)),
    );
    void choice.then(
      (value) => {
        // Cancelling the dialog gives null and keeps the plan on screen.
        const still = latest.current.currentId === sessionId && latest.current.planRequest === request;
        if (value && mounted.current && still) setPlanned({ sessionId, request, plan: value });
      },
      (error: unknown) => {
        if (mounted.current) setResumeError(errorMessage(error));
      },
    );
  };

  const resume = () => {
    if (!ready || chosen === null || !canResume) return;
    setRunning(true);
    setResumeError(null);
    const started = new Promise<{ sessionId: string }>((resolve) =>
      resolve(window.multiCliWork.handoff.resume(ready.token, chosen)),
    );
    void started.then(
      (value) => onResumed(value.sessionId),
      (error: unknown) => {
        if (!mounted.current) return;
        setRunning(false);
        setResumeError(errorMessage(error));
        // The token is spent even on a failure; plan again for a fresh one.
        setPlanRequest((count) => count + 1);
      },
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
        {plan?.state === "not-arrived" && resumeError === null ? null : (
          <section className="cross-pc-resume" aria-label="이 PC에서 이어받기">
            {planPending ? (
              <p className="cross-pc-panel-note">이 PC 상태 확인 중…</p>
            ) : plan === null ? (
              <p className="cross-pc-panel-note">이 PC 상태를 확인하지 못했습니다</p>
            ) : null}
            {ready ? <HereSection here={ready.here} register={ready.register} /> : null}
            {plan?.state === "missing" && plan.cloneCommand ? (
              <div className="cross-pc-resume-clone">
                <code>{plan.cloneCommand}</code>
                <button type="button" className="text-button" onClick={() => copyText(plan.cloneCommand ?? "")}>
                  clone 명령 복사
                </button>
              </div>
            ) : null}
            {claim ? <p className="cross-pc-resume-claim">{claimBadge(claim, current.lastActivityAt)}</p> : null}
            {resumeError ? (
              <p className="cross-pc-panel-warn" role="alert">
                {resumeError}
              </p>
            ) : null}
            {plan?.state === "missing" || ready ? (
              <div className="cross-pc-resume-actions">
                {plan?.state === "missing" ? (
                  <button type="button" className="text-button" onClick={chooseFolder}>
                    폴더 직접 고르기
                  </button>
                ) : null}
                {ready ? (
                  <label className="cross-pc-resume-agent">
                    <span>에이전트</span>
                    <select
                      aria-label="에이전트"
                      value={chosen ?? ""}
                      disabled={running}
                      onChange={(event) => setAgent(event.target.value)}
                    >
                      {ready.agents.map((item) => (
                        <option key={item.id} value={item.id} disabled={!item.available}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <button type="button" className="text-button primary" disabled={!canResume} onClick={resume}>
                  {running ? "이어받는 중…" : "이 PC에서 이어받기"}
                </button>
              </div>
            ) : null}
          </section>
        )}
        <footer className="confirm-dialog-actions">
          {copyStatus ? (
            <span className="cross-pc-panel-status" role="status">
              {copyStatus === "copied" ? "복사했습니다" : "복사하지 못했습니다"}
            </span>
          ) : null}
          <button type="button" className="text-button" disabled={!result} onClick={copy}>
            인계문 복사
          </button>
          {remoteRegistered ? (
            <button
              type="button"
              className="text-button"
              onClick={() => void Promise.resolve(window.multiCliWork.remoteHosts.open(hostId)).catch(() => undefined)}
            >
              원격으로 열기
            </button>
          ) : null}
          <button type="button" className="text-button" onClick={onClose}>
            닫기
          </button>
        </footer>
      </section>
    </div>
  );
}
