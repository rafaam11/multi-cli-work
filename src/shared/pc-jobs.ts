import { ASSISTANT_NAMES, MCW, ME, type AssistantMail, type PromptState } from "./assistant-types";
import { fenceTracker } from "./markdown-fence";

/**
 * 비서가 이 앱 앞으로 남긴 "PC에서 할 일"(2026-12-27). 우편 하나가 할 일 하나이고, 본문의 "실행 프롬프트" 아래
 * 첫 코드 블록이 내가 복사할 글이다. 앱은 복사까지만 한다. 실행하거나 세션에 넣지 않는다.
 */

export const PROMPT_HEADING = "실행 프롬프트";

/** 복사할 글이 없는 이유. */
export const PROMPT_PROBLEM: Record<Exclude<PromptState, "ready">, string> = {
  missing: "프롬프트 블록이 없습니다",
  empty: "프롬프트 블록이 비어 있습니다",
  unclosed: "코드 블록이 닫히지 않았습니다",
};

export type ExtractedPrompt = { state: "ready"; text: string } | { state: Exclude<PromptState, "ready"> };

export const isPromptHeading = (heading: string): boolean => heading.normalize("NFC") === PROMPT_HEADING;

/** 머리말을 뗀 본문 전체에서 찾는다. 스냅샷의 문단은 잘려 있으므로 넘기지 않는다. */
export function extractPrompt(body: string): ExtractedPrompt {
  const track = fenceTracker();
  /** "실행 프롬프트" 제목의 깊이. 그 문단 밖이면 null. */
  let level: number | null = null;
  let code: string[] | null = null;
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const kind = track(line);
    if (kind === "text") {
      const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (!heading) continue;
      if (level === null) level = isPromptHeading(heading[2]) ? heading[1].length : null;
      else if (heading[1].length <= level) return { state: "missing" };
    } else if (level !== null) {
      if (kind === "open") code = [];
      else if (kind === "code") code?.push(line);
      else {
        const text = (code ?? []).join("\n");
        return text.trim() ? { state: "ready", text } : { state: "empty" };
      }
    }
  }
  return { state: code ? "unclosed" : "missing" };
}

/** 우편이 바뀌었는지 가리는 값. */
export const mailStamp = (mail: AssistantMail): string => `${mail.status}:${mail.updatedAt}`;

export function senderLabel(from: string): string {
  return ASSISTANT_NAMES[from] ?? (from === MCW ? "MCW" : from === ME ? "나" : from);
}

const urgency = (mail: AssistantMail) => (mail.priority?.toLowerCase() === "high" ? 0 : 1);

/** 아직 할 일. 급한 것부터, 그다음 최근에 보낸 것부터. */
export function pcJobs(mails: readonly AssistantMail[]): AssistantMail[] {
  return mails
    .filter((mail) => mail.to === MCW && mail.status !== "completed" && mail.status !== "archived")
    .sort((left, right) => urgency(left) - urgency(right) || right.sentAt.localeCompare(left.sentAt));
}
