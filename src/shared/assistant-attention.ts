import { ASSISTANTS, isAssistantId, type AssistantId, type AssistantMail } from "./assistant-types";

/**
 * 우편 가운데 내가 나서야 하는 것을 고른다. 상태값만 보면 놓치는 것이 있어 본문의 승인 조건과 받는 비서의 습관까지 본다.
 * main은 이 결과로 알림을 띄우고, 화면은 "내가 볼 것"을 그린다.
 */

const HOUR_MS = 60 * 60_000;
const UNREAD_LIMIT_MS = 24 * HOUR_MS;
const STILL_LIMIT_MS = 72 * HOUR_MS;
const NEXT_STEP_MS = 72 * HOUR_MS;
/** 답한 뒤 이만큼 지나도 우편이 그대로면 답이 닿지 않은 것으로 보고 다시 올린다. */
const ANSWER_LIMIT_MS = 24 * HOUR_MS;

/**
 * blocked 막혀서 멈췄다 · approve 승인을 기다린다 · wake 우편함을 스스로 열지 않는 비서에게 왔다 ·
 * stale 오래 그대로다 · next-step 끝났고 다음 단계가 승인 대상이다
 */
export type AttentionKind = "blocked" | "approve" | "wake" | "stale" | "next-step";

export const ATTENTION_REASON: Record<AttentionKind, string> = {
  blocked: "막혀서 멈췄습니다",
  approve: "승인을 기다립니다",
  wake: "깨워야 시작합니다",
  stale: "오래 그대로입니다",
  "next-step": "다음 단계 승인을 기다립니다",
};

export interface MailAttention {
  mail: AssistantMail;
  kind: AttentionKind;
  /** 이때부터 기다렸다(ISO). */
  since: string;
  /** 이때 답했는데 하루가 지나도 그대로다. */
  answeredAt?: string;
}

/** 내가 답했거나 봤다고 한 우편. 우편이 바뀌면(stamp가 달라지면) 없던 일이 된다. */
export interface HandledMail {
  stamp: string;
  at: string;
  how: "replied" | "seen";
}

const ORDER: Record<AttentionKind, number> = { approve: 0, blocked: 0, wake: 1, stale: 2, "next-step": 3 };

/** 마지막으로 움직인 시각. 보낸 뒤 상태가 바뀌었으면 바뀐 때다. */
export function movedAt(mail: AssistantMail): string {
  return mail.updatedAt > mail.sentAt ? mail.updatedAt : mail.sentAt;
}

export const mailStamp = (mail: AssistantMail): string => `${mail.status}:${mail.updatedAt}`;

export function approvalSection(mail: AssistantMail): string | null {
  return mail.sections.find((section) => section.heading.includes("승인"))?.body ?? null;
}

/** 보낸 비서가 본문에 적은 승인 조건. partial은 일부 단계만 승인 대상이다. */
export function approvalNeed(mail: AssistantMail): "none" | "partial" | "required" {
  const text = (approvalSection(mail) ?? "")
    .split("\n")
    // 채우지 않은 양식 줄.
    .filter((line) => !/필요\s*\/\s*불필요/.test(line) && !/승인이 필요한 경우 무엇을/.test(line))
    .join("\n");
  const without = text.replace(/불필요|필요\s*(?:없|하지 않)/g, "");
  if (!/필요|승인\s*(?:뒤|후)|승인을?\s*받/.test(without)) return "none";
  return without === text ? "required" : "partial";
}

export function attentionFor(mail: AssistantMail, now: number): MailAttention | null {
  const since = movedAt(mail);
  const age = now - new Date(since).getTime();
  const kind = ((): AttentionKind | null => {
    switch (mail.status) {
      case "archived":
        return null;
      case "blocked":
        return "blocked";
      case "review":
        return "approve";
      case "completed":
        return age < NEXT_STEP_MS && approvalNeed(mail) !== "none" ? "next-step" : null;
      case "pending":
        if (approvalNeed(mail) === "required") return "approve";
        if (isAssistantId(mail.to) && !ASSISTANTS[mail.to].opensMailbox) return "wake";
        return age > UNREAD_LIMIT_MS ? "stale" : null;
      case "in_progress":
        return age > STILL_LIMIT_MS ? "stale" : null;
    }
  })();
  return kind ? { mail, kind, since } : null;
}

export interface AttentionQueue {
  /** 내가 나설 것. 급한 순서. */
  waiting: MailAttention[];
  /** 답했고 비서가 반영하기를 기다리는 것. */
  answered: MailAttention[];
}

export function attentionQueue(
  mails: readonly AssistantMail[],
  handled: Readonly<Record<string, HandledMail>>,
  now: number,
): AttentionQueue {
  const waiting: MailAttention[] = [];
  const answered: MailAttention[] = [];
  for (const mail of mails) {
    const item = attentionFor(mail, now);
    if (!item) continue;
    const mark = handled[mail.file];
    if (!mark || mark.stamp !== mailStamp(mail)) waiting.push(item);
    else if (mark.how === "replied") {
      if (now - new Date(mark.at).getTime() > ANSWER_LIMIT_MS) waiting.push({ ...item, answeredAt: mark.at });
      else answered.push({ ...item, answeredAt: mark.at });
    }
  }
  const urgent = (item: MailAttention) => (item.mail.priority === "high" ? 0 : 1);
  const order = (left: MailAttention, right: MailAttention) =>
    ORDER[left.kind] - ORDER[right.kind] || urgent(left) - urgent(right) || left.since.localeCompare(right.since);
  return { waiting: waiting.sort(order), answered: answered.sort(order) };
}

/** 답을 받을 비서. 그 일을 들고 있는 쪽이고, 비서가 아니면 보낸 쪽, 그것도 아니면 관제를 맡은 피클이다. */
export function replyTarget(mail: AssistantMail): AssistantId {
  if (isAssistantId(mail.to)) return mail.to;
  return isAssistantId(mail.from) ? mail.from : "pickle";
}

/**
 * 비서에게 붙여 넣을 답. `task_id`는 겹치는 일이 있어 파일 이름으로 가리킨다. 우편 본문은 비서가 쓴 자료라 옮기지 않는다.
 */
export function replyDraft(mail: AssistantMail, answer: string): string {
  const head = [`@${ASSISTANTS[replyTarget(mail)].nickname}`, mail.taskId].filter(Boolean).join(" ");
  return `${head}\n${answer}\n\n인계 파일: ${mail.file}`;
}
