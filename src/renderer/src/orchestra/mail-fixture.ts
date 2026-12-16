import type { AssistantMail, AssistantSnapshot } from "@shared/assistant-types";

/** 테스트용 우편. 이름이 곧 키라서 주제를 다르게 준다. */
export function mail(topic: string, patch: Partial<AssistantMail> = {}): AssistantMail {
  const from = patch.from ?? "muse";
  const to = patch.to ?? "duet";
  const sentAt = patch.sentAt ?? "2026-12-15T00:00:00.000Z";
  return {
    file: `2026-12-15-${from}-to-${to}-${topic}.md`,
    archived: false,
    taskId: null,
    parentTask: null,
    status: "pending",
    priority: null,
    title: topic,
    sentAtExact: true,
    updatedAt: sentAt,
    sections: [],
    ...patch,
    from,
    to,
    sentAt,
  };
}

export function ready(mails: AssistantMail[], patch: Partial<AssistantSnapshot> = {}): AssistantSnapshot {
  return { state: "ready", folder: "D:\\mail", writable: true, checkedAt: "2026-12-15T01:00:00.000Z", mails, broken: 0, ...patch };
}
