import { ATTENTION_REASON, attentionFor, mailStamp, replyTarget, type AttentionKind, type MailAttention } from "../../shared/assistant-attention";
import { ASSISTANTS, type AssistantSnapshot } from "../../shared/assistant-types";

/** 바로 알릴 것. 오래된 우편과 다음 단계 승인은 홈의 숫자로 충분하다. */
const ALERT_KINDS: ReadonlySet<AttentionKind> = new Set(["blocked", "approve", "wake"]);

function alerts(snapshot: AssistantSnapshot, now: number): Map<string, MailAttention> {
  const found = new Map<string, MailAttention>();
  for (const mail of snapshot.mails) {
    const item = attentionFor(mail, now);
    if (item && ALERT_KINDS.has(item.kind)) found.set(`${mail.file}|${item.kind}|${mailStamp(mail)}`, item);
  }
  return found;
}

/** 두 스냅샷 사이에 새로 내 손이 필요해진 우편. 처음 읽은 목록과 다른 폴더의 목록은 새 소식이 아니다. */
export function newMailAlerts(previous: AssistantSnapshot, next: AssistantSnapshot, now: number): MailAttention[] {
  if (previous.state !== "ready" || next.state !== "ready" || previous.folder !== next.folder) return [];
  const known = alerts(previous, now);
  return [...alerts(next, now)].filter(([key]) => !known.has(key)).map(([, item]) => item);
}

/** 알림에는 누가 무엇을 기다리는지와 제목만 싣는다. */
export function mailAlertText(item: MailAttention): { title: string; body: string } {
  return { title: `${ASSISTANTS[replyTarget(item.mail)].name}, ${ATTENTION_REASON[item.kind]}`, body: item.mail.title };
}
