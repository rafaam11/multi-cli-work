import type { DuetEvent } from "./duet-watcher";

/** 데스크톱 알림 한 건의 제목·본문. 순수 함수라 문구만 따로 시험한다. */
export interface DuetNotificationText {
  title: string;
  body: string;
}

const FILES_IN_BODY = 3;
const SUBJECT_MAX = 80;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function duetNotificationText(event: DuetEvent): DuetNotificationText {
  if (event.kind === "overlap") {
    const shown = event.files.slice(0, FILES_IN_BODY).join(", ");
    const rest = event.files.length > FILES_IN_BODY ? ` 외 ${event.files.length - FILES_IN_BODY}개` : "";
    return {
      title: `겹침 주의 · ${event.label}`,
      body: `아직 받지 않은 Duet 커밋이 지금 고치는 파일을 바꿨습니다: ${shown}${rest}`,
    };
  }
  const count = event.commits.length;
  const who = event.commits.every((commit) => commit.source === "cloud-claude") ? "클라우드 Claude" : "Duet";
  const first = event.commits[0];
  const more = count > 1 ? ` 외 ${count - 1}개` : "";
  const pending = event.commits.some((commit) => commit.pending) ? " · 아직 로컬에 반영 안 됨" : "";
  return {
    title: `${who} 커밋 ${count}개 · ${event.label}`,
    body: `${clip(first?.subject ?? "", SUBJECT_MAX)}${more}${pending}`,
  };
}
