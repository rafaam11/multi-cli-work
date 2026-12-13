import type { BoardMessage } from "./board-types";

/**
 * 흐름 보기 그래프의 노드 id와, 보드 메시지가 그래프 위에서 지나갈 신호. 데스크톱 흐름 보기와, 폰 원격에 흐름을
 * 보내는 main(remote-flow-feed.ts)이 같이 쓰므로 렌더러 밖에 둔다. 그래프 모델은 renderer/src/flow/flow-model.ts.
 */

export const USER_NODE_ID = "user";
export const MCW_NODE_ID = "mcw";
export const LINEAR_NODE_ID = "linear";
/** Duet 커밋 수신 노드. 클라우드 Claude가 올린 커밋이 이 노드에서 MCW로 들어온다. */
export const DUET_NODE_ID = "duet";

export const sessionNodeId = (sessionId: string): string => `session:${sessionId}`;
export const folderNodeId = (projectId: string): string => `folder:${projectId}`;
export const pcNodeId = (hostId: string): string => `pc:${hostId}`;

/** 한 번 지나가는 신호 하나: 어디서 어디로, 무슨 일로. */
export interface FlowSignal {
  from: string;
  to: string;
  tone: "message" | "handoff" | "publish" | "arrive";
  /**
   * 같은 일을 한 번만 보이게 하는 열쇠. 폴더 둘을 건넌 `jk send`는 두 보드에 따로 기록되지만(메시지 id가 다르다)
   * 전달 id는 같다 — 그 전달 id로 묶는다.
   */
  key?: string;
}

/**
 * 새 보드 메시지가 그래프 위에서 지나갈 길. 세션끼리의 `jk send`는 보낸 세션에서 받는 세션으로, 사용자가 보낸 인계·게시는
 * 나에게서 받는 세션으로 간다. 받는 이가 없는 게시는 MCW(팀 보드)로 간다. 앱의 이벤트 줄은 신호가 아니다.
 */
export function signalsFromBoardMessage(message: BoardMessage): FlowSignal[] {
  if (message.kind === "event" || message.author.kind === "system") return [];
  const from = message.author.kind === "session" ? sessionNodeId(message.author.sessionId) : USER_NODE_ID;
  const tone = message.author.kind === "user" ? "handoff" : "message";
  const signals = new Map<string, FlowSignal>();
  for (const recipient of message.to) {
    const to = sessionNodeId(recipient.sessionId);
    if (to === from || signals.has(to)) continue;
    signals.set(to, { from, to, tone, key: recipient.deliveryId ? `delivery:${recipient.deliveryId}` : `${message.id}>${to}` });
  }
  if (signals.size === 0) return [{ from, to: MCW_NODE_ID, tone, key: `${message.id}>${MCW_NODE_ID}` }];
  return [...signals.values()];
}

/** 세션 id → 그 세션이 보내거나 받은 마지막 jk 메시지(보드의 게시·직접 메시지). */
export function latestJkMessageBySession(messages: readonly BoardMessage[]): Record<string, BoardMessage> {
  const latest: Record<string, BoardMessage> = {};
  const consider = (sessionId: string, message: BoardMessage) => {
    const current = latest[sessionId];
    if (!current || current.createdAt <= message.createdAt) latest[sessionId] = message;
  };
  for (const message of messages) {
    if (message.kind === "event") continue;
    if (message.author.kind === "session") consider(message.author.sessionId, message);
    for (const recipient of message.to) consider(recipient.sessionId, message);
  }
  return latest;
}

/** 최근 출력 요약: 앞 몇 줄, 글자 수 상한. 빈 줄은 접는다. */
export function replyExcerpt(text: string | null | undefined, maxLines = 6, maxChars = 400): string | null {
  if (!text) return null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line, index, all) => line.length > 0 || (index > 0 && all[index - 1].length > 0));
  const head = lines.slice(0, maxLines).join("\n").trim();
  if (!head) return null;
  const points = Array.from(head);
  const cut = points.length > maxChars ? `${points.slice(0, maxChars).join("")}…` : head;
  return lines.length > maxLines && !cut.endsWith("…") ? `${cut}\n…` : cut;
}
