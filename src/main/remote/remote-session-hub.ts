import type { TerminalAttachResult, TerminalSessionView } from "../../shared/api-types";
import type { LocalSessionRecord } from "../../shared/handoff-types";
import { DEFAULT_TERMINAL_SIZE, type TerminalEvent, type TerminalStatus } from "../../shared/terminal-types";
import { promptAsTerminalInput, submitTerminalInput } from "../../shared/fan-out";
import { DIALOG_KEY_GAP_MS, planKeys, questionKeys } from "./dialog-keys";
import {
  parseRemoteClientMessage,
  REMOTE_CLOSE,
  REMOTE_MIN_PROTOCOL_VERSION,
  REMOTE_PROTOCOL_VERSION,
  type DesktopPresence,
  type RemoteCatalog,
  type RemoteClientMessage,
  type RemoteMirror,
  type RemoteServerMessage,
  type RemoteSessionSummary,
  type RemoteDeviceRole,
  type RemoteAnswerResult,
  type RemotePending,
  type RemoteShelf,
  type RemoteTurn,
  type RemoteTurnPreview,
  type ShellRelease,
  clipText,
  REMOTE_ANSWER_CAPABILITY,
  REMOTE_CONTROL_CAPABILITY,
  REMOTE_MARK_SEEN_CAPABILITY,
  REMOTE_PENDING_CAPABILITY,
  REMOTE_TURN_PREVIEW_MAX,
  REMOTE_TURNS_CAPABILITY,
} from "../../shared/remote-types";
import type { RemoteDevice } from "./device-store";
import type { SizeState, TerminalSizeArbiter } from "./size-arbiter";
import type { MobileAttentionStore } from "./mobile-attention-store";
import { REMOTE_ASSISTANTS_CAPABILITY, type RemoteSendResult } from "../../shared/remote-assistant-types";
import { REMOTE_FLOW_CAPABILITY } from "../../shared/remote-flow-types";
import type { RemoteAssistantFeed } from "./remote-assistant-feed";
import type { RemoteFlowListener } from "./remote-flow-feed";
import { isHumanTerminalInput } from "../../shared/human-input";
import { CONTROL_REFUSED, VIEW_ONLY_REFUSED } from "../../shared/session-control";
import { viewOfControl, watchControl } from "../session-control/control-events";
import type { SessionControl } from "../session-control/session-control";

/** 흐름 보기 피드(remote-flow-feed.ts). 없으면 호스트는 flow-v1을 알리지 않는다. */
export interface RemoteHubFlowSource {
  subscribe(listener: RemoteFlowListener): () => void;
}

export interface RemoteHubGateway {
  list(): TerminalSessionView[];
  /** 데스크톱의 attachForRenderer와 같되 크기를 넘기지 않는다 — 폰이 붙는다고 PTY 크기가 바뀌면 안 된다. */
  attach(sessionId: string): Promise<TerminalAttachResult>;
  write(sessionId: string, data: string): Promise<void>;
  onEvent(listener: (event: TerminalEvent) => void): () => void;
  projectName(projectId: string): Promise<string | null>;
  projectRootPath?(projectId: string): Promise<string | null>;
  scrollback?(): number;
  /** 워크트리의 브랜치. 목록에서 워크트리 세션을 구별하게 한다. */
  worktreeBranch?(worktreeId: string): Promise<string | null>;
  /** 새 세션을 띄울 수 있는 폴더와 에이전트. */
  catalog(): Promise<RemoteCatalog>;
  /** 호스트 데스크톱의 선택·그리드를 건드리지 않고 시작한다. */
  create(input: { projectId: string; kind: string; cols: number; rows: number }): Promise<TerminalSessionView>;
  resume(input: { sessionId: string; cols: number; rows: number }): Promise<TerminalSessionView>;
  stop(sessionId: string): Promise<void>;
  /** 지울 수 없는 세션(진행 중인 PR 리뷰)이면 이유를 담아 거절한다. */
  remove(sessionId: string): Promise<void>;
  /** 호스트 PC 앞에 사람이 있는지. 상태가 바뀔 때마다 함께 보낸다 — 폰이 알림을 생략할지 정한다. */
  presence?(): DesktopPresence;
  /** 호스트 메인 창의 숨김 선반에 있는 세션들. 선반은 그 창의 렌더러가 갖고, main은 저장된 것을 안다. */
  hiddenSessionIds?(): ReadonlySet<string>;
  /** 숨김 집합이 바뀌었다. 목록을 다시 보낸다. */
  onShelvesChanged?(listener: () => void): () => void;
  /** 메인 창에 그 세션을 다른 선반으로 옮겨 달라고 한다. 창이 없으면 던진다. */
  moveToShelf?(sessionId: string, shelf: RemoteShelf): Promise<void>;
  /** 메인 창이 마지막으로 보낸 테마·세션 이름. 창이 없거나 아직 안 보냈으면 null. */
  mirror?(): RemoteMirror | null;
  /** 미러가 바뀌었다. 붙어 있는 화면에 다시 보낸다. */
  onMirrorChanged?(listener: () => void): () => void;
  /** 빈 이름이면 사용자가 붙인 이름을 지운다. */
  rename?(sessionId: string, name: string): Promise<void>;
  isSessionViewed?(sessionId: string): Promise<boolean>;
  /** 마지막 요청·답(턴 기록). 있으면 호스트는 turns-v1을 알린다. */
  turn?(sessionId: string): RemoteTurn | null;
  /** 승인 대기 중인 요청. 기록이 없으면 null. 있으면 호스트는 pending-v1을 알린다. */
  pending?(sessionId: string, kind: string): RemotePending | null;
  /**
   * 카드 답을 넣은 뒤의 상태로 바로 옮긴다. Claude는 `1`(허용) 뒤 도구가 끝날 때까지, Esc(거절) 뒤에는 아무
   * 훅도 보내지 않아(2026-12-19 실기) 그대로 두면 같은 카드의 버튼이 입력창에 글자를 넣을 수 있다.
   */
  settle?(sessionId: string, status: TerminalStatus): void;
  /** 턴이 끝난 뒤 아무도 입력하지 않아 에이전트의 입력창이 열려 있다. 대화 상자(MCP 양식 등)에서 기다리면 false. */
  promptOpen?(sessionId: string): boolean;
  /** 사람이 이 세션에 쓴 횟수(PC 창, 폰 터미널, 카드 답 모두). 카드가 키를 여럿 넣는 사이 다른 입력이 끼었는지 본다. */
  inputCount?(sessionId: string): number;
  /** 원격 기기에서 읽은 세션을 데스크톱 호스트에서도 읽음 처리한다. */
  markSeen?(sessionId: string): void;
}

export interface RemoteHubDevices {
  verify(token: string): Promise<RemoteDevice | null>;
  touch(deviceId: string): Promise<void>;
}

export interface RemoteConnection {
  send(message: RemoteServerMessage): void;
  close(code: number, reason: string): void;
  /** 소켓에 쌓여 아직 못 보낸 바이트. 없으면 흐름 제어를 하지 않는다. */
  bufferedAmount?(): number;
}

/** 턴 기록이 바뀌었다는 알림을 이만큼 모아 목록을 한 번 보낸다. */
const TURNS_COALESCE_MS = 1_000;
const NO_TURN: RemoteTurn = { prompt: null, reply: null, replyMatchesPrompt: false };

/** 폰이 이만큼 못 받고 밀리면 끊는다 — 다시 붙으면 replay가 화면을 되살린다. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/** 원격에서 만드는 세션의 시작 크기 범위. 화면 어림이 엉뚱해도 쓸 수 있는 터미널이 되게 자른다. */
const CREATE_COLS = { min: 20, max: 400 };
const CREATE_ROWS = { min: 5, max: 200 };

function clamp(value: number, range: { min: number; max: number }): number {
  return Math.min(range.max, Math.max(range.min, value));
}

export interface RemoteClientHandle {
  receive(raw: string): void;
  closed(): void;
}

export interface RemoteHubOptions {
  gateway: RemoteHubGateway;
  devices: RemoteHubDevices;
  sizes: TerminalSizeArbiter;
  hostId(): Promise<string>;
  hostName: string;
  helloTimeoutMs?: number;
  shellLatest?: () => ShellRelease | null;
  attention?: MobileAttentionStore;
  flow?: RemoteHubFlowSource;
  /** 비서 보기(remote-assistant-feed.ts). 없거나 꺼져 있으면 호스트는 assistants-v1을 알리지 않는다. */
  assistants?: Pick<RemoteAssistantFeed, "enabled" | "subscribe" | "send">;
  /** 카드 답(answer). attention과 함께 있어야 answer-v1을 알린다 — 대기 세대로 지나간 답을 거른다. */
  answers?: { sleep?: (ms: number) => Promise<void> };
  /** 세션 제어권. 없으면 control-v1을 알리지 않고 누가 입력하는지 가리지 않는다. */
  control?: Pick<SessionControl, "input" | "allows" | "claim" | "holder" | "onChange">;
  /** 제어하는 기기의 이름. */
  deviceName?(deviceId: string): Promise<string | null>;
}

/**
 * 명령이 요구하는 것. 새 명령을 더하면 여기에도 적어야 컴파일된다.
 * - read: 보기 전용 기기도 한다.
 * - input: 사람의 입력. 비어 있는 제어권을 얻고, 남이 제어 중이면 거절한다.
 * - manage: 남이 제어 중이면 거절하지만 제어권을 얻지는 않는다.
 * - act: 제어권과 상관없다. 보기 전용 기기만 거절한다.
 * - automatic: 화면이 스스로 보내는 것. 보기 전용 기기의 것은 알리지 않고 버린다.
 */
type CommandAccess = "read" | "input" | "manage" | "act" | "automatic";

const COMMAND_ACCESS: Record<RemoteClientMessage["type"], CommandAccess> = {
  hello: "read",
  list: "read",
  attach: "read",
  detach: "read",
  seen: "read",
  "mark-seen": "read",
  catalog: "read",
  turn: "read",
  "flow-subscribe": "read",
  "flow-unsubscribe": "read",
  "assistants-subscribe": "read",
  "assistants-unsubscribe": "read",
  write: "input",
  stop: "manage",
  resume: "manage",
  remove: "manage",
  rename: "manage",
  create: "act",
  shelf: "act",
  "assistants-send": "act",
  "claim-control": "act",
  // 카드 답은 제어권 없이 한다. 글 답(text)만 answer()가 입력처럼 다룬다.
  answer: "act",
  resize: "automatic",
  releaseSize: "automatic",
};

interface AnswerOutcome {
  result: RemoteAnswerResult;
  message?: string;
}

/** 기기와 요청 번호로 기억하는 카드 답의 결과 수. 연결이 끊긴 폰이 다시 보내는 동안이면 충분하다. */
const ANSWER_MEMORY = 200;

interface Client {
  connection: RemoteConnection;
  device: RemoteDevice | null;
  /** 철회·강제 종료된 연결. 소켓이 닫히는 동안 도착한 메시지도 더는 처리하지 않는다. */
  closed: boolean;
  ready: boolean;
  attached: Set<string>;
  /** 떼어 냈지만 크기는 쥔 채로 두는 세션(keepSize). 연결이 닫힐 때 돌려준다. */
  held: Set<string>;
  helloTimer: ReturnType<typeof setTimeout>;
  /** 흐름 보기를 구독 중이면 그 해지 함수. */
  flowUnsubscribe: (() => void) | null;
  /** 비서 보기를 구독 중이면 그 해지 함수. */
  assistantsUnsubscribe: (() => void) | null;
}

export function toSessionSummary(
  view: TerminalSessionView,
  projectName: string | null,
  worktreeBranch: string | null = null,
  hidden = false,
  projectRootPath: string | null = null,
): RemoteSessionSummary {
  return {
    id: view.id,
    projectId: view.projectId,
    projectName,
    kind: view.kind,
    label: view.name ?? view.title ?? view.kind,
    status: view.status,
    updatedAt: view.updatedAt,
    cwd: view.cwd,
    ...(projectRootPath ? { projectRootPath } : {}),
    ...(worktreeBranch ? { worktreeBranch } : {}),
    ...(hidden ? { hidden } : {}),
    ...(view.followUp ? { followUp: view.followUp } : {}),
  };
}

/** 턴 기록(HandoffService)을 원격 모양으로. 본문 없이 끝난 턴(중단)의 답은 없는 것으로 본다. */
export function toRemoteTurn(
  record: Pick<LocalSessionRecord, "lastPrompt" | "lastReply" | "replyMatchesPrompt"> | null,
): RemoteTurn | null {
  if (!record) return null;
  const { lastPrompt, lastReply } = record;
  return {
    prompt: lastPrompt ? { text: lastPrompt.text, at: lastPrompt.at, truncated: lastPrompt.truncated } : null,
    reply: lastReply?.text ? { text: lastReply.text, at: lastReply.at, truncated: lastReply.truncated } : null,
    replyMatchesPrompt: record.replyMatchesPrompt,
  };
}

/** 목록에 싣는 앞부분. 요청도 답도 없으면 싣지 않는다. */
function preview(turn: RemoteTurn | null): RemoteTurnPreview | null {
  if (!turn || (!turn.prompt && !turn.reply)) return null;
  return {
    ...(turn.prompt ? { prompt: clipText(turn.prompt.text, REMOTE_TURN_PREVIEW_MAX), promptAt: turn.prompt.at } : {}),
    ...(turn.reply ? { reply: clipText(turn.reply.text, REMOTE_TURN_PREVIEW_MAX), replyAt: turn.reply.at } : {}),
    replyMatchesPrompt: turn.replyMatchesPrompt,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 모바일 연결 하나하나의 프로토콜을 소켓과 떼어 둔 곳. 서버(remote-server.ts)는 바이트를 옮기고,
 * 여기는 인증·세션 붙기·입력·크기만 다룬다. 한 연결의 메시지는 도착 순서대로 하나씩 처리한다.
 */
export class RemoteSessionHub {
  private readonly clients = new Set<Client>();
  private readonly unsubscribes: Array<() => void>;
  private events: Promise<unknown> = Promise.resolve();
  /** 세션마다 마지막으로 보낸 상태. 승인 대기에서 나오는 status에 pending: null을 싣는 데 쓴다. */
  private readonly lastStatus = new Map<string, string>();
  private turnsTimer: ReturnType<typeof setTimeout> | null = null;
  /** `${deviceId} ${requestId}` → 그 카드 답의 결과. 같은 요청이 다시 와도 키는 한 번만 넣는다. */
  private readonly answerResults = new Map<string, Promise<AnswerOutcome>>();
  /** 세션마다 이미 답을 넣은 대기 세대. 한 대기에는 답을 하나만 받는다. */
  private readonly answeredGenerations = new Map<string, number>();

  private ordered<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.events.then(operation);
    this.events = result.catch(() => undefined);
    return result;
  }

  constructor(private readonly options: RemoteHubOptions) {
    this.unsubscribes = [
      options.gateway.onEvent((event) => {
        if (event.type === "data" || !options.attention) { void this.forward(event); return; }
        void this.ordered(async () => { await this.forward(event); }).catch(error => console.error("Mobile attention update failed", error));
      }),
      options.sizes.onChange((sessionId, state) => this.broadcastSize(sessionId, state)),
      // 목록과 같은 줄에서 보내, 먼저 만들던 목록의 옛 제어권이 새 소식을 덮지 않게 한다.
      ...(options.control
        ? [watchControl({
            control: options.control,
            deviceName: this.deviceName,
            send: ({ sessionId, holder }) => void this.ordered(async () => this.broadcast({ type: "control", sessionId, holder })),
          })]
        : []),
      ...(options.gateway.onShelvesChanged ? [options.gateway.onShelvesChanged(() => this.broadcastSessions())] : []),
      ...(options.gateway.onMirrorChanged ? [options.gateway.onMirrorChanged(() => this.broadcastMirror())] : []),
    ];
  }

  open(connection: RemoteConnection): RemoteClientHandle {
    const client: Client = {
      connection,
      device: null,
      closed: false,
      ready: false,
      attached: new Set(),
      held: new Set(),
      helloTimer: setTimeout(
        () => connection.close(REMOTE_CLOSE.retry, "hello timeout"),
        this.options.helloTimeoutMs ?? 10_000,
      ),
      flowUnsubscribe: null,
      assistantsUnsubscribe: null,
    };
    this.clients.add(client);
    let queue = Promise.resolve();
    return {
      receive: (raw) => {
        queue = queue
          .then(() => this.handle(client, raw))
          .catch((error) => {
            if (client.closed) return;
            if (client.device === null) {
              // 인증 전 실패(기기 파일 읽기 등)는 토큰 문제가 아니다 — 다시 시도하게 하고, 내부 문구는 보내지 않는다.
              connection.send({ type: "error", code: "failed", message: "호스트가 잠시 응답하지 못했습니다" });
              connection.close(REMOTE_CLOSE.retry, "host error");
              return;
            }
            connection.send({ type: "error", code: "failed", message: errorText(error) });
          });
      },
      closed: () => {
        queue = queue.then(() => this.drop(client));
      },
    };
  }

  disconnectDevice(deviceId: string): void {
    for (const client of this.clients) {
      if (client.device?.deviceId !== deviceId) continue;
      // 닫힘 핸드셰이크를 기다리는 동안에도 입력이 통하면 안 된다 — 여기서 바로 끊어 둔다.
      client.closed = true;
      client.attached.clear();
      this.stopFlow(client);
      this.stopAssistants(client);
      client.connection.close(REMOTE_CLOSE.revoked, "revoked");
    }
  }

  /** 열려 있는 연결에도 새 역할을 바로 적용한다. */
  setDeviceRole(deviceId: string, role: RemoteDeviceRole): void {
    for (const client of this.clients) {
      if (client.device?.deviceId !== deviceId) continue;
      client.device = { ...client.device, role };
      if (this.options.control && !client.closed) client.connection.send({ type: "role", role });
      // 보기 전용은 크기를 바꿀 수 없으므로 쥐고 있던 크기도 돌려준다.
      if (role === "view") {
        for (const sessionId of [...client.attached, ...client.held]) {
          void this.options.sizes.deviceRelease(deviceId, sessionId).catch(() => undefined);
        }
      }
    }
  }

  /** 턴 기록이나 승인 내용이 바뀌었다. 붙어 있는 화면에 목록을 다시 보낸다(1초 안의 알림은 하나로 모은다). */
  turnsChanged(): void {
    if (this.turnsTimer) return;
    this.turnsTimer = setTimeout(() => {
      this.turnsTimer = null;
      this.broadcastSessions();
    }, TURNS_COALESCE_MS);
  }

  dispose(): void {
    if (this.turnsTimer) clearTimeout(this.turnsTimer);
    this.turnsTimer = null;
    for (const unsubscribe of this.unsubscribes) unsubscribe();
    for (const client of this.clients) {
      clearTimeout(client.helloTimer);
      this.stopFlow(client);
      this.stopAssistants(client);
      client.connection.close(1001, "host shutting down");
    }
    this.clients.clear();
  }

  private async handle(client: Client, raw: string): Promise<void> {
    if (client.closed) return;
    const message = parseRemoteClientMessage(raw);
    if (!message) {
      client.connection.send({ type: "error", code: "bad-message", message: "알 수 없는 메시지입니다" });
      return;
    }
    if (client.device === null) {
      await this.authenticate(client, message);
      return;
    }
    const deviceId = client.device.deviceId;
    if (!this.admits(client, client.device, message)) return;
    switch (message.type) {
      case "hello":
        return;
      case "list":
        await this.ordered(async () => client.connection.send({ type: "sessions", sessions: await this.summaries() }));
        return;
      case "seen":
        if (!this.requireAttached(client, message.sessionId) || !this.options.attention) return;
        await this.ordered(async () => {
          this.requireSession(message.sessionId);
          const attention = await this.options.attention!.seen(message.sessionId, message.generation);
          this.broadcast({ type: "seen", sessionId: message.sessionId, attention });
          this.options.gateway.markSeen?.(message.sessionId);
        });
        return;
      case "mark-seen":
        if (!this.options.attention && !this.options.gateway.markSeen) return;
        await this.ordered(async () => {
          this.requireSession(message.sessionId);
          if (this.options.attention) {
            const generation = message.generation ?? (await this.options.attention.current(message.sessionId)).generation;
            const attention = await this.options.attention.seen(message.sessionId, generation);
            this.broadcast({ type: "seen", sessionId: message.sessionId, attention });
          }
          this.options.gateway.markSeen?.(message.sessionId);
        });
        return;
      case "attach": {
        // 떨어져 있는 동안 지워진 세션. 다시 붙은 화면은 welcome을 받자마자 열어 둔 세션에 attach를 다시
        // 보낸다 — 거절(내부 오류 문구)이 아니라 지워졌다고 알린다. 화면은 지워진 세션과 같은 길로 떠난다.
        if (!this.options.gateway.list().some((session) => session.id === message.sessionId)) {
          client.held.delete(message.sessionId);
          client.connection.send({ type: "removed", sessionId: message.sessionId });
          return;
        }
        // 먼저 붙여 두어야 attach가 도는 동안 나온 출력도 전달된다. 클라이언트가 sequence로 중복을 버린다.
        client.attached.add(message.sessionId);
        client.held.delete(message.sessionId);
        const result = await this.options.gateway.attach(message.sessionId).catch(error => {
          client.attached.delete(message.sessionId);
          throw error;
        });
        const size = this.options.sizes.current(message.sessionId);
        client.connection.send({
          type: "attached",
          sessionId: message.sessionId,
          replay: result.replay,
          sequence: result.sequence,
          cols: size.cols,
          rows: size.rows,
          sizeOwner: size.owner,
          ...(this.options.gateway.scrollback ? { scrollback: this.options.gateway.scrollback() } : {}),
        });
        return;
      }
      case "detach":
        client.attached.delete(message.sessionId);
        if (message.keepSize) {
          client.held.add(message.sessionId);
          return;
        }
        client.held.delete(message.sessionId);
        if (!this.heldElsewhere(client, deviceId, message.sessionId)) {
          await this.options.sizes.deviceRelease(deviceId, message.sessionId);
        }
        return;
      case "write":
        if (this.gone(client, message.sessionId) || !this.requireAttached(client, message.sessionId)) return;
        await this.options.gateway.write(message.sessionId, message.data);
        return;
      case "resize":
        if (this.gone(client, message.sessionId) || !this.requireAttached(client, message.sessionId)) return;
        await this.options.sizes.deviceResize(deviceId, message.sessionId, message.cols, message.rows);
        return;
      case "claim-control":
        if (!this.options.control) throw new Error("이 호스트는 제어권을 지원하지 않습니다");
        if (!this.isRunning(this.requireSession(message.sessionId))) throw new Error("이미 끝난 세션입니다");
        this.options.control.claim(message.sessionId, { kind: "remote", deviceId });
        return;
      case "releaseSize":
        await this.options.sizes.deviceRelease(deviceId, message.sessionId);
        return;
      case "catalog":
        client.connection.send({ type: "catalog", ...(await this.options.gateway.catalog()) });
        return;
      case "create": {
        // 만드는 화면이 어림한 크기로 시작한다(없으면 호스트 기본 크기). 크기는 호스트 것으로 적어
        // 둔다 — 붙은 뒤의 맞춤은 다른 세션과 같은 규칙을 따른다.
        const cols = clamp(message.cols ?? DEFAULT_TERMINAL_SIZE.cols, CREATE_COLS);
        const rows = clamp(message.rows ?? DEFAULT_TERMINAL_SIZE.rows, CREATE_ROWS);
        // 코디네이터가 거절하면(없는 폴더 등) 그 이유가 요청한 화면에 간다.
        const session = await this.options.gateway.create({
          projectId: message.projectId,
          kind: message.kind,
          cols,
          rows,
        });
        this.options.sizes.hostStarted(session.id, cols, rows);
        client.connection.send({ type: "started", sessionId: session.id });
        return;
      }
      case "stop":
        // 두 기기가 같은 세션을 보고 있으면 이미 끝난 세션에 중지가 올 수 있다.
        if (!this.isRunning(this.requireSession(message.sessionId))) throw new Error("이미 끝난 세션입니다");
        await this.options.gateway.stop(message.sessionId);
        return;
      case "resume": {
        // 돌고 있는 세션을 다시 시작하면 같은 대화에 프로세스가 둘 붙는다.
        if (this.isRunning(this.requireSession(message.sessionId))) throw new Error("이미 실행 중인 세션입니다");
        const last = this.options.sizes.current(message.sessionId);
        const cols = last.cols ?? DEFAULT_TERMINAL_SIZE.cols;
        const rows = last.rows ?? DEFAULT_TERMINAL_SIZE.rows;
        await this.options.gateway.resume({ sessionId: message.sessionId, cols, rows });
        if (last.cols === null || last.rows === null) this.options.sizes.hostStarted(message.sessionId, cols, rows);
        client.connection.send({ type: "started", sessionId: message.sessionId });
        return;
      }
      case "remove":
        await this.options.gateway.remove(message.sessionId);
        return;
      case "shelf":
        this.requireSession(message.sessionId);
        if (!this.options.gateway.moveToShelf) throw new Error("이 호스트는 숨기기를 지원하지 않습니다");
        await this.options.gateway.moveToShelf(message.sessionId, message.shelf);
        return;
      case "rename":
        this.requireSession(message.sessionId);
        if (!this.options.gateway.rename) throw new Error("이 호스트는 이름 변경을 지원하지 않습니다");
        await this.options.gateway.rename(message.sessionId, message.name);
        return;
      case "answer": {
        const key = `${deviceId} ${message.requestId}`;
        let outcome = this.answerResults.get(key);
        if (!outcome) {
          outcome = this.answer(deviceId, message);
          this.answerResults.set(key, outcome);
          if (this.answerResults.size > ANSWER_MEMORY) this.answerResults.delete(this.answerResults.keys().next().value!);
        }
        // 기다리지 않는다. 글 답은 Enter 앞에서 잠시 쉬는데, 그동안 이 연결의 다른 입력이 막히면 안 된다.
        void outcome.then(({ result, message: text }) => {
          if (!client.closed) {
            client.connection.send({ type: "answered", requestId: message.requestId, sessionId: message.sessionId, result, ...(text ? { message: text } : {}) });
          }
        });
        return;
      }
      case "turn":
        this.requireSession(message.sessionId);
        client.connection.send({ type: "turn", sessionId: message.sessionId, turn: this.options.gateway.turn?.(message.sessionId) ?? NO_TURN });
        return;
      case "flow-subscribe": {
        const flow = this.options.flow;
        if (!flow) throw new Error("이 호스트는 흐름 보기를 지원하지 않습니다");
        if (client.flowUnsubscribe) return;
        client.flowUnsubscribe = flow.subscribe({
          snapshot: (snapshot) => {
            if (!client.closed) client.connection.send({ type: "flow", flow: snapshot });
          },
          signals: (signals) => {
            if (!client.closed) client.connection.send({ type: "flow-signal", signals });
          },
        });
        return;
      }
      case "flow-unsubscribe":
        this.stopFlow(client);
        return;
      case "assistants-subscribe": {
        // 꺼 둔 동안에도 받는다. 붙어 있는 폰은 꺼진 것을 모르므로, 거절하지 않고 꺼진 목록을 준다.
        const { assistants } = this.options;
        if (!assistants) throw new Error("이 호스트는 비서 보기를 지원하지 않습니다");
        if (client.assistantsUnsubscribe) return;
        client.assistantsUnsubscribe = assistants.subscribe((snapshot) => {
          if (!client.closed) client.connection.send({ type: "assistants", assistants: snapshot });
        });
        return;
      }
      case "assistants-unsubscribe":
        this.stopAssistants(client);
        return;
      case "assistants-send": {
        const { requestId } = message;
        const answer = (result: RemoteSendResult) => {
          if (!client.closed) client.connection.send({ type: "assistants-sent", requestId, result });
        };
        const assistants = this.assistants();
        if (!assistants) answer({ ok: false, message: "이 PC에서는 우편을 넣을 수 없습니다." });
        // 기다리지 않는다. 우편함이 느려도 이 연결의 터미널 입력이 뒤에서 막히면 안 된다.
        else void assistants.send(deviceId, requestId, message.run, message.mail).then(answer);
        return;
      }
    }
  }

  /**
   * 카드 답 하나. 판단은 상태 이벤트와 같은 줄(ordered)에서 해서, 폰이 본 대기가 아직 그대로일 때만 넣는다.
   * 허용·거절 키는 그 줄 안에서 넣고 상태를 옮긴다. 글 답은 넣기로 정한 뒤 줄 밖에서 넣는다(Enter 앞 대기).
   */
  private async answer(deviceId: string, message: Extract<RemoteClientMessage, { type: "answer" }>): Promise<AnswerOutcome> {
    const { sessionId, generation, action } = message;
    const decision = await this.ordered(async (): Promise<AnswerOutcome | "text" | { keys: string[] }> => {
      const session = this.options.gateway.list().find((candidate) => candidate.id === sessionId);
      if (!session || !this.isRunning(session)) return { result: "stale" };
      const current = await this.options.attention!.current(sessionId);
      if (current.generation !== generation || this.answeredGenerations.get(sessionId) === generation) return { result: "stale" };
      if (action === "text") {
        // awaiting-input도 대화 상자일 수 있다 — 글과 Enter가 그 양식을 채워 내지 않게, 입력창이 열렸을 때만 넣는다.
        if (session.status !== "awaiting-input" || !this.options.gateway.promptOpen?.(sessionId)) return { result: "stale" };
        // 세대를 쓰기 전에 본다. 거절된 답은 제어권을 가져온 뒤 다시 보낼 수 있어야 한다.
        if (this.options.control && !this.options.control.input(sessionId, { kind: "remote", deviceId })) {
          return { result: "failed", message: CONTROL_REFUSED };
        }
        this.answeredGenerations.set(sessionId, generation);
        return "text";
      }
      if (session.status !== "awaiting-approval") return { result: "stale" };
      // 같은 대기 세대 안에서도 승인 창은 바뀌거나(새 요청) 터미널에서 이미 답해졌을 수 있다(요청이 지워짐).
      // 카드가 보여 준 요청 번호가 지금 요청과 같을 때만 키를 넣는다.
      const pending = this.options.gateway.pending?.(sessionId, session.kind) ?? null;
      if (!pending || pending.id === undefined || pending.id !== message.pendingId) return { result: "stale" };
      const dialog = pending.kind ?? "permission";
      if (action === "choose" || action === "plan") {
        // 선택형 질문·계획 승인은 고른 답을 그 창의 키로 바꿔 넣는다. 답의 종류가 창과 같아야 한다.
        if (dialog !== (action === "choose" ? "question" : "plan") || !pending.answerable) return { result: "unsupported" };
        const keys = action === "choose" ? questionKeys(pending.questions ?? [], message.choices ?? []) : planKeys(message.choice!, message.text);
        if (!keys) return { result: "unsupported", message: "답이 질문과 맞지 않습니다" };
        this.answeredGenerations.set(sessionId, generation);
        return { keys };
      }
      // 허용·거절의 1·Esc는 권한 창에서만 그 뜻이다. 질문 창의 1은 첫 번째 선택지다.
      if (dialog !== "permission" || !pending.answerable) return { result: "unsupported" };
      this.answeredGenerations.set(sessionId, generation);
      try {
        await this.options.gateway.write(sessionId, action === "approve" ? "1" : "\x1b");
      } catch (error) {
        this.answeredGenerations.delete(sessionId);
        return { result: "failed", message: errorText(error) };
      }
      this.options.gateway.settle?.(sessionId, action === "approve" ? "working" : "awaiting-input");
      return { result: "sent" };
    }).catch((error): AnswerOutcome => ({ result: "failed", message: errorText(error) }));
    if (typeof decision === "object" && "keys" in decision) return this.typeKeys(sessionId, decision.keys, generation);
    if (decision !== "text") return decision;
    try {
      await submitTerminalInput(
        (data) => this.options.gateway.write(sessionId, data),
        promptAsTerminalInput(message.text!),
        this.options.answers?.sleep,
      );
      return { result: "sent" };
    } catch (error) {
      this.answeredGenerations.delete(sessionId);
      return { result: "failed", message: errorText(error) };
    }
  }

  /**
   * 질문·계획 창에 키를 하나씩, 사이를 두고 넣는다(한꺼번에 쓰면 Claude가 붙여넣기로 받는다). 첫 키부터
   * 실패하면 아무것도 안 들어갔으니 다시 받을 수 있게 두고, 그 뒤 실패면 일부가 들어갔으니 이 대기에는 다시
   * 넣지 않는다. 다 넣으면 Claude가 이어서 일하므로 작업 중으로 옮긴다. 키 사이마다 세션이 그대로인지, 창이
   * 바뀌지 않았는지, 다른 입력이 끼지 않았는지 다시 보고, 아니면 남은 키를 넣지 않는다.
   */
  private async typeKeys(sessionId: string, keys: string[], generation: number): Promise<AnswerOutcome> {
    const sleep = this.options.answers?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const typedBefore = this.options.gateway.inputCount?.(sessionId);
    for (const [index, key] of keys.entries()) {
      if (index > 0) {
        await sleep(DIALOG_KEY_GAP_MS);
        const reason = await this.keysInterrupted(sessionId, generation, typedBefore, index);
        if (reason) return { result: "failed", message: `일부만 들어갔을 수 있습니다: ${reason}` };
      }
      try {
        await this.options.gateway.write(sessionId, key);
      } catch (error) {
        if (index === 0) {
          this.answeredGenerations.delete(sessionId);
          return { result: "failed", message: errorText(error) };
        }
        return { result: "failed", message: `일부만 들어갔을 수 있습니다: ${errorText(error)}` };
      }
    }
    this.options.gateway.settle?.(sessionId, "working");
    return { result: "sent" };
  }

  /** 키를 넣는 사이에 생긴 일. 없으면 null. `written`은 이 답이 지금까지 넣은 키 수다. */
  private async keysInterrupted(sessionId: string, generation: number, typedBefore: number | undefined, written: number): Promise<string | null> {
    const session = this.options.gateway.list().find((candidate) => candidate.id === sessionId);
    if (!session || !this.isRunning(session)) return "세션이 끝났습니다";
    if ((await this.options.attention!.current(sessionId)).generation !== generation) return "창이 그사이 바뀌었습니다";
    const typed = this.options.gateway.inputCount?.(sessionId);
    if (typedBefore !== undefined && typed !== undefined && typed - typedBefore > written) return "다른 입력이 끼어들었습니다";
    return null;
  }

  /** 이 기기가 지금 이 명령을 해도 되는지. 안 되면 이유를 보내고(자동으로 온 것은 말없이) false. */
  private admits(client: Client, device: RemoteDevice, message: RemoteClientMessage): boolean {
    const access = message.type === "write" && !isHumanTerminalInput(message.data) ? "automatic" : COMMAND_ACCESS[message.type];
    if (access === "read") return true;
    if (device.role === "view") {
      if (access !== "automatic") client.connection.send({ type: "error", code: "failed", message: VIEW_ONLY_REFUSED });
      return false;
    }
    const { control } = this.options;
    if (!control || (access !== "input" && access !== "manage") || !("sessionId" in message)) return true;
    const { sessionId } = message;
    // 붙지 않은 세션의 입력은 아래에서 거절한다. 여기서 제어권을 얻으면 안 된다.
    if (access === "input" && !client.attached.has(sessionId)) return true;
    const by = { kind: "remote", deviceId: device.deviceId } as const;
    const session = this.options.gateway.list().find((candidate) => candidate.id === sessionId);
    const takes = access === "input" && session !== undefined && this.isRunning(session);
    if (takes ? control.input(sessionId, by) : control.allows(sessionId, by)) return true;
    // 입력은 화면의 띠가 이유를 보여 준다. 메뉴로 한 일은 왜 안 됐는지 알려야 한다.
    client.connection.send({ type: "error", code: access === "input" ? "controlled" : "failed", message: CONTROL_REFUSED });
    return false;
  }

  /** 목록의 한 세션에 싣는 제어권자. */
  private async controlOf(sessionId: string): Promise<Pick<RemoteSessionSummary, "control">> {
    const { control } = this.options;
    if (!control) return {};
    return { control: (await viewOfControl(sessionId, control.holder(sessionId), this.deviceName)).holder };
  }

  private readonly deviceName = async (deviceId: string): Promise<string | null> => (await this.options.deviceName?.(deviceId)) ?? null;

  private stopFlow(client: Client): void {
    const unsubscribe = client.flowUnsubscribe;
    client.flowUnsubscribe = null;
    unsubscribe?.();
  }

  private stopAssistants(client: Client): void {
    const unsubscribe = client.assistantsUnsubscribe;
    client.assistantsUnsubscribe = null;
    unsubscribe?.();
  }

  private assistants(): RemoteHubOptions["assistants"] {
    return this.options.assistants?.enabled() ? this.options.assistants : undefined;
  }

  private requireSession(sessionId: string): TerminalSessionView {
    const session = this.options.gateway.list().find((candidate) => candidate.id === sessionId);
    if (!session) throw new Error("세션을 찾을 수 없습니다");
    return session;
  }

  private isRunning(session: TerminalSessionView): boolean {
    return session.pid !== null && session.status !== "exited" && session.status !== "error";
  }

  private async authenticate(client: Client, message: RemoteClientMessage): Promise<void> {
    if (message.type !== "hello") {
      client.connection.close(REMOTE_CLOSE.unauthorized, "hello required");
      return;
    }
    if (message.protocolVersion < REMOTE_MIN_PROTOCOL_VERSION || message.protocolVersion > REMOTE_PROTOCOL_VERSION) {
      client.connection.send({ type: "error", code: "protocol", message: "앱 버전이 호스트와 맞지 않습니다" });
      client.connection.close(REMOTE_CLOSE.protocol, "protocol mismatch");
      return;
    }
    const device = await this.options.devices.verify(message.token);
    if (!device) {
      client.connection.send({ type: "error", code: "unauthorized", message: "등록되지 않은 기기입니다" });
      client.connection.close(REMOTE_CLOSE.unauthorized, "unauthorized");
      return;
    }
    clearTimeout(client.helloTimer);
    client.device = device;
    void this.options.devices.touch(device.deviceId).catch(() => undefined);
    client.connection.send({
      type: "welcome",
      hostId: await this.options.hostId(),
      hostName: this.options.hostName,
      deviceId: device.deviceId,
      protocolVersion: REMOTE_PROTOCOL_VERSION,
      shellLatest: this.options.shellLatest?.() ?? null,
      ...(this.capabilities().length > 0 ? { capabilities: this.capabilities() } : {}),
      // hostId를 기다리는 사이 바뀌었을 수 있어 연결에 적힌 역할을 읽는다.
      ...(this.options.control ? { role: client.device.role } : {}),
    });
    await this.ordered(async () => {
      const sessions = await this.summaries();
      if (client.closed) return;
      client.connection.send({ type: "sessions", sessions });
      client.ready = true;
    });
    if (!client.closed && this.options.gateway.mirror) client.connection.send({ type: "mirror", mirror: this.options.gateway.mirror() });
  }

  /**
   * 지워진 세션에 늦게 온 입력·크기. 그 세션을 보던 화면이 떠나며 보내는 포커스 보고 같은 것이라, 화면은 곧
   * 다른 세션으로 옮겨 간다 — 버리고 거절로 알리지 않는다(떼어 내기와 같은 규칙).
   */
  private gone(client: Client, sessionId: string): boolean {
    return !client.attached.has(sessionId) && !this.options.gateway.list().some((session) => session.id === sessionId);
  }

  private requireAttached(client: Client, sessionId: string): boolean {
    if (client.attached.has(sessionId)) return true;
    client.connection.send({ type: "error", code: "not-attached", message: "세션에 먼저 연결하세요" });
    return false;
  }

  private capabilities(): string[] {
    return [
      ...(this.options.attention ? ["session-seen-v1"] : []),
      ...(this.options.attention || this.options.gateway.markSeen ? [REMOTE_MARK_SEEN_CAPABILITY] : []),
      ...(this.options.flow ? [REMOTE_FLOW_CAPABILITY] : []),
      ...(this.assistants() ? [REMOTE_ASSISTANTS_CAPABILITY] : []),
      ...(this.options.gateway.turn ? [REMOTE_TURNS_CAPABILITY] : []),
      ...(this.options.gateway.pending ? [REMOTE_PENDING_CAPABILITY] : []),
      ...(this.options.answers && this.options.attention ? [REMOTE_ANSWER_CAPABILITY] : []),
      ...(this.options.control ? [REMOTE_CONTROL_CAPABILITY] : []),
    ];
  }

  private async drop(client: Client): Promise<void> {
    clearTimeout(client.helloTimer);
    // 넣는 중이던 우편의 답이 닫힌 연결로 가지 않게 한다.
    client.closed = true;
    this.stopFlow(client);
    this.stopAssistants(client);
    this.clients.delete(client);
    if (!client.device) return;
    const deviceId = client.device.deviceId;
    for (const sessionId of new Set([...client.attached, ...client.held])) {
      // 같은 기기의 새 연결이 이미 그 세션을 쥐고 있으면, 늦게 닫히는 옛 연결이 크기를 돌려주면 안 된다.
      if (this.heldElsewhere(client, deviceId, sessionId)) continue;
      await this.options.sizes.deviceRelease(deviceId, sessionId).catch(() => undefined);
    }
  }

  private heldElsewhere(client: Client, deviceId: string, sessionId: string): boolean {
    for (const other of this.clients) {
      if (other === client || other.closed || other.device?.deviceId !== deviceId) continue;
      if (other.attached.has(sessionId) || other.held.has(sessionId)) return true;
    }
    return false;
  }

  private async summaries(): Promise<RemoteSessionSummary[]> {
    const views = this.options.gateway.list();
    const names = new Map<string, string | null>();
    const roots = new Map<string, string | null>();
    for (const projectId of new Set(views.map((view) => view.projectId))) {
      if (projectId !== null) {
        names.set(projectId, await this.options.gateway.projectName(projectId));
        roots.set(projectId, await this.options.gateway.projectRootPath?.(projectId) ?? null);
      }
    }
    const branches = new Map<string, string | null>();
    for (const worktreeId of new Set(views.map((view) => view.worktreeId))) {
      if (worktreeId) branches.set(worktreeId, await this.worktreeBranch(worktreeId));
    }
    const hidden = this.options.gateway.hiddenSessionIds?.() ?? new Set<string>();
    return Promise.all(views.map(async (view) => ({
      ...toSessionSummary(
        view,
        view.projectId === null ? null : names.get(view.projectId) ?? null,
        view.worktreeId ? branches.get(view.worktreeId) ?? null : null,
        hidden.has(view.id),
        view.projectId ? roots.get(view.projectId) ?? null : null,
      ),
      ...this.extras(view),
      ...(this.options.attention ? { attention: await this.options.attention.observe(view.id, view.status, await this.options.gateway.isSessionViewed?.(view.id) ?? false) } : {}),
      ...(await this.controlOf(view.id)),
    })));
  }

  /** 목록의 한 세션에 더하는 마지막 턴과 승인 내용. */
  private extras(view: Pick<TerminalSessionView, "id" | "kind" | "status">): Pick<RemoteSessionSummary, "turn" | "pending"> {
    const turn = this.options.gateway.turn ? preview(this.options.gateway.turn(view.id)) : null;
    const pending = view.status === "awaiting-approval" ? this.pendingOf(view.id, view.kind) : null;
    return { ...(turn ? { turn } : {}), ...(pending ? { pending } : {}) };
  }

  /** 기록이 없어도 승인 대기는 알린다 — 카드는 그때 터미널로만 답하게 한다. */
  private pendingOf(sessionId: string, kind: string): RemotePending | null {
    if (!this.options.gateway.pending) return null;
    return this.options.gateway.pending(sessionId, kind) ?? { tool: null, summary: null, answerable: false };
  }

  /** status에 싣는 pending: 승인 대기로 들어가면 내용, 나오면(또는 앞 상태를 모르면) null, 그 밖에는 없음. */
  private statusPending(sessionId: string, status: string): { pending?: RemotePending | null } {
    const previous = this.lastStatus.get(sessionId);
    this.lastStatus.set(sessionId, status);
    if (!this.options.gateway.pending) return {};
    if (status === "awaiting-approval") {
      const kind = this.options.gateway.list().find((session) => session.id === sessionId)?.kind ?? "";
      return { pending: this.pendingOf(sessionId, kind) };
    }
    return previous === undefined || previous === "awaiting-approval" ? { pending: null } : {};
  }

  /** 목록 전체가 바뀌는 변화(선반 이동)를 붙어 있는 모든 화면에 알린다. */
  private broadcastSessions(): void {
    if (this.authenticated().length === 0) return;
    void this.ordered(() => this.summaries())
      .then((sessions) => this.broadcast({ type: "sessions", sessions }))
      .catch(() => undefined);
  }

  private broadcastMirror(): void {
    if (!this.options.gateway.mirror) return;
    this.broadcast({ type: "mirror", mirror: this.options.gateway.mirror() });
  }

  private async worktreeBranch(worktreeId: string | null | undefined): Promise<string | null> {
    if (!worktreeId || !this.options.gateway.worktreeBranch) return null;
    return this.options.gateway.worktreeBranch(worktreeId).catch(() => null);
  }

  private authenticated(): Client[] {
    return [...this.clients].filter((client) => client.device !== null && client.ready && !client.closed);
  }

  private forward(event: TerminalEvent): void | Promise<void> {
    switch (event.type) {
      case "data":
        for (const client of this.authenticated()) {
          if (!client.attached.has(event.sessionId)) continue;
          if ((client.connection.bufferedAmount?.() ?? 0) > MAX_BUFFERED_BYTES) {
            client.closed = true;
            client.attached.clear();
            client.connection.close(REMOTE_CLOSE.retry, "slow consumer");
            continue;
          }
          client.connection.send({ type: "data", sessionId: event.sessionId, data: event.data, sequence: event.sequence });
        }
        return;
      case "status": {
        const presence = this.options.gateway.presence?.();
        const pending = this.statusPending(event.sessionId, event.status);
        if (this.options.attention) return (async () => {
          const viewed = await this.options.gateway.isSessionViewed?.(event.sessionId) ?? false;
          const attention = await this.options.attention!.observe(event.sessionId, event.status, viewed);
          this.broadcast({ type: "status", sessionId: event.sessionId, status: event.status, attention, ...(presence ? { presence } : {}), ...pending });
        })();
        this.broadcast({ type: "status", sessionId: event.sessionId, status: event.status, ...(presence ? { presence } : {}), ...pending });
        return;
      }
      case "title":
        this.broadcast({ type: "title", sessionId: event.sessionId, title: event.title });
        return;
      case "exit":
        this.broadcast({ type: "exit", sessionId: event.sessionId, exitCode: event.exitCode });
        return;
      case "removed":
        for (const client of this.clients) client.attached.delete(event.sessionId);
        this.options.sizes.forget(event.sessionId);
        this.lastStatus.delete(event.sessionId);
        this.answeredGenerations.delete(event.sessionId);
        this.broadcast({ type: "removed", sessionId: event.sessionId });
        return this.options.attention?.remove(event.sessionId);
      case "created":
      case "workspace": {
        const projectId = event.session.projectId;
        return Promise.all([
          projectId === null ? Promise.resolve(null) : this.options.gateway.projectName(projectId),
          this.worktreeBranch(event.session.worktreeId),
          projectId === null ? Promise.resolve(null) : this.options.gateway.projectRootPath?.(projectId) ?? Promise.resolve(null),
        ])
          .then(async ([name, branch, root]) => {
            const attention = this.options.attention ? await this.options.attention.observe(event.session.id, event.session.status, await this.options.gateway.isSessionViewed?.(event.session.id) ?? false) : undefined;
            this.broadcast({ type: event.type, session: { ...toSessionSummary(event.session, name, branch, this.options.gateway.hiddenSessionIds?.().has(event.session.id) ?? false, root), ...this.extras(event.session), ...(attention ? { attention } : {}), ...(await this.controlOf(event.session.id)) } });
          });
      }
      case "follow-up":
      case "renamed":
        // 목록의 이름은 summaries가 만든다 — 한 세션만 고치는 메시지가 따로 없으니 목록을 다시 보낸다.
        this.broadcastSessions();
        return;
      default:
        return;
    }
  }

  private broadcast(message: RemoteServerMessage): void {
    for (const client of this.authenticated()) client.connection.send(message);
  }

  /** Queue at the actual PC-view signal, before any later waits can enter the clock. */
  desktopViewed(sessionId?: string | null): Promise<void> {
    if (!this.options.attention) return Promise.resolve();
    return this.ordered(async () => {
      const ids = sessionId ? [sessionId] : this.options.gateway.list().map(session => session.id);
      for (const id of ids) {
        const observed = await this.options.attention!.current(id);
        if (observed.seenThrough >= observed.generation || !await this.options.gateway.isSessionViewed?.(id)) continue;
        const attention = await this.options.attention!.seen(id, observed.generation);
        this.broadcast({ type: "seen", sessionId: id, attention });
      }
    });
  }

  private broadcastSize(sessionId: string, state: SizeState): void {
    if (state.cols === null || state.rows === null) return;
    for (const client of this.authenticated()) {
      if (client.attached.has(sessionId)) {
        client.connection.send({ type: "size", sessionId, cols: state.cols, rows: state.rows, sizeOwner: state.owner });
      }
    }
  }
}
