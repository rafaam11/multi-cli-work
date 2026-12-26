import { mailStamp } from "@shared/assistant-attention";
import type { AssistantMail } from "@shared/assistant-types";
import { pcJobs, PROMPT_PROBLEM } from "@shared/pc-jobs";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "./ipc-error";
import { personLabel } from "./orchestra/orchestra-model";
import { useNow } from "./orchestra/use-assistants";
import { relativeTime } from "./session-labels";
import { markOf, markPcJob, usePcJobMarks } from "./use-pc-jobs";

const COPIED_MS = 3_000;

/**
 * 홈 맨 위의 "PC에서 할 일" 묶음(2026-12-27). 비서가 이 앱 앞으로 남긴 우편의 프롬프트를 복사한다. 붙여 넣고 실행하는
 * 것은 내가 한다. 프롬프트는 자료라 글자 그대로만 보인다. 끝냄은 이 PC의 목록에서만 내리고 우편은 그대로 둔다.
 */
export function HomePcJobs({ mails }: { mails: readonly AssistantMail[] }) {
  const marks = usePcJobMarks();
  const now = useNow();
  /** 홈을 연 뒤에 끝낸 것이 있다. 마지막 하나를 잘못 끝내도 되돌릴 수 있게 묶음을 남긴다. */
  const [finishedHere, setFinishedHere] = useState(false);
  const [showDone, setShowDone] = useState(false);

  const jobs = pcJobs(mails);
  const isDone = (mail: AssistantMail) => Boolean(markOf(marks, mail)?.doneAt);
  const open = jobs.filter((mail) => !isDone(mail));
  const done = jobs.filter(isDone);
  if (open.length === 0 && !(finishedHere && done.length > 0)) return null;

  return (
    <section className="home-pc-jobs" aria-label="PC에서 할 일">
      <h2>PC에서 할 일</h2>
      {open.length > 0 ? (
        <ul>
          {open.map((mail) => (
            <PcJobRow
              key={mail.file}
              mail={mail}
              copied={Boolean(markOf(marks, mail)?.copiedAt)}
              now={now}
              onDone={() => {
                setFinishedHere(true);
                markPcJob(mail, { doneAt: new Date().toISOString() });
              }}
            />
          ))}
        </ul>
      ) : null}
      {done.length > 0 ? (
        <button type="button" className="text-button link home-pc-jobs-done" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
          끝냄 {done.length}개
        </button>
      ) : null}
      {done.length > 0 && showDone ? (
        <ul aria-label="끝낸 일">
          {done.map((mail) => (
            <li key={mail.file} className="home-pc-job done">
              <span className="home-pc-job-title" title={mail.title}>
                {mail.title}
              </span>
              <button type="button" className="text-button compact" aria-label={`${mail.title} 되돌리기`} onClick={() => markPcJob(mail, { doneAt: null })}>
                되돌리기
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function PcJobRow({ mail, copied, now, onDone }: { mail: AssistantMail; copied: boolean; now: number; onDone(): void }) {
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [justCopied, setJustCopied] = useState(false);
  const stamp = mailStamp(mail);
  const state = mail.job?.prompt ?? "missing";
  const problem = state === "ready" ? null : PROMPT_PROBLEM[state];
  const reading = expanded && !problem;

  // 펼쳐 둔 동안 우편이 바뀌면 다시 읽는다. 스냅샷의 본문은 잘려 있어 쓰지 않는다.
  useEffect(() => {
    if (!reading) return undefined;
    let active = true;
    setError(null);
    window.multiCliWork.assistants
      .prompt(mail.file)
      .then((next) => {
        if (active) setText(next);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setText(null);
        setError(`전문을 읽지 못했습니다. ${errorMessage(reason)}`);
      });
    return () => {
      active = false;
    };
  }, [reading, mail.file, stamp]);

  useEffect(() => {
    if (!justCopied) return undefined;
    const timer = setTimeout(() => setJustCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [justCopied]);

  const copy = async () => {
    setError(null);
    setJustCopied(false);
    try {
      // 펼쳐 본 글이 아니라 지금의 원본을 복사하고, 보이는 글도 복사한 글로 맞춘다.
      const latest = await window.multiCliWork.assistants.prompt(mail.file);
      await window.multiCliWork.clipboard.writeText(latest);
      setText(latest);
      setJustCopied(true);
      markPcJob(mail, { copiedAt: new Date().toISOString() });
    } catch (reason) {
      setError(`복사하지 못했습니다. ${errorMessage(reason)}`);
    }
  };

  const Chevron = reading ? ChevronDown : ChevronRight;
  return (
    <li className="home-pc-job">
      <button type="button" className="home-pc-job-open" aria-expanded={reading} disabled={problem !== null} onClick={() => setExpanded(!expanded)}>
        <Chevron size={12} aria-hidden="true" />
        {mail.priority?.toLowerCase() === "high" ? <b className="home-pc-job-urgent">급함</b> : null}
        <span className="home-pc-job-title" title={mail.title}>
          {mail.title}
        </span>
        <span className="home-pc-job-meta">
          {[personLabel(mail.from), mail.job?.repo, relativeTime(mail.sentAt, now)].filter(Boolean).join(" · ")}
        </span>
      </button>
      {problem ? <span className="home-pc-job-problem">{problem}</span> : null}
      <span role="status" className="home-pc-job-copied">
        {justCopied ? "복사했습니다" : copied ? "복사함" : ""}
      </span>
      <button type="button" className="text-button compact" aria-label={`${mail.title} 복사`} disabled={problem !== null} title={problem ?? undefined} onClick={() => void copy()}>
        복사
      </button>
      <button type="button" className="text-button compact" aria-label={`${mail.title} 끝냄`} title="이 PC의 목록에서 내립니다. 우편은 그대로입니다" onClick={onDone}>
        끝냄
      </button>
      {error ? (
        <p role="alert" className="home-pc-job-error">
          {error}
        </p>
      ) : null}
      {reading && text !== null ? <pre className="home-pc-job-text">{text}</pre> : null}
    </li>
  );
}
