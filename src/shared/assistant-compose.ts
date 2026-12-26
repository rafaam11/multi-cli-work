import { isAssistantId, ME, type AssistantId, type AssistantMail } from "./assistant-types";
import { fenceTracker } from "./markdown-fence";

/**
 * 내가 비서들에게 쓰는 우편(2026-12-16). 이름, 번호, 본문을 만드는 순수 함수만 둔다.
 * 파일을 만드는 일은 main의 MailboxWriter가 한다.
 */

/** 이 파일이 있는 폴더만 비서들의 우편함으로 보고 쓴다. 이름만 같은 다른 `Handoff`에 우편이 쌓이지 않게 한다. */
export const RELAY_RULES_FILE = "_릴레이 규칙.md";
export const TITLE_LIMIT = 80;
/** 화면의 문단 표시 한도와 같다. */
export const MESSAGE_LIMIT = 8_000;
const TOPIC_LIMIT = 60;

/** 받는 비서를 고르는 칸과 보낸 일의 칸 순서. */
export const COMPOSE_ORDER: readonly AssistantId[] = ["duet", "dots", "muse", "pickle"];

export interface SendMailInput {
  to: AssistantId[];
  title: string;
  message: string;
  urgent: boolean;
  /** 일부만 들어간 묶음에 나머지를 넣을 때만 앞서 받은 번호를 넘긴다. */
  group?: string;
  /** 이어 말하는 방의 번호. 없으면 새 방의 첫 우편이다. */
  room?: string;
  /**
   * 공유 회의록으로 넣는다. 방에서만 쓴다. 켜면 받는 비서에게 이 방에서 다른 비서와 주고받은 우편의 이름도 적는다.
   * 빼거나 false면 지금처럼 그 비서와 주고받은 우편만 적는다.
   */
  shared?: boolean;
}

export interface SendMailResult {
  to: AssistantId;
  /** 넣었거나, 부딪친 파일의 이름. */
  file: string | null;
  /** conflict: 같은 번호의 다른 내용이 이미 있어 건드리지 않았다. */
  error: "conflict" | "failed" | null;
}

export interface SendMailOutcome {
  group: string;
  results: SendMailResult[];
}

/** 방에서 이어 말하는 우편에만 붙는 것. main이 자기가 읽은 우편에서 만든다. */
export interface FollowUp {
  /** 방의 첫 우편 번호(`<묶음 번호>-<비서 id>`). */
  parent: string;
  /**
   * 이 비서와 이 방에서 주고받은 우편의 파일 이름, 오래된 것부터. null이면 이 방에서 처음 받는 비서다.
   * 공유 회의록이면 다른 비서와 주고받은 우편까지 방의 모든 우편이고, 처음 받는 비서에게도 null이 아니다.
   */
  files: string[] | null;
  /** 공유 회의록으로 넣는 우편이다. */
  shared?: boolean;
}

export interface MailDraft {
  /** 한 번에 보낸 묶음. `YYYYMMDD-HHMMSS`. 날짜는 모두 여기서 얻는다. */
  group: string;
  to: AssistantId;
  title: string;
  message: string;
  urgent: boolean;
  /** 없으면 새 방의 첫 우편이다. */
  followUp?: FollowUp;
}

export function cleanTitle(raw: string): string {
  return raw.normalize("NFC").replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
}

export function cleanMessage(raw: string): string {
  return raw.normalize("NFC").replace(/\r\n?/g, "\n").trim();
}

const two = (value: number) => String(value).padStart(2, "0");

function groupAt(at: Date): string {
  const day = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}`;
  return `${day}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
}

/** 실제로 있는 날짜와 시각이어야 한다. 없는 날짜의 파일은 우편함에서 우편으로 읽히지 않는다. */
export function isMailGroup(value: string): boolean {
  const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  return groupAt(new Date(year, month - 1, day, hour, minute, second)) === value;
}

/** 이 PC의 시각으로 만든 묶음 번호. 이미 쓴 번호면 1초씩 뒤로 민다. */
export function nextGroup(at: Date, used: ReadonlySet<string>): string {
  let time = at.getTime();
  while (used.has(groupAt(new Date(time)))) time += 1_000;
  return groupAt(new Date(time));
}

const taskIdOf = (draft: Pick<MailDraft, "group" | "to">) => `${draft.group}-${draft.to}`;
const dayOf = (group: string) => `${group.slice(0, 4)}-${group.slice(4, 6)}-${group.slice(6, 8)}`;

/** 내가 보낸 우편의 묶음 번호. 비서끼리 쓰는 `YYYYMMDD-001`은 서로 다른 일에 겹친 예가 있어 묶음으로 보지 않는다. */
export function groupOf(mail: Pick<AssistantMail, "from" | "to" | "taskId">): string | null {
  if (mail.from !== ME || !mail.taskId) return null;
  const group = mail.taskId.slice(0, "YYYYMMDD-HHMMSS".length);
  return isMailGroup(group) && mail.taskId === `${group}-${mail.to}` ? group : null;
}

/** 묶음 번호가 가리키는 이 PC의 시각. */
export function groupTime(group: string): Date {
  const part = (from: number, to: number) => Number(group.slice(from, to));
  return new Date(part(0, 4), part(4, 6) - 1, part(6, 8), part(9, 11), part(11, 13), part(13, 15));
}

/** 앱이 만든 우편 번호(`<묶음 번호>-<비서 id>`)의 묶음 번호. 다른 모양이면 null. */
export function groupOfTask(taskId: string | null): string | null {
  const group = taskId?.slice(0, "YYYYMMDD-HHMMSS".length) ?? "";
  return isMailGroup(group) && taskId?.[group.length] === "-" && isAssistantId(taskId.slice(group.length + 1)) ? group : null;
}

/**
 * 내 우편이 속한 방. 방 번호는 첫 우편의 묶음 번호이고, 이어 말한 우편은 그것을 `parent_task`에 적는다.
 * 앱으로 보낸 내 우편이 아니면 null이다.
 */
export function roomIdOf(mail: Pick<AssistantMail, "from" | "to" | "taskId" | "parentTask">): string | null {
  const group = groupOf(mail);
  return group === null ? null : (groupOfTask(mail.parentTask) ?? group);
}

/** 파일 이름에 쓸 수 있는 글자만 남긴 제목. */
function topicOf(title: string): string {
  const safe = title.replace(/[\\/:*?"<>|\s\u0000-\u001f\u007f]+/g, "-").replace(/^[-.]+/, "");
  return Array.from(safe).slice(0, TOPIC_LIMIT).join("").replace(/[-.]+$/, "") || "업무";
}

/** `copy`는 같은 이름이 이미 있을 때 붙이는 번호다. */
export function mailFileName(draft: Pick<MailDraft, "group" | "to" | "title">, copy = 1): string {
  return `${dayOf(draft.group)}-${ME}-to-${draft.to}-${topicOf(draft.title)}${copy > 1 ? `-${copy}` : ""}.md`;
}

/** `#`으로 시작하는 줄이 우편의 문단 제목으로 읽히지 않게 한다. */
export function escapeHeadings(text: string): string {
  return text.replace(/^\\*#/gm, "\\$&");
}

export function unescapeHeadings(text: string): string {
  return text.replace(/^\\(\\*#)/gm, "$1");
}

/** 닫지 않은 코드 블록을 닫는다. 그대로 두면 뒤의 고정 문단이 모두 그 안으로 들어간다. */
function closeFence(text: string): string {
  const track = fenceTracker();
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const kind = track(line);
    if (kind === "open") open = /`{3,}|~{3,}/.exec(line)![0];
    else if (kind === "close") open = null;
  }
  return open ? `${text}\n${open}` : text;
}

const writtenBody = (text: string) => closeFence(escapeHeadings(text));

/** 이어 말하는 우편에 적는 앞 우편의 수. 더 오래된 것은 적지 않는다. */
const RELATED_LIMIT = 20;
/** 공유 회의록에 적는 앞 우편의 수. 비서 여럿의 우편이 섞이므로 더 넉넉하게 둔다. */
const SHARED_RELATED_LIMIT = 40;

/**
 * 공유 회의록 우편의 "현재까지 확인한 내용" 첫 문장. 읽는 쪽(방 화면)이 이 문장으로 공유 우편을 알아본다.
 * 문구를 바꾸면 이미 넣은 우편을 알아보지 못하므로 바꾸지 않는다.
 */
export const SHARED_NOTE = "공유 회의록으로 이어 말하는 우편이다.";
const SHARED_KNOWN = `${SHARED_NOTE} 이 방에서 다른 비서와 주고받은 우편도 아래 관련 자료에 있으니 읽고 이어서 답한다. 다른 비서 앞 요청은 그 비서의 일이므로 대신 하지 않는다.`;
const NOTHING_RELATED = "할 말에 적힌 것 외에는 없음";

/** 첫 우편과 이어 말하는 우편이 다른 네 자리. 문구는 단톡방 설계 문서의 "우편 형식"이 정한다. */
function placesOf(followUp: FollowUp | undefined) {
  if (!followUp) return { parent: "", known: "없음", related: NOTHING_RELATED, room: "" };
  const { parent, files, shared = false } = followUp;
  const limit = shared ? SHARED_RELATED_LIMIT : RELATED_LIMIT;
  return {
    parent: ` ${parent}`,
    known: shared
      ? SHARED_KNOWN
      : files
        ? "같은 방에서 이어 말하는 우편이다. 앞에서 주고받은 우편은 아래 관련 자료에 있다."
        : "이 방에서 처음 받는 우편이다.",
    related: files ? [...files.slice(-limit), "Handoff에 없으면 Handoff/아카이브에 있다."].join("\n") : NOTHING_RELATED,
    room: ` 머리말의 parent_task(${parent})는 방 번호이므로 답장에 옮겨 적지 않는다.`,
  };
}

/** 비서들의 `_TEMPLATE.md`와 같은 문단. 고정 문구는 설계 문서의 "우편 형식"이 정한다. */
export function mailText(draft: MailDraft): string {
  const taskId = taskIdOf(draft);
  const places = placesOf(draft.followUp);
  return `---
task_id: ${taskId}
from: ${ME}
to: ${draft.to}
status: pending
priority: ${draft.urgent ? "high" : "normal"}
created: ${dayOf(draft.group)}
parent_task:${places.parent}
---

# 업무 목적
${writtenBody(draft.title)}

# 요청 사항
${writtenBody(draft.message)}

# 현재까지 확인한 내용
${places.known}

# 관련 자료 및 근거 링크
${places.related}

# 완료 조건
요청 사항에 답하거나 결과를 남긴다.

# 결과 기록 위치
Handoff에 to: ${ME} 새 우편으로 답한다. parent_task에 ${taskId}을 적는다.${places.room}

# 사용자 승인 필요 여부
결제, 해지, 예약 확정, 외부 발송, 계정 변경은 이 우편으로 승인하지 않는다. 대화창에서 사용자에게 확인한다. 전화는 걸지 않는다.
`;
}

/**
 * 이미 있는 글이 다시 넣으려는 우편과 같은지. "관련 자료"는 그사이 온 답만큼 길어지므로 비교하지 않는다.
 * 내가 쓴 글의 `#` 줄은 `\#`로 적히므로 이 문단으로 잘못 잡히지 않는다.
 */
export function sameMail(there: string, text: string): boolean {
  const withoutRelated = (mail: string) => mail.replace(/^# 관련 자료 및 근거 링크\n[\s\S]*?(?=^# )/m, "");
  return withoutRelated(there) === withoutRelated(text);
}
