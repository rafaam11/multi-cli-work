import type { LinearCommentSummary, LinearIssueSummary, LinearProjectContext } from "../../shared/linear-types";

const LINEAR_API = "https://api.linear.app/graphql";
const LINEAR_TIMEOUT_MS = 15_000;
/** 프로젝트 하나에서 받는 열린 이슈 상한. 흐름 보기는 이 수에 닿으면 `50+`로 보인다. */
export const LINEAR_ISSUE_LIMIT = 50;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface LinearClientOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
}

export type LinearFetchResult =
  | { kind: "ok"; context: LinearProjectContext }
  | { kind: "no-project" }
  | { kind: "unauthorized" }
  | { kind: "rate-limited" }
  | { kind: "rejected" }
  | { kind: "network-error" };

export type LinearFailureKind = Exclude<LinearFetchResult["kind"], "ok">;

const FAILURE_MESSAGES: Record<LinearFailureKind, string> = {
  unauthorized: "Linear API 키가 거부됐습니다",
  "rate-limited": "Linear 요청 한도에 걸렸습니다. 잠시 후 다시 시도하세요",
  "network-error": "Linear에 연결할 수 없습니다",
  rejected: "Linear가 조회를 거부했습니다(쿼리 오류)",
  "no-project": "이 PRJ의 Linear 프로젝트를 찾지 못했습니다",
};

export function linearFailureMessage(kind: LinearFailureKind): string {
  return FAILURE_MESSAGES[kind];
}

const VIEWER_QUERY = "query { viewer { id } }";

/**
 * 1단계: 프로젝트 목록. Linear 프로젝트는 PRJ마다 하나가 아니라 큰 단위 몇 개이고, 프로젝트 본문(content) 첫 줄의
 * `projectKey: PRJ-0017, PRJ-0013`이 어느 PRJ를 담는지 말한다(역할 감사, 2026-11-23 실측). Linear의 프로젝트 필터에는
 * 본문 조건이 없어서 목록을 받아 앱에서 고른다 — 50 × 속성 몇 개라 복잡도는 100점 안쪽이다.
 */
const DIRECTORY_QUERY = `query ProjectDirectory {
  projects(first: 50) { nodes { id name url description content } }
}`;

/**
 * 2단계: 고른 프로젝트의 열린 이슈와 댓글(설계 §4.3). 프로젝트 업데이트는 읽지 않는다 — 프로젝트 상태는 Notion 프로젝트
 * DB가 정본이다(역할 감사 A4). Linear는 연결 필드를 `first`(기본 50)로 곱해 복잡도를 세고 10,000점을 넘으면 거부한다 —
 * 모든 연결에 `first`를 단다(대략 50 × 17 ≈ 900점).
 */
const ISSUES_QUERY = `query ProjectIssues($id: String!) {
  project(id: $id) {
    name
    url
    issues(first: ${LINEAR_ISSUE_LIMIT}, filter: { state: { type: { nin: ["completed", "canceled"] } } }) {
      nodes {
        identifier title dueDate priority
        state { name type }
        labels(first: 10) { nodes { name } }
        comments(first: 3) { nodes { body createdAt } }
      }
    }
  }
}`;

type SendResult =
  | { kind: "ok"; data: unknown }
  | { kind: "unauthorized" }
  | { kind: "rate-limited" }
  | { kind: "rejected" }
  | { kind: "network-error" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorCodes(body: unknown): string[] {
  if (!isRecord(body) || !Array.isArray(body.errors)) return [];
  return body.errors.map((error) =>
    isRecord(error) && isRecord(error.extensions) && typeof error.extensions.code === "string" ? error.extensions.code : "",
  );
}

async function send(key: string, query: string, variables: Record<string, unknown>, options: LinearClientOptions): Promise<SendResult> {
  const call = options.fetch ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? LINEAR_TIMEOUT_MS);
  try {
    const response = await call(LINEAR_API, {
      method: "POST",
      // 개인 API 키는 Bearer 없이 그대로 보낸다(Bearer는 OAuth 토큰용).
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403) return { kind: "unauthorized" };
    if (response.status === 429) return { kind: "rate-limited" };
    const body: unknown = await response.json();
    const codes = errorCodes(body);
    if (codes.includes("AUTHENTICATION_ERROR")) return { kind: "unauthorized" };
    if (codes.includes("RATELIMITED")) return { kind: "rate-limited" };
    // 인증·한도 밖의 GraphQL 오류(복잡도 초과·필드 오류)는 연결 문제가 아니다 — 사유를 따로 보여 준다.
    if (codes.length > 0) return { kind: "rejected" };
    if (!response.ok || !isRecord(body)) return { kind: "network-error" };
    return { kind: "ok", data: body.data };
  } catch {
    // 타임아웃(abort)·DNS·오프라인·JSON 아님이 전부 여기로 온다. 원문은 버린다 — 키가 섞일 여지를 없앤다.
    return { kind: "network-error" };
  } finally {
    clearTimeout(timer);
  }
}

/** 설정 화면에서 키를 저장하기 전에 부른다. 실패 사유를 한국어 메시지로 던진다. */
export async function verifyLinearKey(key: string, options: LinearClientOptions = {}): Promise<void> {
  const result = await send(key, VIEWER_QUERY, {}, options);
  if (result.kind === "ok") return;
  throw new Error(linearFailureMessage(result.kind));
}

function nodes(value: unknown): unknown[] {
  return isRecord(value) && Array.isArray(value.nodes) ? value.nodes : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 이름이 정확히 그 키로 시작하고 그 뒤가 공백이거나 끝인 프로젝트만 같은 PRJ다(`PRJ-00170` 배제). */
function isExactKey(name: string, prjKey: string): boolean {
  return /^PRJ-\d{4}(\s|$)/.test(name) && name.slice(0, prjKey.length) === prjKey;
}

/** 글의 **첫 줄**이 `projectKey: A, B`이고 그 목록에 키가 그대로 있는가. 둘째 줄 이후의 언급은 세지 않는다. */
function listsKey(body: string, prjKey: string): boolean {
  const firstLine = body.split(/\r?\n/, 1)[0] ?? "";
  const match = /^\s*projectKey:\s*(.*)$/.exec(firstLine);
  if (!match) return false;
  return match[1].split(",").map((key) => key.trim()).includes(prjKey);
}

/**
 * 본문(content) 첫 줄에 키를 나열한 프로젝트가 먼저, 짧은 설명(description) 첫 줄이 그다음, 이름이 키로 시작하는 옛 방식
 * (`PRJ-0017 세컨드브레인`)이 마지막이다.
 */
function pickProject(projects: unknown[], prjKey: string): Record<string, unknown> | null {
  const candidates = projects.filter(isRecord);
  return (
    candidates.find((project) => listsKey(text(project.content), prjKey)) ??
    candidates.find((project) => listsKey(text(project.description), prjKey)) ??
    candidates.find((project) => isExactKey(text(project.name), prjKey)) ??
    null
  );
}

function toContext(project: Record<string, unknown>): LinearProjectContext {
  const issues: LinearIssueSummary[] = [];
  const comments: LinearCommentSummary[] = [];
  for (const issue of nodes(project.issues)) {
    if (!isRecord(issue)) continue;
    const state = isRecord(issue.state) ? issue.state : {};
    const identifier = text(issue.identifier);
    issues.push({
      identifier,
      title: text(issue.title),
      stateName: text(state.name),
      stateType: text(state.type),
      dueDate: typeof issue.dueDate === "string" ? issue.dueDate : null,
      priority: typeof issue.priority === "number" ? issue.priority : 0,
      labels: nodes(issue.labels).map((label) => (isRecord(label) ? text(label.name) : "")).filter((name) => name.length > 0),
    });
    for (const comment of nodes(issue.comments)) {
      if (isRecord(comment)) comments.push({ issueIdentifier: identifier, body: text(comment.body), createdAt: text(comment.createdAt) });
    }
  }
  comments.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { name: text(project.name), url: text(project.url), issues, comments };
}

export async function fetchLinearProjectContext(
  key: string,
  prjKey: string,
  options: LinearClientOptions = {},
): Promise<LinearFetchResult> {
  const directory = await send(key, DIRECTORY_QUERY, {}, options);
  if (directory.kind !== "ok") return directory;
  const picked = pickProject(isRecord(directory.data) ? nodes(directory.data.projects) : [], prjKey);
  if (!picked || !text(picked.id)) return { kind: "no-project" };
  const detail = await send(key, ISSUES_QUERY, { id: text(picked.id) }, options);
  if (detail.kind !== "ok") return detail;
  const project = isRecord(detail.data) && isRecord(detail.data.project) ? detail.data.project : null;
  return project ? { kind: "ok", context: toContext(project) } : { kind: "no-project" };
}
