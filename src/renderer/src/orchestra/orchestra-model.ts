import { answersTo, attentionFor, movedAt } from "@shared/assistant-attention";
import {
  ASSISTANT_IDS,
  ASSISTANTS,
  isAssistantId,
  MCW,
  ME,
  type AssistantId,
  type AssistantMail,
  type AssistantMailStatus,
  type AssistantSnapshot,
} from "@shared/assistant-types";

const DAY_MS = 24 * 60 * 60_000;
const TRAFFIC_DAYS = 7;
/** 한 번에 날리는 편지의 최대 수. 오래 꺼 둔 뒤 밀린 우편이 한꺼번에 와도 화면을 덮지 않게. */
const MAX_EVENTS = 6;

export const PAIRS: readonly (readonly [AssistantId, AssistantId])[] = [
  ["pickle", "muse"],
  ["pickle", "duet"],
  ["dots", "muse"],
  ["dots", "duet"],
  ["pickle", "dots"],
  ["muse", "duet"],
];

export const STATUS_LABEL: Record<AssistantMailStatus, string> = {
  pending: "안 읽음",
  in_progress: "진행 중",
  review: "승인 필요",
  blocked: "막힘",
  completed: "끝남",
  archived: "보관됨",
};

export interface AssistantLoad {
  unread: number;
  working: number;
  blocked: number;
  /** 지금 손에 있는 일. 승인을 기다리는 일은 내 손에 있으므로 빼고 센다. */
  held: number;
}

/** 편지가 놓이는 자리. 자리가 곧 상태다 — orbit은 진행 중, me는 내 승인을 기다림, line은 막힘. */
export interface StageLetter {
  key: string;
  mail: AssistantMail;
  place: "orbit" | "me" | "line";
  from: AssistantId | null;
  to: AssistantId;
  /** 같은 자리에 놓인 것들 중 순서와 개수. */
  index: number;
  count: number;
}

export interface StageModel {
  assistants: Record<AssistantId, AssistantLoad>;
  links: { a: AssistantId; b: AssistantId; traffic: number }[];
  /** 일하는 중인 일감이 흘러가는 방향. */
  flows: { from: AssistantId; to: AssistantId }[];
  letters: StageLetter[];
}

export interface MailEvent {
  kind: "sent" | "done";
  from: AssistantId;
  to: AssistantId;
  file: string;
}

export function personLabel(person: string): string {
  if (isAssistantId(person)) return ASSISTANTS[person].name;
  if (person === MCW) return "MCW";
  return person === "all" ? "모두" : person === ME ? "나" : person;
}

const sender = (mail: AssistantMail): AssistantId | null => (isAssistantId(mail.from) ? mail.from : null);

function receivers(mail: AssistantMail): AssistantId[] {
  if (mail.to === "all") return ASSISTANT_IDS.filter((id) => id !== mail.from);
  return isAssistantId(mail.to) ? [mail.to] : [];
}

const isOpen = (mail: AssistantMail): boolean => mail.status !== "completed" && mail.status !== "archived";

/** 최근에 움직인 순서. 비서를 고르면 그 비서가 보내거나 받은 것만. */
export function mailsFor(mails: readonly AssistantMail[], assistant: AssistantId | null): AssistantMail[] {
  return mails
    .filter((mail) => !assistant || mail.from === assistant || receivers(mail).includes(assistant))
    .sort((left, right) => movedAt(right).localeCompare(movedAt(left)));
}

/** 이 비서가 받아서 아직 끝나지 않은 일감. 최근에 움직인 순서. */
export function inboxOf(mails: readonly AssistantMail[], assistant: AssistantId): AssistantMail[] {
  return mailsFor(mails, assistant).filter((mail) => isOpen(mail) && receivers(mail).includes(assistant));
}

export function buildStage(mails: readonly AssistantMail[], now: number): StageModel {
  const assistants = Object.fromEntries(
    ASSISTANT_IDS.map((id) => [id, { unread: 0, working: 0, blocked: 0, held: 0 }]),
  ) as Record<AssistantId, AssistantLoad>;
  const links = PAIRS.map(([a, b]) => ({ a, b, traffic: 0 }));
  const flows: StageModel["flows"] = [];
  const letters: StageLetter[] = [];
  const groups = new Map<string, StageLetter[]>();

  const addLetter = (group: string, letter: Omit<StageLetter, "key" | "index" | "count">) => {
    const members = groups.get(group) ?? [];
    const placed: StageLetter = { ...letter, key: `${letter.mail.file}>${letter.to}`, index: members.length, count: 0 };
    members.push(placed);
    groups.set(group, members);
    letters.push(placed);
  };

  for (const mail of mails) {
    const from = sender(mail);
    const to = receivers(mail);
    if (from && now - new Date(mail.sentAt).getTime() < TRAFFIC_DAYS * DAY_MS) {
      for (const link of links) {
        if ((link.a === from && to.includes(link.b)) || (link.b === from && to.includes(link.a))) link.traffic += 1;
      }
    }
    if (!isOpen(mail)) continue;
    // 비서는 내 우편의 상태를 고치지 못할 수 있다. 답장이 왔으면 그 일은 비서의 손을 떠났다.
    if ((mail.status === "pending" || mail.status === "in_progress") && answersTo(mail, mails).length > 0) continue;

    for (const id of to) {
      const load = assistants[id];
      if (mail.status === "pending") load.unread += 1;
      if (mail.status === "in_progress") load.working += 1;
      if (mail.status === "blocked") load.blocked += 1;
      if (mail.status !== "review") load.held += 1;
      if (mail.status !== "in_progress") continue;
      addLetter(`orbit:${id}`, { mail, place: "orbit", from, to: id });
      if (from && from !== id && !flows.some((flow) => flow.from === from && flow.to === id)) flows.push({ from, to: id });
    }
    // 상태는 안 읽음이어도 보낸 비서가 내 승인이 필요하다고 적었으면 내 앞에 놓는다.
    if (attentionFor(mail, now)?.kind === "approve" && (to[0] ?? from)) addLetter("me", { mail, place: "me", from, to: (to[0] ?? from) as AssistantId });
    if (mail.status === "blocked" && to[0]) addLetter(`line:${from}:${to[0]}`, { mail, place: "line", from, to: to[0] });
  }
  for (const members of groups.values()) for (const letter of members) letter.count = members.length;

  return { assistants, links, flows, letters };
}

function eventsOf(mail: AssistantMail, kind: MailEvent["kind"]): MailEvent[] {
  const from = sender(mail);
  if (!from) return [];
  return receivers(mail)
    .filter((to) => to !== from)
    .map((to) => (kind === "sent" ? { kind, from, to, file: mail.file } : { kind, from: to, to: from, file: mail.file }));
}

/**
 * 두 스냅샷 사이에 실제로 생긴 일. 처음 읽은 목록, 다시 찾은 폴더, 다른 폴더의 목록은 새 소식이 아니다.
 */
export function mailEvents(previous: AssistantSnapshot | null, next: AssistantSnapshot): MailEvent[] {
  if (previous?.state !== "ready" || next.state !== "ready" || previous.folder !== next.folder) return [];
  const before = new Map(previous.mails.map((mail) => [mail.file, mail]));
  const events = next.mails.flatMap((mail) => {
    const known = before.get(mail.file);
    if (!known) return isOpen(mail) ? eventsOf(mail, "sent") : [];
    return isOpen(known) && !isOpen(mail) ? eventsOf(mail, "done") : [];
  });
  return events.slice(-MAX_EVENTS);
}

/** 지난 24시간에 오간 일. 날짜만 아는 우편은 언제인지 몰라 넣지 않는다. */
export function replayEvents(mails: readonly AssistantMail[], now: number): (MailEvent & { at: number })[] {
  const recent = (at: number) => at <= now && now - at < DAY_MS;
  return mails
    .flatMap((mail) => {
      const sent = new Date(mail.sentAt).getTime();
      const done = new Date(mail.updatedAt).getTime();
      return [
        ...(mail.sentAtExact && recent(sent) ? eventsOf(mail, "sent").map((event) => ({ ...event, at: sent })) : []),
        ...(!isOpen(mail) && recent(done) ? eventsOf(mail, "done").map((event) => ({ ...event, at: done })) : []),
      ];
    })
    .sort((left, right) => left.at - right.at);
}
