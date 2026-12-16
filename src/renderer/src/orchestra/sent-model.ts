import { answersTo } from "@shared/assistant-attention";
import { COMPOSE_ORDER, groupOf } from "@shared/assistant-compose";
import { isAssistantId, type AssistantId, type AssistantMail } from "@shared/assistant-types";
import { STATUS_LABEL } from "./orchestra-model";

const GROUP_LIMIT = 8;

export interface SentItem {
  assistant: AssistantId;
  mail: AssistantMail;
  /** 최근 것부터. */
  replies: AssistantMail[];
}

/** 한 번에 보낸 우편들. */
export interface SentGroup {
  group: string;
  title: string;
  /** "12월 16일 15:30" */
  when: string;
  items: SentItem[];
}

/** 묶음 번호 `YYYYMMDD-HHMMSS`는 보낸 PC의 시각이라 그대로 읽는다. */
const whenOf = (group: string) =>
  `${Number(group.slice(4, 6))}월 ${Number(group.slice(6, 8))}일 ${group.slice(9, 11)}:${group.slice(11, 13)}`;

/** 여기서 보낸 우편을 최근 묶음부터. 손으로 쓴 우편은 묶음 번호가 없어 들어가지 않는다. */
export function sentGroups(mails: readonly AssistantMail[], limit = GROUP_LIMIT): SentGroup[] {
  const groups = new Map<string, SentItem[]>();
  for (const mail of mails) {
    const group = groupOf(mail);
    if (group === null || !isAssistantId(mail.to)) continue;
    const item = { assistant: mail.to, mail, replies: answersTo(mail, mails) };
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  return [...groups]
    .sort(([left], [right]) => right.localeCompare(left))
    .slice(0, limit)
    .map(([group, items]) => ({
      group,
      title: items[0].mail.title,
      when: whenOf(group),
      items: items.sort((left, right) => COMPOSE_ORDER.indexOf(left.assistant) - COMPOSE_ORDER.indexOf(right.assistant)),
    }));
}

/** 비서가 원래 우편의 `status`를 고치지 못할 수 있어 답장이 있으면 그것만으로 답 옴이다. */
export function sentState({ mail, replies }: SentItem): string {
  if (replies.length > 0) return "답 옴";
  return mail.status === "pending" ? "대기" : STATUS_LABEL[mail.status];
}
