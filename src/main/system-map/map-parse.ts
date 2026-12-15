import { SYSTEM_KINDS, type SystemNode } from "../../shared/system-map-types";
import { clip, scalar, splitHeadings, splitNote } from "../markdown-note";

/** 화면에 싣는 절. 나머지는 노트를 열어서 본다. */
const SHOWN_SECTIONS = ["목표", "역할", "하지 않는 일", "열린 질문"];
const MAX_SECTION_CHARS = 4_000;
const LINK = /\[\[([^\]|\\]+)(?:\\?\|([^\]]*))?\]\]/g;

const noteName = (target: string): string => target.split("#")[0].split("/").pop()!.trim();

/** `reads: ["[[systems/x|X]]"]`처럼 한 줄이거나, 아래 줄에 `- `로 이어지는 값. */
function readHead(head: string): Map<string, string> {
  const values = new Map<string, string>();
  let key: string | null = null;
  for (const line of head.split("\n")) {
    const pair = /^([A-Za-z_][\w-]*)\s*:(.*)$/.exec(line);
    if (pair) {
      key = pair[1].toLowerCase();
      values.set(key, pair[2]);
    } else if (key) values.set(key, `${values.get(key)}\n${line}`);
  }
  return values;
}

const linksIn = (value: string | undefined): string[] => [...new Set([...(value ?? "").matchAll(LINK)].map((match) => noteName(match[1])))];

function phaseOf(status: string): SystemNode["phase"] {
  if (status.startsWith("계획")) return "planned";
  return /^(?:중지|보관|폐기|종료)/.test(status) ? "stopped" : "active";
}

/** 링크와 강조 표시를 글자로 바꾼다. 확인을 마친 근거 표기는 빼고, 계획과 추정은 사실이 아니라는 뜻이라 남긴다. */
function plainText(markdown: string): string {
  return markdown
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("|"))
    .join("\n")
    .replace(LINK, (_match, target: string, label?: string) => label ?? noteName(target))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/,?[ \t]*\[(?:사실|사용자 확인|결정)[^\]]*\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 노트 하나. 서비스, 에이전트, 기기를 적은 노트가 아니면 null이다. */
export function parseSystemNote(file: string, text: string): SystemNode | null {
  const { head: rawHead, body } = splitNote(text);
  if (!rawHead) return null;
  const head = readHead(rawHead);
  const value = (key: string) => scalar(head.get(key) ?? "");
  if (value("note_type") !== "system" || !["reads", "writes", "runs"].some((key) => head.has(key))) return null;
  const id = file.replace(/\.md$/i, "");
  const status = value("status") ?? "";
  const parts = splitHeadings(body);
  return {
    id,
    title: value("title") ?? id,
    kind: SYSTEM_KINDS.find((kind) => kind === value("kind")) ?? "infra",
    status,
    phase: phaseOf(status),
    owner: value("owner"),
    updated: value("updated"),
    reads: linksIn(head.get("reads")),
    writes: linksIn(head.get("writes")),
    runs: linksIn(head.get("runs")),
    sections: SHOWN_SECTIONS.flatMap((heading) => {
      const part = parts.find((candidate) => candidate.heading === heading);
      const shown = part ? clip(plainText(part.body), MAX_SECTION_CHARS) : "";
      return shown ? [{ heading, body: shown }] : [];
    }),
  };
}
