import type { AssistantMail } from "./assistant-types";

const DAY_MS = 24 * 60 * 60_000;

/** 무대와 "오간 일감"이 보는 보관 우편의 기간. 선 굵기(7일)와 24시간 다시 보기에 넉넉한 길이다. */
export const RECENT_DAYS = 8;
/** 내가 낀 보관 우편의 기간. 방에서 앞 대화를 보며 이어 말할 수 있게 더 오래 둔다. */
export const ROOM_DAYS = 30;

/** 보관한 우편의 이름에 적힌 날짜가 아직 그 기간 안인지. */
export function keepsArchived(file: string, days: number, now: number): boolean {
  return new Date(`${file.slice(0, 10)}T23:59:59`).getTime() >= now - days * DAY_MS;
}

/** 무대와 "오간 일감"에 보일 우편. 받은 편지함에 남은 것은 날짜와 상관없이 남긴다. */
export function recentMails(mails: readonly AssistantMail[], now: number): AssistantMail[] {
  return mails.filter((mail) => !mail.archived || keepsArchived(mail.file, RECENT_DAYS, now));
}
