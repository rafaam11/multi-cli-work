import type { AssistantMailSection } from "@shared/assistant-types";

/** 우편 양식을 채우느라 적는 문단. 비서가 실제로 한 말은 나머지에 있다. */
const FORM_HEADINGS: ReadonlySet<string> = new Set([
  "업무 목적",
  "완료 조건",
  "관련 자료 및 근거 링크",
  "사용자 승인 필요 여부",
  "결과 기록 위치",
]);
const MAX_LINES = 12;
/** 줄바꿈 없는 긴 글도 접히도록 이만큼을 한 줄로 센다. */
const LINE_WIDTH = 60;

/** 말풍선에 먼저 보일 부분. `more`면 덜 보인 것이 있다. */
export function answerPreview(sections: readonly AssistantMailSection[]): { sections: AssistantMailSection[]; more: boolean } {
  const filled = sections.filter(({ body }) => body.trim() !== "");
  const said = filled.filter(({ heading }) => !FORM_HEADINGS.has(heading));
  if (said.length === 0) return { sections: filled, more: false };

  let left = MAX_LINES;
  let cut = false;
  const shown: AssistantMailSection[] = [];
  for (const { heading, body } of said) {
    const kept: string[] = [];
    for (const line of body.trim().split("\n")) {
      if (left === 0) {
        cut = true;
        break;
      }
      const letters = [...line];
      const rows = Math.max(1, Math.ceil(letters.length / LINE_WIDTH));
      if (rows > left) {
        kept.push(`${letters.slice(0, left * LINE_WIDTH).join("")}…`);
        left = 0;
        cut = true;
        break;
      }
      kept.push(line);
      left -= rows;
    }
    if (kept.length > 0) shown.push({ heading, body: kept.join("\n") });
    if (cut) break;
  }
  return { sections: shown, more: cut || said.length < filled.length };
}
