import { groupOf, groupTime, unescapeHeadings } from "../../shared/assistant-compose";
import {
  ASSISTANT_MAIL_STATUSES,
  MCW,
  ME,
  type AssistantMail,
  type AssistantMailSection,
  type AssistantMailStatus,
} from "../../shared/assistant-types";
import { extractPrompt, isPromptHeading } from "../../shared/pc-jobs";
import { clip, scalar, splitHeadings, splitNote } from "../markdown-note";

const MAIL_NAME = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+)-to-([a-z0-9]+)-(.+)\.md$/i;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60_000;
const MAX_SECTIONS = 24;
const MAX_SECTION_CHARS = 8_000;

export interface MailName {
  date: string;
  from: string;
  to: string;
  topic: string;
}

/** 이 PC 날짜의 0시. 없는 날짜(13월 등)면 null. */
function localMidnight(date: string): Date | null {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(year, month - 1, day);
  return value.getMonth() === month - 1 && value.getDate() === day ? value : null;
}

/** `2026-12-14-muse-to-duet-주제.md`. 우편 이름이 아니면 null. */
export function parseMailName(file: string): MailName | null {
  const match = MAIL_NAME.exec(file);
  if (!match || !localMidnight(match[1])) return null;
  const topic = match[4].replace(/-+/g, " ").trim();
  if (!topic) return null;
  return { date: match[1], from: match[2].toLowerCase(), to: match[3].toLowerCase(), topic };
}

/** 평평한 `key: value` 머리말만 읽는다. 우편함의 머리말은 중첩이 없다. */
function readHead(head: string | null): Map<string, string | null> {
  const values = new Map<string, string | null>();
  for (const line of (head ?? "").split("\n")) {
    const pair = /^([A-Za-z_][\w-]*)\s*:(.*)$/.exec(line);
    if (pair) values.set(pair[1].toLowerCase(), scalar(pair[2]));
  }
  return values;
}

/**
 * 맨 위 제목이 하나뿐이고 그 아래 다른 제목이 있으면 그것이 우편의 제목이다. 아니면 `#`도 문단 제목이다.
 * "실행 프롬프트"는 복사할 글의 자리라 제목이 되지 않는다.
 * 내가 쓴 우편은 문단 제목이 모두 `#`이라, 첫 문단("업무 목적")의 첫 줄에 적은 제목을 쓴다.
 */
function titleAndSections(body: string, mine: boolean): { title: string | null; sections: AssistantMailSection[] } {
  const parts = splitHeadings(body);
  const tops = parts.filter((part) => part.level === 1);
  const titled = tops.length === 1 && parts.indexOf(tops[0]) === 1 && parts.length > 2 && !isPromptHeading(tops[0].heading);
  const title = titled ? tops[0].heading : null;
  const sections = parts
    .map((part) => ({
      heading: title !== null && part === tops[0] ? "" : part.heading,
      body: mine ? unescapeHeadings(part.body.trim()) : part.body.trim(),
    }))
    .filter((section) => section.heading || section.body)
    .slice(0, MAX_SECTIONS)
    .map((section) => ({ heading: section.heading, body: clip(section.body, MAX_SECTION_CHARS) }));
  const purpose = mine ? sections.find((section) => section.heading === "업무 목적") : undefined;
  return { title: purpose?.body.split("\n", 1)[0] || title, sections };
}

function statusOf(raw: string | null | undefined, archived: boolean): AssistantMailStatus {
  const value = (raw ?? "").toLowerCase().replace(/[\s-]+/g, "_");
  const status = ASSISTANT_MAIL_STATUSES.find((candidate) => candidate === value) ?? "pending";
  // 보관 폴더로 옮기면서 상태를 고치지 않은 우편은 아직 하는 일이 아니다.
  return archived && status !== "completed" ? "archived" : status;
}

function sentAtOf(created: string | null | undefined, nameDate: string, birthtime: Date, mtime: Date) {
  if (created && !DATE_ONLY.test(created)) {
    const exact = new Date(created);
    if (!Number.isNaN(exact.getTime())) return { sentAt: exact.toISOString(), sentAtExact: true };
  }
  const day = localMidnight(created && DATE_ONLY.test(created) ? created : nameDate) ?? localMidnight(nameDate) ?? mtime;
  for (const stamp of [birthtime, mtime]) {
    const offset = stamp.getTime() - day.getTime();
    if (offset >= 0 && offset < DAY_MS) return { sentAt: stamp.toISOString(), sentAtExact: true };
  }
  return { sentAt: day.toISOString(), sentAtExact: false };
}

export interface ParseMailInput {
  file: string;
  archived: boolean;
  text: string;
  birthtime: Date;
  mtime: Date;
}

/** 우편 하나. 머리말이 없거나 빠진 값은 파일 이름으로 채우고, 이름이 우편이 아니면 null이다. */
export function parseMail(input: ParseMailInput): AssistantMail | null {
  const name = parseMailName(input.file);
  if (!name) return null;
  const { head: rawHead, body } = splitNote(input.text);
  const head = readHead(rawHead);
  const from = head.get("from")?.toLowerCase() ?? name.from;
  const to = head.get("to")?.toLowerCase() ?? name.to;
  const taskId = head.get("task_id") ?? null;
  const { title, sections } = titleAndSections(body, from === ME);
  // 앱으로 보낸 우편은 묶음 번호가 보낸 시각이다. 파일 시각은 Drive가 옮기면서 달라질 수 있다.
  const group = groupOf({ from, to, taskId });
  return {
    file: input.file,
    archived: input.archived,
    taskId,
    parentTask: head.get("parent_task") ?? null,
    from,
    to,
    status: statusOf(head.get("status"), input.archived),
    priority: head.get("priority") ?? null,
    title: title ?? name.topic,
    ...(group
      ? { sentAt: groupTime(group).toISOString(), sentAtExact: true }
      : sentAtOf(head.get("created"), name.date, input.birthtime, input.mtime)),
    updatedAt: input.mtime.toISOString(),
    sections,
    ...(to === MCW ? { job: { repo: head.get("repo") ?? null, prompt: extractPrompt(body).state } } : {}),
  };
}
