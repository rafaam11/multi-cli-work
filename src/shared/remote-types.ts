/**
 * 모바일 컴패니언과 데스크톱 호스트가 주고받는 것. 와이어 메시지(WS)와, 설정 탭이 쓰는 데스크톱
 * API 타입을 한곳에 둔다. 설계: docs/superpowers/specs/2026-09-30-mobile-companion-design.md §5.
 */
import { AGENT_ID_PATTERN } from "./agent-types";
import type { TerminalKind, TerminalStatus } from "./terminal-types";
import type { SessionFollowUp } from "./follow-up";
import type { RemoteAssistantSnapshot, RemoteSendResult } from "./remote-assistant-types";
import type { RemoteFlowSignal, RemoteFlowSnapshot } from "./remote-flow-types";
import type { SessionControlHolder } from "./session-control";

/**
 * 버전 규칙. 호스트가 서빙하는 웹 UI와 호스트는 같은 빌드라 어긋날 일이 없다. 어긋날 수 있는 것은
 * 다른 PC의 main이 유지하는 상태 연결뿐이다(두 PC의 앱 버전이 다를 수 있다). 그래서:
 * - 서버 메시지는 추가만 한다. 클라이언트는 모르는 type을 무시한다.
 * - 호스트는 MIN 이상 CURRENT 이하의 hello를 받는다.
 * - 상태 연결은 언제나 REMOTE_STATUS_PROTOCOL_VERSION으로 hello를 보낸다.
 */
export const REMOTE_PROTOCOL_VERSION = 1;
export const REMOTE_MIN_PROTOCOL_VERSION = 1;
/** 상태 연결이 보내는 버전. 앱이 올라가도 올리지 않는다 — 구버전 호스트에도 붙어야 한다. */
export const REMOTE_STATUS_PROTOCOL_VERSION = 1;

/**
 * WS close 코드. 4401·4403이면 클라이언트는 재연결하지 않고 다시 페어링하게 한다 — 토큰이 확실히
 * 틀렸을 때만 쓴다. 4408은 hello 지연·호스트 쪽 오류·버퍼 초과처럼 "잠시 뒤 다시"인 경우다.
 */
export const REMOTE_CLOSE = { protocol: 4400, unauthorized: 4401, revoked: 4403, retry: 4408 } as const;

/** 크기를 가진 쪽: 데스크톱이거나, 크기를 가져간 기기의 deviceId. */
export type SizeOwner = string;
export const DESKTOP_SIZE_OWNER = "desktop";

/**
 * 호스트 PC 앞에 사람이 있는지(v1.37.0). focused: 앱 창에 포커스가 있고 최근 입력이 있다 · active: PC를
 * 쓰고 있지만 다른 창이다 · away: 자리를 비웠거나 잠겼다. 폰은 focused일 때 알림을 생략한다.
 */
export type DesktopPresence = "focused" | "active" | "away";

/** PC 설치본에 동봉된 셸 APK. 폰은 이 값으로 자기 업데이트 여부를 정한다. */
export interface ShellRelease {
  versionCode: number;
  versionName: string;
  sha256: string;
}

export interface RemoteAttentionState { generation: number; seenThrough: number }

/** 세션 목록에 마지막 요청·답을 싣는다(목록에는 앞부분만, 전문은 turn 요청으로). */
export const REMOTE_TURNS_CAPABILITY = "turns-v1";
/** 승인 대기 세션에 무엇을 승인하는지 싣는다. */
export const REMOTE_PENDING_CAPABILITY = "pending-v1";
/** 붙지 않고 카드에서 허용·거절·글 답을 보낼 수 있다. */
export const REMOTE_ANSWER_CAPABILITY = "answer-v1";
/** 붙지 않고도 읽음 처리를 호스트(PC 포함)와 동기화할 수 있다. */
export const REMOTE_MARK_SEEN_CAPABILITY = "mark-seen-v1";
/** 세션마다 누가 제어하는지 싣고, 제어권을 가져올 수 있다. */
export const REMOTE_CONTROL_CAPABILITY = "control-v1";
export const REMOTE_TURN_PREVIEW_MAX = 300;
export const REMOTE_PENDING_SUMMARY_MAX = 500;
export const REMOTE_ANSWER_TEXT_MAX = 4000;

/** 목록에 싣는 마지막 턴의 앞부분. 본문이 없으면 그 필드가 없다. */
export interface RemoteTurnPreview {
  prompt?: string;
  promptAt?: string;
  reply?: string;
  replyAt?: string;
  replyMatchesPrompt: boolean;
}

/** turn 요청의 답. 기록이 없으면 둘 다 null이다. */
export interface RemoteTurn {
  prompt: { text: string; at: string; truncated: boolean } | null;
  reply: { text: string; at: string; truncated: boolean } | null;
  replyMatchesPrompt: boolean;
}

/** 승인 대기 중인 요청. answerable이 false면 카드에서 허용·거절하지 않고 터미널에서 답한다. */
export interface RemotePending {
  /** 이 PC가 승인 요청마다 매기는 번호. 카드의 허용·거절은 이 번호를 pendingId로 보낸다. 기록이 없으면 없다. */
  id?: number;
  tool: string | null;
  summary: string | null;
  answerable: boolean;
  /** 요약·질문·계획이 상한에서 잘렸다. 잘린 요청은 카드로 답하지 않는다. */
  truncated?: true;
  /** 창의 종류. 없으면 permission(1단계 호스트). question·plan은 카드에서 고른다(choose·plan 답). */
  kind?: "permission" | "question" | "plan";
  /** kind가 question일 때 Claude가 묻는 질문들. 답은 이 순서로 하나씩 보낸다. */
  questions?: RemoteQuestion[];
  /** kind가 plan일 때 승인을 기다리는 계획(마크다운). */
  plan?: string;
}

/** 승인 요약에서 빈칸으로 바꾸는 글자: 제어 문자, 줄 나눔, 글자 순서를 뒤집거나 숨기는 서식 문자. */
export const REMOTE_SUMMARY_HIDDEN = /[\x00-\x1f\x7f-\x9f\u2028\u2029\p{Cf}]/u;

export type RemoteAnswerAction = "approve" | "deny" | "text" | "choose" | "plan";

/** 선택형 질문 창이 카드에 싣는 상한. 넘으면 잘림 표시가 붙고 카드로 답하지 않는다. */
export const REMOTE_QUESTION_LIMITS = { questions: 4, options: 4, question: 300, header: 60, label: 120, description: 300 } as const;
/** 계획 승인 창이 카드에 싣는 계획 본문의 상한. */
export const REMOTE_PLAN_MAX = 12_000;

/** Claude AskUserQuestion의 질문 하나. */
export interface RemoteQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: Array<{ label: string; description: string }>;
}

/** 질문 하나에 대한 카드의 답: 선택지 번호(1부터, 여러 개 고르기면 여럿) 또는 직접 입력한 한 줄. */
export type RemoteChoice = { picks: number[] } | { text: string };

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

/** 상한 안의 질문 구조면 그대로 돌려주고, 아니면 null. */
export function parseRemoteQuestions(value: unknown): RemoteQuestion[] | null {
  const limits = REMOTE_QUESTION_LIMITS;
  if (!Array.isArray(value) || value.length < 1 || value.length > limits.questions) return null;
  const questions: RemoteQuestion[] = [];
  for (const item of value) {
    if (!isRecord(item) || !boundedText(item.question, limits.question) || !boundedText(item.header, limits.header)) return null;
    if (typeof item.multiSelect !== "boolean" || !Array.isArray(item.options)) return null;
    if (item.options.length < 1 || item.options.length > limits.options) return null;
    const options: RemoteQuestion["options"] = [];
    for (const option of item.options) {
      if (!isRecord(option) || !boundedText(option.label, limits.label) || !boundedText(option.description, limits.description)) return null;
      options.push({ label: option.label, description: option.description });
    }
    questions.push({ question: item.question, header: item.header, multiSelect: item.multiSelect, options });
  }
  return questions;
}

/** 입력칸에 넣는 한 줄. 줄바꿈이 있으면 Enter가 먼저 제출되므로 제어 문자는 받지 않는다. */
function lineText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= REMOTE_ANSWER_TEXT_MAX && !/[\x00-\x1f\x7f]/.test(value);
}

function parseChoice(value: unknown): RemoteChoice | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  if (keys[0] === "text") return lineText(value.text) ? { text: value.text } : null;
  if (keys[0] !== "picks" || !Array.isArray(value.picks)) return null;
  const picks = value.picks;
  const max = REMOTE_QUESTION_LIMITS.options;
  if (picks.length < 1 || picks.length > max || new Set(picks).size !== picks.length) return null;
  return picks.every((pick) => Number.isInteger(pick) && pick >= 1 && pick <= max) ? { picks: picks as number[] } : null;
}
/** sent: 키를 넣었다 · stale: 그 대기가 이미 지나갔다 · unsupported: 카드로 답할 수 없는 창 · failed: 넣다가 실패 */
export type RemoteAnswerResult = "sent" | "stale" | "unsupported" | "failed";

/** UTF-16 코드 단위로 자르되 서로게이트 쌍을 쪼개지 않는다. */
export function clipText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const last = text.charCodeAt(limit - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit);
}

export interface RemoteSessionSummary {
  attention?: RemoteAttentionState;
  id: string;
  projectId: string | null;
  projectName: string | null;
  kind: TerminalKind;
  label: string;
  status: TerminalStatus;
  updatedAt: string;
  /** 워크트리에서 도는 세션이면 그 브랜치(v1.38.0 호스트부터). */
  worktreeBranch?: string;
  /** 호스트 메인 창의 숨김 선반에 있는 세션이면 true. 없으면 작업공간 세션이다. */
  hidden?: boolean;
  cwd?: string;
  projectRootPath?: string;
  /** 사용자가 단 "이어서"·"끝" 표시. 없으면 표시가 없다. */
  followUp?: SessionFollowUp;
  /** 마지막 요청·답의 앞부분(turns-v1). 기록이 없으면 없다. */
  turn?: RemoteTurnPreview;
  /** 승인 대기일 때만(pending-v1). */
  pending?: RemotePending;
  /** 지금 제어하는 사람(control-v1). null이면 아무도 제어하지 않는다. */
  control?: SessionControlHolder | null;
}

/** 호스트 메인 창의 두 선반. 세션은 둘 중 하나에만 있다. */
export type RemoteShelf = "active" | "hidden";

/**
 * 호스트 메인 창이 원격 화면에 알려 주는 것. 창이 없으면 null로 온다. 원격 화면은 호스트 그리드를 따라
 * 그리지 않으므로(2026-12-06 재구성) 테마와 이름만 싣는다.
 */
export interface RemoteMirror {
  /** 호스트 창의 테마. 원격 창이 같은 색으로 그린다. v1.53.0 호스트부터 싣는다. */
  theme?: "dark" | "light";
  /** 세션 id → 호스트 사이드바·머리줄이 보이는 이름. 번호 붙은 기본 이름까지 호스트와 같다. */
  labels?: Record<string, string>;
}

/** 세션 이름 길이 상한. 메인 창의 IPC와 같다. */
export const REMOTE_SESSION_NAME_MAX = 120;

export type RemoteClientMessage =
  | { type: "hello"; token: string; protocolVersion: number; mode: "ui" }
  | { type: "list" }
  | { type: "attach"; sessionId: string }
  | { type: "detach"; sessionId: string; keepSize?: true }
  | { type: "seen"; sessionId: string; generation: number }
  | { type: "mark-seen"; sessionId: string; generation?: number }
  | { type: "write"; sessionId: string; data: string }
  | { type: "resize"; sessionId: string; cols: number; rows: number }
  | { type: "releaseSize"; sessionId: string }
  // 다른 곳이 제어 중이어도 바로 넘겨받는다(control-v1).
  | { type: "claim-control"; sessionId: string }
  // 세션 관리. 새 세션의 크기는 만드는 화면이 어림해 보낸다. 없으면 호스트 기본 크기로 띄운다.
  | { type: "catalog" }
  | { type: "create"; projectId: string; kind: TerminalKind; cols?: number; rows?: number }
  | { type: "stop"; sessionId: string }
  | { type: "resume"; sessionId: string }
  | { type: "remove"; sessionId: string }
  // 호스트 메인 창에서 숨기거나 다시 표시한다. 바뀐 목록은 sessions로 다시 온다.
  | { type: "shelf"; sessionId: string; shelf: RemoteShelf }
  // 빈 이름이면 사용자가 붙인 이름을 지운다.
  | { type: "rename"; sessionId: string; name: string }
  // 흐름 보기가 열려 있는 동안만 받는다(capability flow-v1). 구독하면 곧바로 flow 한 장이 온다.
  | { type: "flow-subscribe" }
  | { type: "flow-unsubscribe" }
  // 비서 보기가 열려 있는 동안만 받는다(capability assistants-v1). 구독하면 곧바로 assistants 한 장이 온다.
  | { type: "assistants-subscribe" }
  | { type: "assistants-unsubscribe" }
  // 우편 넣기. 답을 못 받으면 같은 requestId로 다시 보낸다. mail의 속은 비서 원천이 검사한다.
  | { type: "assistants-send"; requestId: string; run: string; mail: unknown }
  // 마지막 요청·답의 전문(turns-v1). 붙지 않아도 된다.
  | { type: "turn"; sessionId: string }
  // 카드에서 보낸 답(answer-v1). generation은 폰이 본 대기의 attention.generation이다. 답을 못 받으면 같은 requestId로 다시 보낸다.
  // 허용·거절은 카드가 보여 준 요청의 번호(pending.id)를 pendingId로 함께 보낸다.
  // 선택형 질문은 choose(choices, 질문 순서대로), 계획 승인은 plan(choice 1·2·3, 3이면 고칠 점 text)으로 답한다.
  | {
      type: "answer";
      sessionId: string;
      generation: number;
      action: RemoteAnswerAction;
      text?: string;
      pendingId?: number;
      choices?: RemoteChoice[];
      choice?: 1 | 2 | 3;
      requestId: string;
    };

/**
 * 새 세션을 어디에 무엇으로 띄울 수 있는지. 숨긴 폴더와 실행 파일이 없는 에이전트는 들어 있지 않다.
 */
export interface RemoteCatalog {
  projects: Array<{ id: string; name: string }>;
  agents: Array<{ id: string; label: string }>;
}

export type RemoteErrorCode = "bad-message" | "protocol" | "unauthorized" | "not-attached" | "failed" | "controlled";

export type RemoteServerMessage =
  | {
      type: "welcome";
      hostId: string;
      hostName: string;
      deviceId: string;
      protocolVersion: number;
      shellLatest: ShellRelease | null;
      capabilities?: string[];
      /** 이 기기의 권한(control-v1). */
      role?: RemoteDeviceRole;
    }
  | { type: "sessions"; sessions: RemoteSessionSummary[] }
  | { type: "control"; sessionId: string; holder: SessionControlHolder | null }
  // 연결 중에 이 기기의 권한이 바뀌었다.
  | { type: "role"; role: RemoteDeviceRole }
  | {
      type: "attached";
      sessionId: string;
      replay: string;
      sequence: number;
      cols: number | null;
      rows: number | null;
      sizeOwner: SizeOwner;
      scrollback?: number;
    }
  | { type: "data"; sessionId: string; data: string; sequence: number }
  /** presence는 v1.37.0 호스트부터 싣는다. 없으면 클라이언트는 away로 본다. */
  /** pending(pending-v1): 승인 대기로 들어가면 그 내용, 승인 대기에서 나오면 null, 그 밖에는 없다. */
  | { type: "status"; sessionId: string; status: TerminalStatus; presence?: DesktopPresence; attention?: RemoteAttentionState; pending?: RemotePending | null }
  | { type: "seen"; sessionId: string; attention: RemoteAttentionState }
  | { type: "title"; sessionId: string; title: string }
  | { type: "exit"; sessionId: string; exitCode: number }
  | { type: "created"; session: RemoteSessionSummary }
  | { type: "workspace"; session: RemoteSessionSummary }
  | { type: "size"; sessionId: string; cols: number; rows: number; sizeOwner: SizeOwner }
  | ({ type: "catalog" } & RemoteCatalog)
  /** create·resume을 보낸 연결에만 간다 — 그 화면이 이 세션을 연다. */
  | { type: "started"; sessionId: string }
  | { type: "removed"; sessionId: string }
  /** 접속 직후와 호스트 화면이 바뀔 때마다. 구버전 호스트는 보내지 않는다. */
  | { type: "mirror"; mirror: RemoteMirror | null }
  /** 흐름 보기 한 장(flow-v1). 구독한 연결에만 간다. */
  | { type: "flow"; flow: RemoteFlowSnapshot }
  /** jk 전달·인계가 일어난 순간(flow-v1). 구독한 연결에만 간다. */
  | { type: "flow-signal"; signals: RemoteFlowSignal[] }
  /** 비서 우편함의 지금 목록(assistants-v1). 구독한 연결에만 간다. */
  | { type: "assistants"; assistants: RemoteAssistantSnapshot }
  /** assistants-send의 결과. 보낸 연결에만 간다. */
  | { type: "assistants-sent"; requestId: string; result: RemoteSendResult }
  /** turn 요청의 답(turns-v1). 요청한 연결에만 간다. */
  | { type: "turn"; sessionId: string; turn: RemoteTurn }
  /** answer의 결과(answer-v1). 보낸 연결에만 간다. */
  | { type: "answered"; requestId: string; sessionId: string; result: RemoteAnswerResult; message?: string }
  | { type: "error"; code: RemoteErrorCode; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** 폰이 만든 번호. 호스트는 기기와 이 번호로 같은 요청을 알아본다. */
const REQUEST_ID_PATTERN = /^[\w-]{8,64}$/;

function dimension(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** 잘못된 입력은 null — 연결 하나의 나쁜 메시지가 서버를 던지게 두지 않는다. */
export function parseRemoteClientMessage(raw: string): RemoteClientMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  switch (value.type) {
    case "hello":
      return text(value.token) && typeof value.protocolVersion === "number" && value.mode === "ui"
        ? { type: "hello", token: value.token, protocolVersion: value.protocolVersion, mode: "ui" }
        : null;
    case "list":
      return { type: "list" };
    case "claim-control":
      return text(value.sessionId) ? { type: "claim-control", sessionId: value.sessionId } : null;
    case "attach":
      return text(value.sessionId) ? { type: "attach", sessionId: value.sessionId } : null;
    case "detach":
      return text(value.sessionId)
        ? { type: "detach", sessionId: value.sessionId, ...(value.keepSize === true ? { keepSize: true as const } : {}) }
        : null;
    case "seen":
      return text(value.sessionId) && typeof value.generation === "number" && Number.isSafeInteger(value.generation) && value.generation >= 0
        ? { type: "seen", sessionId: value.sessionId, generation: value.generation } : null;
    case "mark-seen":
      if (!text(value.sessionId)) return null;
      if (value.generation === undefined) return { type: "mark-seen", sessionId: value.sessionId };
      return typeof value.generation === "number" && Number.isSafeInteger(value.generation) && value.generation >= 0
        ? { type: "mark-seen", sessionId: value.sessionId, generation: value.generation }
        : null;
    case "releaseSize":
      return text(value.sessionId) ? { type: "releaseSize", sessionId: value.sessionId } : null;
    case "catalog":
      return { type: "catalog" };
    case "flow-subscribe":
      return { type: "flow-subscribe" };
    case "flow-unsubscribe":
      return { type: "flow-unsubscribe" };
    case "assistants-subscribe":
      return { type: "assistants-subscribe" };
    case "assistants-unsubscribe":
      return { type: "assistants-unsubscribe" };
    case "assistants-send":
      return typeof value.requestId === "string" && REQUEST_ID_PATTERN.test(value.requestId) && text(value.run) && isRecord(value.mail)
        ? { type: "assistants-send", requestId: value.requestId, run: value.run, mail: value.mail }
        : null;
    case "turn":
      return text(value.sessionId) ? { type: "turn", sessionId: value.sessionId } : null;
    case "answer": {
      const { sessionId, generation, action, requestId } = value;
      if (!text(sessionId) || typeof requestId !== "string" || !REQUEST_ID_PATTERN.test(requestId)) return null;
      if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0) return null;
      if (action === "text") {
        return typeof value.text === "string" && value.text.length > 0 && value.text.length <= REMOTE_ANSWER_TEXT_MAX && value.pendingId === undefined
          ? { type: "answer", sessionId, generation, action, text: value.text, requestId }
          : null;
      }
      const { pendingId } = value;
      if (typeof pendingId !== "number" || !Number.isSafeInteger(pendingId) || pendingId < 0) return null;
      if (action === "approve" || action === "deny") {
        return value.text === undefined && value.choices === undefined && value.choice === undefined
          ? { type: "answer", sessionId, generation, action, pendingId, requestId }
          : null;
      }
      if (action === "choose") {
        if (value.text !== undefined || value.choice !== undefined || !Array.isArray(value.choices)) return null;
        if (value.choices.length < 1 || value.choices.length > REMOTE_QUESTION_LIMITS.questions) return null;
        const choices = value.choices.map(parseChoice);
        return choices.every((choice): choice is RemoteChoice => choice !== null)
          ? { type: "answer", sessionId, generation, action, pendingId, choices, requestId }
          : null;
      }
      if (action === "plan") {
        const { choice } = value;
        if (value.choices !== undefined || (choice !== 1 && choice !== 2 && choice !== 3)) return null;
        if (choice === 3) return lineText(value.text) ? { type: "answer", sessionId, generation, action, pendingId, choice, text: value.text, requestId } : null;
        return value.text === undefined ? { type: "answer", sessionId, generation, action, pendingId, choice, requestId } : null;
      }
      return null;
    }
    case "create":
      if (!text(value.projectId) || typeof value.kind !== "string" || !AGENT_ID_PATTERN.test(value.kind)) return null;
      return {
        type: "create",
        projectId: value.projectId,
        kind: value.kind,
        ...(dimension(value.cols) && dimension(value.rows) ? { cols: value.cols, rows: value.rows } : {}),
      };
    case "stop":
      return text(value.sessionId) ? { type: "stop", sessionId: value.sessionId } : null;
    case "resume":
      return text(value.sessionId) ? { type: "resume", sessionId: value.sessionId } : null;
    case "remove":
      return text(value.sessionId) ? { type: "remove", sessionId: value.sessionId } : null;
    case "shelf":
      return text(value.sessionId) && (value.shelf === "active" || value.shelf === "hidden")
        ? { type: "shelf", sessionId: value.sessionId, shelf: value.shelf }
        : null;
    case "rename":
      return text(value.sessionId) && typeof value.name === "string" && value.name.length <= REMOTE_SESSION_NAME_MAX
        ? { type: "rename", sessionId: value.sessionId, name: value.name }
        : null;
    case "write":
      return text(value.sessionId) && typeof value.data === "string"
        ? { type: "write", sessionId: value.sessionId, data: value.data }
        : null;
    case "resize":
      return text(value.sessionId) && dimension(value.cols) && dimension(value.rows)
        ? { type: "resize", sessionId: value.sessionId, cols: value.cols, rows: value.rows }
        : null;
    default:
      return null;
  }
}

/** 설정 탭이 보는 서버 상태. */
export interface RemoteAccessStatus {
  state: "off" | "listening" | "no-tailscale" | "error";
  /** listening일 때 폰에서 열 주소, 예: http://100.101.102.103:47821/mobile/ */
  url: string | null;
  port: number;
  message: string | null;
}

export interface RemotePairingCode {
  /** 표시용 "ABCD-EFGH". 입력할 때 하이픈과 대소문자는 무시한다. */
  code: string;
  expiresAt: string;
  url: string;
  /** 셸 앱이 스캔하는 QR 내용. */
  pairUri: string;
  /** 처음 설치할 때 폰 브라우저로 여는 주소. */
  installUrl: string;
}

/** 이 기기가 할 수 있는 일. `view`는 보기만 하고 아무것도 바꾸지 못한다. */
export type RemoteDeviceRole = "control" | "view";

export interface RemoteDeviceInfo {
  deviceId: string;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
  role: RemoteDeviceRole;
}

/** POST /pair 성공 응답. */
export interface RemotePairResponse {
  token: string;
  deviceId: string;
  hostId: string;
  hostName: string;
}

/** 이 PC가 클라이언트로서 등록해 둔 다른 PC. 토큰은 main 밖으로 나가지 않는다. */
export interface RemoteHostInfo {
  hostId: string;
  name: string;
  /** "100.x.y.z:47821" */
  address: string;
  notify: boolean;
  /** false면 호스트가 이 기기를 거절했다 — 다시 페어링해야 한다. */
  paired: boolean;
  addedAt: string;
}

/** "PC 추가" 입력: 접속 주소와 코드, 또는 호스트 설정에서 복사한 mcw://pair 링크. */
export type RemoteHostAddInput = { address: string; code: string } | { uri: string };

/** 이 PC의 main이 호스트와 유지하는 상태 연결. off는 링크가 없다는 뜻이다(다시 페어링해야 하는 호스트). */
export type RemoteHostLink = "off" | "connecting" | "open" | "reconnecting" | "incompatible";

/** 렌더러가 보는 호스트: 등록 정보에 지금의 연결 상태와 대기 중인 세션 수를 더한 것. */
export interface RemoteHostView extends RemoteHostInfo {
  link: RemoteHostLink;
  /** 입력·승인을 기다리는 세션 수. 연결이 끊긴 동안은 모르므로 0이다. */
  awaiting: number;
}
