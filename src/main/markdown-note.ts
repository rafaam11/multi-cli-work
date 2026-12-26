import { fenceTracker } from "../shared/markdown-fence";

/** Drive의 마크다운 노트(비서 우편, 시스템 지도)를 읽는 데 함께 쓰는 조각. */

const MAX_LABEL_CHARS = 200;

export function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** 머리말과 본문. 머리말이 없으면 head가 null이다. BOM을 떼고 줄 끝을 LF로 맞춘다. */
export function splitNote(text: string): { head: string | null; body: string } {
  const clean = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const match = /^\s*---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(clean);
  return match ? { head: match[1], body: clean.slice(match[0].length) } : { head: null, body: clean };
}

/** `key: value`의 값 하나. 따옴표와 주석을 떼고, 비었거나 null이면 null이다. */
export function scalar(raw: string): string | null {
  let value = raw.trim();
  const quoted = /^(["'])(.*)\1\s*(?:#.*)?$/.exec(value);
  if (quoted) value = quoted[2];
  else value = value.replace(/(?:^|\s)#.*$/, "").trim();
  return value === "" || value === "null" || value === "~" ? null : clip(value, MAX_LABEL_CHARS);
}

export interface NotePart {
  /** 제목의 깊이. 첫 제목 앞의 글은 0이다. */
  level: number;
  heading: string;
  body: string;
}

/** 본문을 제목마다 나눈다. 코드 블록 안의 `#`은 제목이 아니다. */
export function splitHeadings(body: string): NotePart[] {
  const parts: NotePart[] = [{ level: 0, heading: "", body: "" }];
  const track = fenceTracker();
  for (const line of body.split("\n")) {
    const heading = track(line) === "text" ? /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (heading) parts.push({ level: heading[1].length, heading: clip(heading[2], MAX_LABEL_CHARS), body: "" });
    else parts[parts.length - 1].body += `${line}\n`;
  }
  return parts;
}
