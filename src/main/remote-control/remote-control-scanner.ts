import type { RemoteControlState } from "../../shared/remote-control-types";

/** 상태를 다시 읽을 때 보는 출력 꼬리. 서버 화면은 몇 줄뿐이라 이 정도면 마지막 화면이 다 들어온다. */
const TAIL_LIMIT = 16_384;
const MESSAGE_LIMIT = 200;

export interface RemoteControlScan {
  state: Exclude<RemoteControlState, "stopped">;
  url: string | null;
  message: string | null;
}

export interface RemoteControlScanner {
  /** 새 출력 조각을 읽고, 상태·주소·문구 중 하나라도 바뀌었으면 새 판정을 돌려준다. */
  scan(chunk: string): RemoteControlScan | null;
  current(): RemoteControlScan;
}

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

/**
 * 터미널 출력을 읽을 수 있는 글자로 바꾼다. ConPTY는 연속된 공백을 커서 이동(`CSI n C`)으로 줄여 보내고
 * 화면을 다시 그릴 때 줄을 커서 위치(`CSI r;c H`)로 옮기므로, 둘은 지우지 않고 공백·줄바꿈으로 바꾼다.
 */
export function plainTerminalText(raw: string): string {
  return raw
    .replace(new RegExp(`${ESC}\\][\\s\\S]*?(?:${BEL}|${ESC}\\\\)`, "g"), "")
    .replace(new RegExp(`${ESC}\\[[0-9;?]*C`, "g"), " ")
    .replace(new RegExp(`${ESC}\\[[0-9;?]*[HfEF]`, "g"), "\n")
    .replace(new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g"), "")
    .replace(new RegExp(`${ESC}[()][0-9A-Za-z]`, "g"), "")
    .replace(new RegExp(`${ESC}[@-Z\\\\-_]`, "g"), "")
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

/** 문구 속 공백은 공백이 몇 개든(ConPTY가 줄였든) 맞도록 `\s*`로 푼다. */
function phrase(text: string, flags = "gi"): RegExp {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s*");
  return new RegExp(escaped, flags);
}

/** 서버가 답을 기다리는 질문. CLI 2.1.346 도움말·공식 문서의 문구. */
const PROMPT_PATTERNS: RegExp[] = [
  /Trust\s[^\n]{0,400}?\?\s*\[y\/N\]/gi,
  phrase("Trust this directory?"),
  phrase("Enable Remote Control? (y/n)"),
  phrase("Spawn mode for this project:"),
];

/** 서버가 시작하지 못했거나 멈췄다는 문구. 문서의 문제 해결 절과 CLI 문자열에서 골랐다. */
const ERROR_PATTERNS: RegExp[] = [
  /(?:^|\n)\s*Error:[^\n]*/g,
  phrase("You must be logged in to use Remote Control"),
  phrase("Workspace not trusted"),
  phrase("is already running in this directory"),
  phrase("is already served by a terminal"),
  phrase("Remote Control did not start"),
  phrase("Remote Control is disabled"),
  phrase("requires a full-scope login token"),
  phrase("too old for Remote Control"),
  phrase("Remote Control is only available with claude.ai subscriptions"),
];

/**
 * 서버가 떠서 연결을 받는다는 신호. 접속 주소가 가장 확실하고, 연결 줄(`·✔︎· Connected · 폴더 · 브랜치`)과
 * 수용량 줄(`Capacity: 1/32`)도 본다. CLI 2.1.346은 `Spawn mode: …` 줄을 같은 폴더 중복 검사보다 먼저 찍으므로
 * 그 줄은 켜짐 신호가 아니다(곧바로 오류로 끝날 수 있다).
 */
const URL_PATTERN = /https:\/\/claude\.ai\/code[/?][^\s"'<>`)\]]+/g;
const ON_PATTERNS: RegExp[] = [URL_PATTERN, /(?<![A-Za-z])Connected\s*·/g, /Capacity:\s*\d+\s*\/\s*\d+/g];

interface Found {
  index: number;
  end: number;
  text: string;
}

function lastMatch(text: string, patterns: RegExp[]): Found | null {
  let best: Found | null = null;
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const index = match.index ?? 0;
      if (!best || index >= best.index) best = { index, end: index + match[0].length, text: match[0] };
    }
  }
  return best;
}

/** `after` 뒤에서 처음 나온 문구. 오류는 여러 줄로 찍히고 첫 줄(`Error: …`)이 원인을 말한다. */
function firstMatchAfter(text: string, patterns: RegExp[], after: number): Found | null {
  let best: Found | null = null;
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const index = match.index ?? 0;
      if (index <= after) continue;
      if (!best || index < best.index) best = { index, end: index + match[0].length, text: match[0] };
      break;
    }
  }
  return best;
}

/** 찾은 문구가 들어 있는 줄 전체. 오류는 앞뒤 맥락이 있어야 무엇을 할지 보인다. */
function lineAround(text: string, found: Found): string {
  const start = text.lastIndexOf("\n", found.index) + 1;
  const newline = text.indexOf("\n", found.end);
  const line = text.slice(start, newline === -1 ? undefined : newline).replace(/\s+/g, " ").trim();
  return line.length > MESSAGE_LIMIT ? `${line.slice(0, MESSAGE_LIMIT - 1)}…` : line;
}

/**
 * `claude remote-control` 출력에서 서버 상태를 읽는다. 서버 화면은 같은 자리를 계속 다시 그리므로
 * 조각마다 세지 않고, 꼬리 전체에서 가장 나중에 나온 신호(질문·오류·켜짐)를 지금 상태로 본다.
 * 질문에 답하고 서버가 뜨면 켜짐 신호가 질문보다 뒤에 나오므로 저절로 켜짐으로 넘어간다.
 * 한 번 켜진 뒤에는 질문 신호를 보지 않는다. 창 크기가 바뀌면 ConPTY가 이미 답한 질문까지 화면 전체를
 * 다시 그리는데, 그 조각이 연결 줄보다 먼저 도착하면 잠깐 "입력 필요"로 보이기 때문이다. 오류는 그대로 본다.
 */
export function createRemoteControlScanner(): RemoteControlScanner {
  let tail = "";
  let state: RemoteControlScan = { state: "starting", url: null, message: null };
  let wasOn = false;

  const read = (): RemoteControlScan => {
    const text = plainTerminalText(tail);
    const prompt = wasOn ? null : lastMatch(text, PROMPT_PATTERNS);
    const error = lastMatch(text, ERROR_PATTERNS);
    const on = lastMatch(text, ON_PATTERNS);
    const urls = [...text.matchAll(URL_PATTERN)];
    const url = urls.length > 0 ? (urls[urls.length - 1]?.[0] ?? null) : state.url;
    const latest = [
      prompt ? { kind: "needs-input" as const, found: prompt } : null,
      error ? { kind: "error" as const, found: error } : null,
      on ? { kind: "on" as const, found: on } : null,
    ]
      .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null)
      .sort((a, b) => b.found.index - a.found.index)[0];
    if (!latest) return { state: state.state, url, message: state.message };
    if (latest.kind === "on") return { state: "on", url, message: null };
    if (latest.kind === "error") {
      const before = Math.max(prompt?.index ?? -1, on?.index ?? -1);
      const first = firstMatchAfter(text, ERROR_PATTERNS, before) ?? latest.found;
      return { state: "error", url: null, message: lineAround(text, first) };
    }
    return { state: latest.kind, url, message: lineAround(text, latest.found) };
  };

  return {
    scan(chunk) {
      if (chunk.length === 0) return null;
      tail = (tail + chunk).slice(-TAIL_LIMIT);
      const next = read();
      if (next.state === "on") wasOn = true;
      if (next.state === state.state && next.url === state.url && next.message === state.message) return null;
      state = next;
      return next;
    },
    current: () => state,
  };
}
