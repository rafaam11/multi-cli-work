import { ASSISTANTS, type AssistantId, type AssistantMail } from "@shared/assistant-types";
import { useState } from "react";
import { errorMessage } from "../ipc-error";

const POINTER = "우편함의 이 우편을 읽고 진행해 주세요.";

export interface WakeCopyProps {
  assistant: AssistantId;
  mail: AssistantMail;
  /** 열 대화창. 없으면 문구만 복사한다. */
  link: string | null;
  /** 비서에게 줄 문구를 복사한다. 못 하면 이유와 함께 거절한다. */
  onCopy(mail: AssistantMail, text: string, link: string | null): Promise<void>;
}

/** 아직 답이 없는 비서를 깨우는 안내와 단추. */
export function WakeCopy({ assistant, mail, link, onCopy }: WakeCopyProps) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const copy = async () => {
    setError(null);
    setCopied(false);
    try {
      await onCopy(mail, POINTER, link);
      setCopied(true);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  return (
    <>
      <p className="orchestra-sent-note">
        {ASSISTANTS[assistant].opensMailbox ? "정해진 때 스스로 읽습니다" : "깨워야 읽습니다"}
      </p>
      <button type="button" className="text-button compact" onClick={() => void copy()}>
        {link ? "문구 복사하고 열기" : "문구 복사"}
      </button>
      {copied ? <p role="status">문구를 복사했습니다. 대화창에 붙여 넣어 보내면 됩니다.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
}
