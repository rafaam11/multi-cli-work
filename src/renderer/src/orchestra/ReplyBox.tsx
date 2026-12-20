import { approvalNeed, replyTarget, type AttentionKind } from "@shared/assistant-attention";
import { ASSISTANTS, type AssistantMail, type AssistantReplyLinks } from "@shared/assistant-types";
import { normalizeReplyLink } from "@shared/settings-types";
import { useState } from "react";
import { isImeComposing } from "../ime";
import { errorMessage } from "../ipc-error";
import { copyAndOpen } from "./copy-and-open";

interface Answer {
  label: string;
  text: string;
}

const ASK_STATE: Answer = { label: "상태 묻기", text: "이 인계가 오래 그대로입니다. 지금 상태와 막힌 점을 알려 주세요." };
const STOP: Answer = { label: "그만하기", text: "이 일은 여기서 그만해 주세요." };
const ANSWERS: Record<AttentionKind, readonly Answer[]> = {
  approve: [
    { label: "승인", text: "승인합니다. 이어서 진행해 주세요." },
    { label: "보류", text: "아직 승인하지 않습니다. 이대로 멈춰 두세요. 이유: " },
    { label: "되묻기", text: "승인하기 전에 알려 주세요: " },
  ],
  blocked: [
    { label: "답 주기", text: "막힌 부분의 답입니다: " },
    { label: "건너뛰기", text: "막힌 부분은 건너뛰고 나머지를 진행해 주세요." },
    STOP,
  ],
  answer: [
    { label: "이어서", text: "답을 확인했습니다. 이어서 부탁합니다: " },
    { label: "여기까지", text: "답을 확인했습니다. 여기서 마무리해 주세요." },
  ],
  wake: [
    { label: "시작", text: "우편함의 이 인계를 읽고 시작해 주세요." },
    { label: "미루기", text: "이 인계는 아직 시작하지 마세요. 이유: " },
  ],
  stale: [ASK_STATE, STOP],
  "next-step": [
    { label: "다음 단계 승인", text: "결과를 확인했습니다. 다음 단계를 승인합니다. 진행해 주세요." },
    { label: "여기까지", text: "결과를 확인했습니다. 여기서 마무리해 주세요." },
  ],
};
export const COPIED_NOTE = "답을 복사했습니다. 대화창에 붙여 넣어 보내면 됩니다.";
const HOLD_LINE = " 승인이 필요한 단계 앞에서 멈추고 물어봐 주세요.";
/** 바로 보내도 되돌릴 일이 없는 답만 미리 채운다. 승인은 내가 골라야 들어간다. */
const PREFILLED: ReadonlySet<AttentionKind> = new Set(["wake", "stale"]);

function answersFor(mail: AssistantMail, kind: AttentionKind | null): readonly Answer[] {
  if (!kind) return [{ ...ASK_STATE, text: "이 인계의 지금 상태를 알려 주세요." }, STOP];
  if (kind !== "wake" || approvalNeed(mail) === "none") return ANSWERS[kind];
  return ANSWERS.wake.map((answer, index) => (index === 0 ? { ...answer, text: answer.text + HOLD_LINE } : answer));
}

interface ReplyBoxProps {
  mail: AssistantMail;
  /** 내가 나서야 하는 이유. 없으면 그냥 말을 거는 것이다. */
  kind: AttentionKind | null;
  links: AssistantReplyLinks;
  /** 답을 복사했다. 나설 이유가 없는 우편에서는 부르지 않는다. */
  onReplied(): void;
  /** 답할 필요가 없다고 표시한다. 나설 이유가 없는 우편에는 없다. */
  onSeen?(): void;
}

/**
 * 답을 만들어 복사하고 그 비서의 대화창을 연다. 비서들은 우편함의 `jinmin` 우편을 내 업무 지시로 보지만 승인은
 * 대화창에서만 받으므로, 답은 우편으로 넣지 않는다. 붙여 넣고 보내는 것은 내가 한다.
 */
export function ReplyBox({ mail, kind, links, onReplied, onSeen }: ReplyBoxProps) {
  const target = replyTarget(mail);
  const { name } = ASSISTANTS[target];
  const answers = answersFor(mail, kind);
  const [text, setText] = useState(kind && PREFILLED.has(kind) ? answers[0].text : "");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const savedLink = links[target];

  const send = async () => {
    setError(null);
    try {
      await copyAndOpen(mail, text.trim(), savedLink);
      if (kind) onReplied();
      else setSent(true);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };
  const saveLink = async () => {
    const next = link?.trim() ? normalizeReplyLink(link) : null;
    if (link?.trim() && !next) {
      setError("https로 시작하는 주소를 적어 주세요.");
      return;
    }
    setError(null);
    try {
      await window.multiCliWork.settings.update({ general: { assistantReplyLinks: { ...links, [target]: next } } });
      setLink(null);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  return (
    <form
      className="orchestra-reply"
      aria-label={`${name}에게 답하기`}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="orchestra-answers" role="group" aria-label="답 고르기">
        {answers.map((answer) => (
          <button key={answer.label} type="button" className="orchestra-answer" aria-pressed={text.startsWith(answer.text)} onClick={() => setText(answer.text)}>
            {answer.label}
          </button>
        ))}
      </div>
      <textarea
        aria-label="보낼 답"
        rows={3}
        value={text}
        placeholder={`${name}에게 할 말`}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Esc는 쓰던 답을 닫지 않는다.
          if (event.key === "Escape") event.stopPropagation();
        }}
      />
      <div className="orchestra-reply-actions">
        <button type="submit" className="orchestra-primary" disabled={text.trim() === ""}>
          {savedLink ? `복사하고 ${name} 열기` : "답 복사"}
        </button>
        {onSeen ? (
          <button type="button" className="orchestra-quiet" onClick={onSeen} title="답하지 않고 목록에서 내립니다. 우편이 바뀌면 다시 올라옵니다">
            확인함
          </button>
        ) : null}
      </div>
      {link === null ? (
        <p className="orchestra-reply-note">
          {savedLink ? `여는 곳 ${new URL(savedLink).host}. ` : "복사한 뒤 대화창에 붙여 넣으세요. "}
          <button type="button" className="orchestra-inline" onClick={() => setLink(savedLink ?? "")}>
            {savedLink ? "바꾸기" : "열 주소 정하기"}
          </button>
        </p>
      ) : (
        <div className="orchestra-reply-link">
          <input
            type="url"
            aria-label={`${name} 대화창 주소`}
            placeholder="https://"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !isImeComposing(event)) {
                event.preventDefault();
                void saveLink();
              } else if (event.key === "Escape") {
                event.stopPropagation();
                setLink(null);
              }
            }}
          />
          <button type="button" className="orchestra-answer" onClick={() => void saveLink()}>
            저장
          </button>
        </div>
      )}
      {sent ? <p role="status">{COPIED_NOTE}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </form>
  );
}
