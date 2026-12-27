/** 세션의 최근 대화를 폰에 보낸다(2026-12-27). 구독한 연결에만, 보고 있는 동안만 간다. */
export const REMOTE_CONVERSATION_CAPABILITY = "conversation-v1";
export const CONVERSATION_ITEMS_MAX = 40;
/** 한 번에 싣는 글의 합계(UTF-8 바이트). 넘으면 오래된 것부터 뺀다. */
export const CONVERSATION_BYTES_MAX = 200_000;
export const CONVERSATION_TEXT_MAX = 12_000;
/** 접은 도구 묶음에 이름을 싣는 수. 묶음의 `count`는 전체 수다. */
export const CONVERSATION_TOOLS_MAX = 30;
export const CONVERSATION_TARGET_MAX = 160;

export interface ConversationTool {
  name: string;
  /** 무엇에 썼는지 한 줄(명령, 파일 경로 등). */
  target: string | null;
}

export type ConversationItem =
  | { id: string; role: "user" | "assistant"; text: string; at: string; truncated?: true }
  | { id: string; role: "tools"; count: number; tools: ConversationTool[]; at: string };

export interface RemoteConversation {
  /** 오래된 것부터. */
  items: ConversationItem[];
  /** 아직 끝나지 않은 마지막 도구. 세션이 작업 중일 때만 뜻이 있다. */
  running: (ConversationTool & { at: string }) | null;
  /** 이보다 앞의 대화가 있다. 전부는 터미널에서 본다. */
  more: boolean;
}
