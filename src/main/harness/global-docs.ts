import { MARKDOWN_BLOCK_END, MARKDOWN_BLOCK_START, normalizeNewlines, withTrailingNewline } from "./capture/text.js";
import { tildify } from "./capture/exposure.js";

/**
 * 전역 문서(`CLAUDE.md`, `AGENTS.md`)를 PC끼리 맞추는 단위. `<!-- USER:이름:START -->` 블록이 있으면 블록 하나가,
 * 나머지는 제목 하나가 단위다. 같은 단위는 제자리에서 바꾸고 없는 단위는 끝에 붙인다. 이 PC에만 있는 단위와
 * 순서는 건드리지 않으므로, 사용자가 쓴 짝 마커가 깨지지 않는다.
 */
interface DocUnit {
  /** `USER:이름`, `#제목`, 머리말은 "". 옛 harness-manager 마커 줄처럼 옮기지 않는 줄은 null. */
  key: string | null;
  text: string;
}

const USER_START = /^\s*<!--\s*USER:([A-Z0-9_-]+):START\s*-->\s*$/;
/** 로컬 서비스가 스스로 넣고 빼는 블록. 그 서비스가 없는 PC로 퍼지지 않게 비교에서 뺀다. */
const SERVICE_BLOCKS = new Set(["USER:QMD"]);

function parseUnits(markdown: string): DocUnit[] {
  const lines = normalizeNewlines(markdown).split("\n");
  const units: DocUnit[] = [];
  const seen = new Map<string, number>();
  const open = (key: string | null): DocUnit => {
    let unique = key;
    if (key) {
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      if (count > 1) unique = `${key}\u0000${count}`; // 같은 제목이 여러 번 나오면 나온 순서로 짝짓는다.
    }
    const unit = { key: unique, text: "" };
    units.push(unit);
    return unit;
  };
  let current = open("");
  let fenced = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const newline = index < lines.length - 1 ? "\n" : "";
    const block = fenced ? null : USER_START.exec(line);
    if (block) {
      const endPattern = new RegExp(`^\\s*<!--\\s*USER:${block[1]}:END\\s*-->\\s*$`);
      const end = lines.findIndex((candidate, at) => at > index && endPattern.test(candidate));
      if (end > index) {
        open(`USER:${block[1]}`).text = lines.slice(index, end + 1).join("\n") + (end < lines.length - 1 ? "\n" : "");
        index = end;
        current = open(null);
        continue;
      }
    }
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && (line.trim() === MARKDOWN_BLOCK_START || line.trim() === MARKDOWN_BLOCK_END)) {
      open(null).text = line + newline;
      current = open(null);
      continue;
    }
    const heading = fenced ? null : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) current = open(`#${heading[1]}`);
    current.text += line + newline;
  }
  // 블록 뒤의 빈 줄과 제목 없는 글은 이름이 없어 옮기지 않는다. 이어 붙이면 원문 그대로다.
  return units.filter((unit) => unit.text !== "");
}

function movable(unit: DocUnit): unit is DocUnit & { key: string } {
  return unit.key !== null && unit.text.trim() !== "" && !SERVICE_BLOCKS.has(unit.key);
}

function squash(text: string, home: string): string {
  return withHomeImports(text, home).replace(/\s+/g, " ").trim();
}

/** `@<홈>/…` import를 `@~/…`로 바꾼다. 홈 이름이 다른 PC에서도 맞아야 한다. */
function withHomeImports(text: string, home: string): string {
  return normalizeNewlines(text)
    .split("\n")
    .map((line) => line.replace(/^@(\S+)/, (_, target: string) => `@${tildify(target, home)}`))
    .join("\n");
}

/** 다른 PC로 보낼 문서. `reject`가 이유를 돌려주는 단위는 빼고 이름을 알려 준다. */
export function portableDoc(markdown: string, home: string, reject: (text: string) => boolean): { text: string; rejected: string[] } {
  const rejected: string[] = [];
  const units = parseUnits(markdown);
  // 이름이 없어 짝지을 수 없는 글은 조용히 버리지 않고 알린다.
  const isMarker = (text: string) => [MARKDOWN_BLOCK_START, MARKDOWN_BLOCK_END].includes(text.trim());
  if (units.some((unit) => unit.key === null && unit.text.trim() !== "" && !isMarker(unit.text))) rejected.push("(제목 없는 글)");
  const kept = units
    .filter(movable)
    .filter((unit) => {
      if (!reject(unit.text)) return true;
      rejected.push(unitLabel(unit.key));
      return false;
    });
  return { text: withTrailingNewline(kept.map((unit) => withHomeImports(unit.text, home).trimEnd()).join("\n\n")), rejected };
}

export function unitLabel(key: string): string {
  const [name] = key.split("\u0000");
  return name === "" ? "(머리말)" : name!.replace(/^#/, "");
}

/** 템플릿에는 있는데 이 PC 문서에 없거나 다른 단위의 이름. */
export function docDifferences(current: string | null, template: string, home: string): { missing: string[]; changed: string[]; total: number } {
  const have = new Map(parseUnits(current ?? "").filter((unit) => unit.key !== null).map((unit) => [unit.key!, unit.text]));
  const missing: string[] = [];
  const changed: string[] = [];
  const wanted = parseUnits(template).filter(movable);
  for (const unit of wanted) {
    const mine = have.get(unit.key);
    if (mine === undefined) missing.push(unitLabel(unit.key));
    else if (squash(mine, home) !== squash(unit.text, home)) changed.push(unitLabel(unit.key));
  }
  return { missing, changed, total: wanted.length };
}

/** 템플릿 단위를 이 PC 문서에 맞춘 결과. 바꿀 것이 없으면 원문을 한 글자도 바꾸지 않는다. */
export function applyDoc(current: string | null, template: string, home: string): string {
  const { missing, changed } = docDifferences(current, template, home);
  if (current !== null && missing.length + changed.length === 0) return current;
  const units = parseUnits(current ?? "");
  const appended: string[] = [];
  let preamble: string | null = null;
  for (const wanted of parseUnits(template).filter(movable)) {
    const mine = units.find((unit) => unit.key === wanted.key);
    if (mine) {
      if (squash(mine.text, home) === squash(wanted.text, home)) continue;
      const trailing = /\s*$/.exec(mine.text)![0];
      mine.text = wanted.text.trimEnd() + (trailing || "\n");
    } else if (wanted.key === "") preamble = wanted.text.trimEnd();
    else appended.push(wanted.text.trimEnd());
  }
  const body = units.map((unit) => unit.text).join("").trimEnd();
  const result = [preamble, body, ...appended].filter(Boolean).join("\n\n");
  const text = withTrailingNewline(result);
  return current?.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text;
}
