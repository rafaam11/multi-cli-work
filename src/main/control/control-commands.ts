import { BROWSER_COMMAND_PREFIX, handleBrowserCommand, type BrowserCommandTarget } from "../browser/browser-commands";
import type { CreateTerminalInput, TerminalSessionView } from "../../shared/api-types";
import type {
  SessionIndicators,
  SessionProgress,
  StatusChip,
  StatusChipColor,
  TerminalEvent,
  TerminalStatus,
} from "../../shared/terminal-types";
import { stripSizeMarkers } from "../../shared/terminal-replay";
import type { BoardService } from "../board/board-service";
import { sessionLabel, type DeliveryQueue, type DeliveryRecord } from "./delivery-queue";
import { spawnWithFirstPrompt } from "./spawn-first-prompt";
import type { PeerCard, PeerScope } from "../bus/peer-directory";
import { sessionOfTopic } from "../bus/session-topics";
import { isTopicName, isTopicPattern, type TopicBus } from "../bus/topic-bus";
import { renderSampleValue, type TopicSubscriptions } from "../bus/topic-subscriptions";

/**
 * The jk-coding-cli commands, expressed against a narrow gateway so they can be tested without
 * a coordinator. Token verification lives in the pipe server; everything here assumes the caller
 * already proved it runs inside an app-spawned session.
 */

const TERMINAL_STATUSES: readonly TerminalStatus[] = [
  "starting",
  "working",
  "awaiting-input",
  "awaiting-approval",
  "idle",
  "exited",
  "error",
];

const DEFAULT_WAIT_SECONDS = 120;
const MAX_WAIT_SECONDS = 1800;
const DEFAULT_READ_LINES = 100;
const MAX_READ_LINES = 2000;
const MAX_SESSION_NAME = 60;
/** Same default the renderer starts sessions at; the pane resizes it on first view. */
const SPAWN_COLS = 80;
const SPAWN_ROWS = 24;

export interface ControlRequest {
  token?: unknown;
  callerSessionId?: unknown;
  command?: unknown;
  args?: unknown;
}

export type ControlResponse = { ok: true; result: unknown } | { ok: false; error: string };

export interface ControlCommandContext {
  sessions(): TerminalSessionView[];
  /** Where every `send` goes: it waits for the target to be free before typing anything. */
  delivery: Pick<DeliveryQueue, "enqueue" | "held" | "drop" | "waitFor">;
  /** The folder's team board — every send is written there as well. */
  board: Pick<BoardService, "recordDirect" | "post" | "list">;
  /** The session's current scrollback — the coordinator's side-effect-free attach replay. */
  readReplay(sessionId: string): Promise<string>;
  /** Must not steal the user's selection: the runtime passes updateSelection false through. */
  create(input: CreateTerminalInput): Promise<TerminalSessionView>;
  onEvent(listener: (event: TerminalEvent) => void): () => void;
  projectName(projectId: string): Promise<string | null>;
  /** The pane header's progress and chips — what `status` and `progress` change. */
  indicators(sessionId: string): SessionIndicators;
  setChip(sessionId: string, chip: StatusChip): void;
  clearChips(sessionId: string, key?: string): void;
  setProgress(sessionId: string, progress: SessionProgress | null): void;
  /** The in-app browser the `browser-*` commands drive. Absent where the app has none (tests). */
  browser?: BrowserCommandTarget;
  /** The session bus: who does what, who waits on whom, and the topics. Absent in tests without it. */
  peers?: PeerControl;
}

/** What the commands need of the session bus (`src/main/bus`). */
export interface PeerControl {
  /** The `general.peerAwareness` setting. */
  enabled(): boolean;
  /** Every live agent session's card and the scope it is seen in. */
  cards(): Promise<Array<{ card: PeerCard; scope: PeerScope | null }>>;
  /** The caller handed work to a peer with this delivery: tell it when that peer's turn ends. */
  watch(subscriber: string, record: DeliveryRecord): void;
  watchDelivery(subscriber: string, deliveryId: string): void;
  /** A session sent to another itself — an answer the automatic notice would only repeat. */
  noteDirectSend(from: string, to: string): void;
  /** Ids of the sessions this one waits on. */
  waitingOn(sessionId: string): string[];
  /** Files this session and a peer are both editing, as of the last digest refresh. */
  overlaps(sessionId: string): Array<{ path: string; with: string }>;
  /** The scope a session — agent or shell — is seen in; null for one outside every folder. */
  scopeKeyOf(sessionId: string): Promise<string | null>;
  bus: Pick<TopicBus, "publish" | "last" | "forget" | "subscribe">;
  subscriptions: Pick<TopicSubscriptions, "subscribe" | "unsubscribe" | "list">;
}

class ControlCommandError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new ControlCommandError(`${label}이(가) 필요합니다.`);
  return value;
}

function canReadInput(session: TerminalSessionView): boolean {
  return session.pid !== null && session.status !== "exited" && session.status !== "error";
}

function requireSession(context: ControlCommandContext, sessionId: string): TerminalSessionView {
  const session = context.sessions().find((candidate) => candidate.id === sessionId);
  if (!session) throw new ControlCommandError(`알 수 없는 세션: ${sessionId} (jk-coding-cli list로 확인하세요)`);
  return session;
}

async function list(args: Record<string, unknown>, context: ControlCommandContext) {
  const projectFilter = args.projectId === undefined ? null : requireString(args.projectId, "projectId");
  const sessions = context
    .sessions()
    .filter((session) => projectFilter === null || session.projectId === projectFilter);
  const names = new Map<string, string | null>();
  for (const session of sessions) {
    if (session.projectId !== null && !names.has(session.projectId)) {
      names.set(session.projectId, await context.projectName(session.projectId));
    }
  }
  // What each session was last asked to do, and whose answer it waits for — so one call tells an
  // agent what its peers are busy with.
  const cards = new Map<string, PeerCard>();
  if (context.peers?.enabled()) {
    for (const { card } of await context.peers.cards().catch(() => [])) cards.set(card.sessionId, card);
  }
  return {
    sessions: sessions.map((session) => {
      const card = cards.get(session.id);
      const waitingOn = context.peers?.enabled() ? context.peers.waitingOn(session.id) : [];
      const overlaps = context.peers?.enabled() ? context.peers.overlaps(session.id) : [];
      return {
        id: session.id,
        kind: session.kind,
        status: session.status,
        projectId: session.projectId,
        projectName: session.projectId === null ? null : names.get(session.projectId) ?? null,
        ...(session.worktreeId !== undefined ? { worktreeId: session.worktreeId } : {}),
        name: session.name,
        title: session.title,
        cwd: session.cwd,
        ...(card?.doing ? { doing: card.doing, since: card.since } : {}),
        ...(waitingOn.length > 0 ? { waitingOn } : {}),
        ...(overlaps.length > 0 ? { overlaps: overlaps.map((overlap) => ({ path: overlap.path, with: overlap.with })) } : {}),
      };
    }),
  };
}

function optionalFlag(value: unknown, label: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new ControlCommandError(`${label}은(는) true/false입니다.`);
  return value;
}

/** `notify: false` opts a hand-over out of the "your peer finished" notice. */
function wantsNotice(args: Record<string, unknown>): boolean {
  if (args.notify === undefined) return true;
  if (typeof args.notify !== "boolean") throw new ControlCommandError("notify은(는) true/false입니다.");
  return args.notify;
}

function deliveryResult(record: DeliveryRecord) {
  return { sessionId: record.to, id: record.id, outcome: record.state, reason: record.reason };
}

/** The board is a record of the send, not part of it: a failed board write never fails the send. */
async function onBoard(context: ControlCommandContext, record: DeliveryRecord, note?: string): Promise<void> {
  await context.board.recordDirect(record, note).catch((error) => console.error("Failed to put a send on the board", error));
}

/** The folder a board command means: the one named, or the caller's own. */
function boardProject(args: Record<string, unknown>, callerSessionId: string | null, context: ControlCommandContext): string {
  if (args.projectId !== undefined) return requireString(args.projectId, "projectId");
  const caller = callerSessionId === null ? undefined : context.sessions().find((session) => session.id === callerSessionId);
  if (!caller?.projectId) throw new ControlCommandError("앱 세션 밖에서는 --project <id>로 보드를 지정하세요.");
  return caller.projectId;
}

async function send(args: Record<string, unknown>, callerSessionId: string | null, context: ControlCommandContext) {
  const sessionId = requireString(args.sessionId, "sessionId");
  const text = requireString(args.text, "text");
  if (callerSessionId !== null && callerSessionId === sessionId) {
    throw new ControlCommandError("자기 자신에게는 보낼 수 없습니다.");
  }
  const session = requireSession(context, sessionId);
  if (!canReadInput(session)) {
    throw new ControlCommandError(`세션이 입력을 받을 수 없습니다 (status: ${session.status}).`);
  }
  let waitSeconds = 0;
  if (args.waitSeconds !== undefined) {
    if (typeof args.waitSeconds !== "number" || !Number.isFinite(args.waitSeconds) || args.waitSeconds < 0) {
      throw new ControlCommandError("wait는 0 이상의 초여야 합니다.");
    }
    waitSeconds = Math.min(args.waitSeconds, MAX_WAIT_SECONDS);
  }
  let record = await context.delivery.enqueue({
    to: sessionId,
    text,
    from: callerSessionId,
    raw: optionalFlag(args.raw, "raw"),
    urgent: optionalFlag(args.now, "now"),
  });
  await onBoard(context, record);
  if (callerSessionId !== null && context.peers) {
    context.peers.noteDirectSend(callerSessionId, sessionId);
    if (wantsNotice(args)) context.peers.watch(callerSessionId, record);
  }
  if (record.state === "held" && waitSeconds > 0) record = await context.delivery.waitFor(record.id, waitSeconds * 1000);
  return deliveryResult(record);
}

/**
 * One send per live session in scope. The scope must be named — `--all`, `--project`, or the caller's
 * own folder — so a stray broadcast can never reach every session by default.
 */
async function broadcast(args: Record<string, unknown>, callerSessionId: string | null, context: ControlCommandContext) {
  const text = requireString(args.text, "text");
  const all = optionalFlag(args.all, "all");
  const caller = callerSessionId === null ? undefined : context.sessions().find((session) => session.id === callerSessionId);
  const projectId =
    args.projectId !== undefined ? requireString(args.projectId, "projectId") : all ? null : caller?.projectId ?? null;
  if (!all && projectId === null) throw new ControlCommandError("broadcast: --project <id> 또는 --all을 지정하세요.");
  const kind = args.kind === undefined ? null : requireString(args.kind, "kind");
  const targets = context
    .sessions()
    .filter(
      (session) =>
        session.id !== callerSessionId &&
        canReadInput(session) &&
        (projectId === null || session.projectId === projectId) &&
        (kind === null || session.kind === kind),
    );
  const raw = optionalFlag(args.raw, "raw");
  const urgent = optionalFlag(args.now, "now");
  const messages = [];
  for (const target of targets) {
    const record = await context.delivery.enqueue({ to: target.id, text, from: callerSessionId, raw, urgent });
    await onBoard(context, record);
    messages.push(deliveryResult(record));
  }
  return { messages };
}

const DEFAULT_BOARD_LIMIT = 20;
const MAX_BOARD_LIMIT = 200;

async function post(args: Record<string, unknown>, callerSessionId: string | null, context: ControlCommandContext) {
  const projectId = boardProject(args, callerSessionId, context);
  const text = requireString(args.text, "text");
  const to = args.to === undefined ? [] : Array.isArray(args.to) ? args.to : [args.to];
  const mentions = to.flatMap((entry) => requireString(entry, "to").split(",")).map((id) => id.trim()).filter(Boolean);
  const message = await context.board.post({ projectId, text, mentions, from: callerSessionId });
  if (callerSessionId !== null && context.peers) {
    for (const recipient of message.to) {
      context.peers.noteDirectSend(callerSessionId, recipient.sessionId);
      if (recipient.deliveryId) context.peers.watchDelivery(callerSessionId, recipient.deliveryId);
    }
  }
  return { id: message.id, projectId, to: message.to.map((recipient) => recipient.sessionId) };
}

async function board(args: Record<string, unknown>, callerSessionId: string | null, context: ControlCommandContext) {
  const projectId = boardProject(args, callerSessionId, context);
  let limit = DEFAULT_BOARD_LIMIT;
  if (args.limit !== undefined) {
    if (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1) {
      throw new ControlCommandError("limit는 1 이상의 정수여야 합니다.");
    }
    limit = Math.min(args.limit, MAX_BOARD_LIMIT);
  }
  const sinceId = args.sinceId === undefined ? undefined : requireString(args.sinceId, "since");
  const messages = await context.board.list(projectId, { sinceId, limit });
  return {
    projectId,
    messages: messages.map((message) => ({
      id: message.id,
      kind: message.kind,
      from:
        message.author.kind === "session"
          ? { sessionId: message.author.sessionId, name: message.author.name, agent: message.author.agent }
          : message.author.kind,
      to: message.to.map((recipient) => ({ sessionId: recipient.sessionId, name: recipient.name, delivery: recipient.delivery ?? null })),
      text: message.text,
      createdAt: message.createdAt,
    })),
  };
}

function held(args: Record<string, unknown>, context: ControlCommandContext) {
  if (args.drop !== undefined) {
    const dropped = context.delivery.drop(requireString(args.drop, "drop"));
    if (!dropped) throw new ControlCommandError("보류 중인 메시지가 아닙니다 (이미 전달됐거나 없음).");
    return { dropped: deliveryResult(dropped) };
  }
  const sessionId = args.sessionId === undefined ? undefined : requireString(args.sessionId, "sessionId");
  return {
    messages: context.delivery.held(sessionId).map((record) => ({
      ...deliveryResult(record),
      from: record.from,
      text: record.text,
      createdAt: new Date(record.createdAt).toISOString(),
    })),
  };
}

export function cleanSessionName(value: unknown): string {
  const clean = requireString(value, "name").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!clean) throw new ControlCommandError("name이 비어 있습니다.");
  return clean.slice(0, MAX_SESSION_NAME);
}

async function read(args: Record<string, unknown>, context: ControlCommandContext) {
  const sessionId = requireString(args.sessionId, "sessionId");
  requireSession(context, sessionId);
  let lines = DEFAULT_READ_LINES;
  if (args.lines !== undefined) {
    if (typeof args.lines !== "number" || !Number.isInteger(args.lines) || args.lines < 1) {
      throw new ControlCommandError("lines는 1 이상의 정수여야 합니다.");
    }
    lines = Math.min(args.lines, MAX_READ_LINES);
  }
  const replay = stripSizeMarkers(await context.readReplay(sessionId));
  const text = replay.split(/\r?\n/).slice(-lines).join("\n");
  return { sessionId, text };
}

async function wait(args: Record<string, unknown>, context: ControlCommandContext) {
  const sessionId = requireString(args.sessionId, "sessionId");
  let target: TerminalStatus = "awaiting-input";
  if (args.status !== undefined) {
    const requested = requireString(args.status, "status");
    if (!TERMINAL_STATUSES.includes(requested as TerminalStatus)) {
      throw new ControlCommandError(`알 수 없는 상태: ${requested} (가능: ${TERMINAL_STATUSES.join(", ")})`);
    }
    target = requested as TerminalStatus;
  }
  let timeoutSeconds = DEFAULT_WAIT_SECONDS;
  if (args.timeoutSeconds !== undefined) {
    if (typeof args.timeoutSeconds !== "number" || !Number.isFinite(args.timeoutSeconds) || args.timeoutSeconds <= 0) {
      throw new ControlCommandError("timeout은 양수(초)여야 합니다.");
    }
    timeoutSeconds = Math.min(args.timeoutSeconds, MAX_WAIT_SECONDS);
  }
  // A session that terminates ends the wait too — the caller reads the status it actually reached
  // instead of hanging on a state that can no longer happen.
  const settles = (status: TerminalStatus): boolean =>
    status === target || status === "exited" || status === "error";
  const current = requireSession(context, sessionId);
  if (settles(current.status)) return { sessionId, status: current.status };
  const status = await new Promise<TerminalStatus>((resolve, reject) => {
    let unsubscribe: () => void = () => undefined;
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new ControlCommandError(`시간 초과(${timeoutSeconds}초): 세션이 ${target} 상태가 되지 않았습니다.`));
    }, timeoutSeconds * 1000);
    timer.unref?.();
    unsubscribe = context.onEvent((event) => {
      if (!("sessionId" in event) || event.sessionId !== sessionId) return;
      const reached = event.type === "exit" ? "exited" : event.type === "status" ? event.status : null;
      if (reached === null || !settles(reached)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(reached);
    });
  });
  return { sessionId, status };
}

async function spawn(args: Record<string, unknown>, callerSessionId: string | null, context: ControlCommandContext) {
  const prompt = args.prompt === undefined ? null : requireString(args.prompt, "prompt");
  const input: CreateTerminalInput = {
    projectId: requireString(args.projectId, "projectId"),
    kind: requireString(args.kind, "agent"),
    ...(args.worktreeId !== undefined ? { worktreeId: requireString(args.worktreeId, "worktreeId") } : {}),
    ...(args.name !== undefined ? { name: cleanSessionName(args.name) } : {}),
    cols: SPAWN_COLS,
    rows: SPAWN_ROWS,
  };
  const notice = wantsNotice(args);
  const { session, delivery } = await spawnWithFirstPrompt(context, input, prompt, callerSessionId);
  if (delivery && callerSessionId !== null && notice) context.peers?.watch(callerSessionId, delivery);
  return {
    sessionId: session.id,
    projectId: session.projectId,
    kind: session.kind,
    ...(delivery ? { promptId: delivery.id } : {}),
  };
}

const MAX_CHIPS = 8;
const MAX_CHIP_TEXT = 40;
const CHIP_KEY = /^[A-Za-z0-9._-]{1,24}$/;
const CHIP_COLORS: readonly StatusChipColor[] = ["green", "amber", "red", "blue", "gray"];
const PROGRESS_STATES: readonly SessionProgress["state"][] = ["normal", "indeterminate", "error", "warning"];

/** `--session`, or the session the command runs in; it must still be running. */
function indicatorTarget(args: Record<string, unknown>, caller: string | null, context: ControlCommandContext): string {
  const sessionId = args.sessionId === undefined ? caller : requireString(args.sessionId, "sessionId");
  if (!sessionId) throw new ControlCommandError("앱 세션 밖에서는 --session <id>로 대상을 지정하세요.");
  const session = requireSession(context, sessionId);
  if (!canReadInput(session)) throw new ControlCommandError(`세션이 실행 중이 아닙니다: ${session.id} (${session.status})`);
  return session.id;
}

function status(args: Record<string, unknown>, caller: string | null, context: ControlCommandContext) {
  const sessionId = indicatorTarget(args, caller, context);
  if (args.action === "clear") {
    const key = args.key === undefined ? undefined : requireString(args.key, "key");
    context.clearChips(sessionId, key);
    return { sessionId };
  }
  if (args.action !== "set") throw new ControlCommandError("status: set 또는 clear를 지정하세요.");
  const key = requireString(args.key, "key");
  if (!CHIP_KEY.test(key)) throw new ControlCommandError("key는 영문·숫자·._- 로 24자까지입니다.");
  // Control characters would let a chip smuggle escape sequences into the header's text.
  const clean = requireString(args.text, "텍스트").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!clean) throw new ControlCommandError("텍스트가 비어 있습니다.");
  const text = clean.length > MAX_CHIP_TEXT ? `${clean.slice(0, MAX_CHIP_TEXT - 1)}…` : clean;
  const color = args.color === undefined ? "blue" : args.color;
  if (!CHIP_COLORS.includes(color as StatusChipColor)) {
    throw new ControlCommandError(`색은 ${CHIP_COLORS.join(", ")} 중 하나입니다.`);
  }
  const chips = context.indicators(sessionId).chips;
  if (chips.length >= MAX_CHIPS && !chips.some((chip) => chip.key === key)) {
    throw new ControlCommandError(`칩은 세션마다 ${MAX_CHIPS}개까지입니다. jk status clear로 정리하세요.`);
  }
  context.setChip(sessionId, { key, text, color: color as StatusChipColor });
  return { sessionId };
}

function progress(args: Record<string, unknown>, caller: string | null, context: ControlCommandContext) {
  const sessionId = indicatorTarget(args, caller, context);
  if (args.clear === true) {
    context.setProgress(sessionId, null);
    return { sessionId };
  }
  const state = args.state === undefined ? "normal" : args.state;
  if (!PROGRESS_STATES.includes(state as SessionProgress["state"])) {
    throw new ControlCommandError(`상태는 ${PROGRESS_STATES.join(", ")} 중 하나입니다.`);
  }
  let value: number | null = null;
  if (args.value !== undefined && args.value !== null) {
    if (typeof args.value !== "number" || !Number.isInteger(args.value) || args.value < 0 || args.value > 100) {
      throw new ControlCommandError("진행률은 0~100 사이의 정수입니다.");
    }
    value = args.value;
  }
  if (state === "normal" && value === null) throw new ControlCommandError("진행률 값(0~100)이 필요합니다.");
  context.setProgress(sessionId, {
    state: state as SessionProgress["state"],
    value: state === "indeterminate" ? null : value,
  });
  return { sessionId };
}

const MAX_NOTE = 2000;
const MAX_NOTES = 200;
const NOTE_PATTERNS = ["note/*", "note/*/*"];

function requirePeers(context: ControlCommandContext): PeerControl {
  if (!context.peers) throw new ControlCommandError("이 앱에는 세션 버스가 없습니다.");
  if (!context.peers.enabled()) throw new ControlCommandError("설정의 '세션끼리 서로 알리기'가 꺼져 있습니다.");
  return context.peers;
}

function requireCaller(caller: string | null, context: ControlCommandContext): TerminalSessionView {
  if (caller === null) throw new ControlCommandError("앱 세션 안에서만 쓸 수 있습니다.");
  return requireSession(context, caller);
}

/** The ids of the sessions the caller may hear about: those in its own scope. */
async function visibleSessions(peers: PeerControl, caller: string): Promise<Set<string>> {
  const entries = await peers.cards();
  const scope = entries.find((entry) => entry.card.sessionId === caller)?.scope ?? null;
  return new Set(
    scope === null ? [] : entries.filter((entry) => entry.scope?.key === scope.key).map((entry) => entry.card.sessionId),
  );
}

/** `pub`: a note any session can leave for the others — "build is green", "schema changed". */
function pub(args: Record<string, unknown>, caller: string | null, context: ControlCommandContext) {
  const peers = requirePeers(context);
  const session = requireCaller(caller, context);
  const topic = requireString(args.topic, "topic");
  if (!isTopicName(topic) || !/^note\/[^/]+(\/[^/]+)?$/.test(topic)) {
    throw new ControlCommandError("발행은 note/<이름> 또는 note/<이름>/<세부> 토픽에만 할 수 있습니다(영문·숫자·._-).");
  }
  const clean = requireString(args.text, "text").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (!clean) throw new ControlCommandError("text가 비어 있습니다.");
  if (clean.length > MAX_NOTE) throw new ControlCommandError(`노트는 ${MAX_NOTE}자까지입니다.`);
  const sample = peers.bus.publish(topic, { text: clean, from: sessionLabel(session), sessionId: session.id });
  // Notes are remembered, so they are capped: the oldest make room.
  const notes = NOTE_PATTERNS.flatMap((pattern) => peers.bus.last(pattern)).sort((left, right) => left.at - right.at);
  for (const old of notes.slice(0, Math.max(0, notes.length - MAX_NOTES))) peers.bus.forget(old.topic);
  return { topic, at: new Date(sample.at).toISOString() };
}

function sub(args: Record<string, unknown>, caller: string | null, context: ControlCommandContext) {
  const peers = requirePeers(context);
  const session = requireCaller(caller, context);
  const topic = requireString(args.topic, "topic");
  if (!isTopicPattern(topic)) throw new ControlCommandError(`토픽 패턴이 올바르지 않습니다: ${topic}`);
  const once = args.once === undefined ? true : args.once;
  if (typeof once !== "boolean") throw new ControlCommandError("once은(는) true/false입니다.");
  try {
    return peers.subscriptions.subscribe(session.id, topic, once);
  } catch (error) {
    throw new ControlCommandError(error instanceof Error ? error.message : String(error));
  }
}

function unsub(args: Record<string, unknown>, caller: string | null, context: ControlCommandContext) {
  const peers = requirePeers(context);
  const session = requireCaller(caller, context);
  return { removed: peers.subscriptions.unsubscribe(session.id, requireString(args.topic, "topic")) };
}

/** `topics`: the last value of every topic the caller may see, and what it is subscribed to. */
async function topics(args: Record<string, unknown>, caller: string | null, context: ControlCommandContext) {
  const peers = requirePeers(context);
  const session = requireCaller(caller, context);
  const patterns =
    args.topic === undefined ? ["session/*/status", "session/*/turn", "session/*/edits", ...NOTE_PATTERNS] : [requireString(args.topic, "topic")];
  for (const pattern of patterns) {
    if (!isTopicPattern(pattern)) throw new ControlCommandError(`토픽 패턴이 올바르지 않습니다: ${pattern}`);
  }
  const visible = await visibleSessions(peers, session.id);
  const samples = patterns
    .flatMap((pattern) => peers.bus.last(pattern))
    .filter((sample) => {
      const about = sessionOfTopic(sample.topic);
      return about === null || (about !== session.id && visible.has(about));
    })
    .sort((left, right) => left.at - right.at);
  return {
    topics: samples.map((sample) => ({
      topic: sample.topic,
      value: renderSampleValue(sample.value),
      at: new Date(sample.at).toISOString(),
    })),
    subscriptions: peers.subscriptions.list(session.id),
    waitingOn: peers.waitingOn(session.id),
  };
}

const DEFAULT_ECHO_SECONDS = 300;

/**
 * `echo`: waits for the next value on a topic and returns it — the answer goes to the caller's
 * stdout, not into a prompt, so a shell script can wait on a note as well as an agent can.
 */
async function echo(args: Record<string, unknown>, caller: string | null, context: ControlCommandContext) {
  const peers = requirePeers(context);
  const session = requireCaller(caller, context);
  const topic = requireString(args.topic, "topic");
  if (!isTopicPattern(topic)) throw new ControlCommandError(`토픽 패턴이 올바르지 않습니다: ${topic}`);
  let timeoutSeconds = DEFAULT_ECHO_SECONDS;
  if (args.timeoutSeconds !== undefined) {
    if (typeof args.timeoutSeconds !== "number" || !Number.isFinite(args.timeoutSeconds) || args.timeoutSeconds <= 0) {
      throw new ControlCommandError("timeout은 양수(초)여야 합니다.");
    }
    timeoutSeconds = Math.min(args.timeoutSeconds, MAX_WAIT_SECONDS);
  }
  const scope = await peers.scopeKeyOf(session.id);
  // Checked as each sample arrives: the session it is about may not have existed when the wait began.
  const visible = async (about: string): Promise<boolean> =>
    about !== session.id && scope !== null && (await peers.scopeKeyOf(about).catch(() => null)) === scope;
  const sample = await new Promise<{ topic: string; value: unknown; at: number }>((resolve, reject) => {
    let done = false;
    let unsubscribe: () => void = () => undefined;
    const timer = setTimeout(() => {
      done = true;
      unsubscribe();
      reject(new ControlCommandError(`시간 초과(${timeoutSeconds}초): ${topic}에 값이 올라오지 않았습니다.`));
    }, timeoutSeconds * 1000);
    timer.unref?.();
    unsubscribe = peers.bus.subscribe(topic, (received) => {
      const about = sessionOfTopic(received.topic);
      void (about === null ? Promise.resolve(true) : visible(about)).then((ok) => {
        if (!ok || done) return;
        done = true;
        clearTimeout(timer);
        unsubscribe();
        resolve(received);
      });
    });
  });
  return { topic: sample.topic, value: renderSampleValue(sample.value), at: new Date(sample.at).toISOString() };
}

export async function handleControlCommand(
  request: ControlRequest,
  context: ControlCommandContext,
): Promise<ControlResponse> {
  try {
    const command = typeof request.command === "string" ? request.command : "";
    const args = isRecord(request.args) ? request.args : {};
    const caller = typeof request.callerSessionId === "string" ? request.callerSessionId : null;
    if (command.startsWith(BROWSER_COMMAND_PREFIX)) {
      // The caller must be a session this app is running: its browser is found by that id alone.
      const session = caller === null ? null : context.sessions().find((candidate) => candidate.id === caller) ?? null;
      return { ok: true, result: await handleBrowserCommand(command, args, session?.id ?? null, context.browser) };
    }
    switch (command) {
      case "list":
        return { ok: true, result: await list(args, context) };
      case "send":
        return { ok: true, result: await send(args, caller, context) };
      case "broadcast":
        return { ok: true, result: await broadcast(args, caller, context) };
      case "held":
        return { ok: true, result: held(args, context) };
      case "post":
        return { ok: true, result: await post(args, caller, context) };
      case "board":
        return { ok: true, result: await board(args, caller, context) };
      case "read":
        return { ok: true, result: await read(args, context) };
      case "wait":
        return { ok: true, result: await wait(args, context) };
      case "spawn":
        return { ok: true, result: await spawn(args, caller, context) };
      case "status":
        return { ok: true, result: status(args, caller, context) };
      case "progress":
        return { ok: true, result: progress(args, caller, context) };
      case "pub":
        return { ok: true, result: pub(args, caller, context) };
      case "sub":
        return { ok: true, result: sub(args, caller, context) };
      case "unsub":
        return { ok: true, result: unsub(args, caller, context) };
      case "topics":
        return { ok: true, result: await topics(args, caller, context) };
      case "echo":
        return { ok: true, result: await echo(args, caller, context) };
      default:
        throw new ControlCommandError(`알 수 없는 명령: ${command || "(비어 있음)"}`);
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
