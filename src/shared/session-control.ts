/** 세션에 입력하는 사람. 원격은 기기마다 따로 본다. */
export type HumanController = { kind: "local" } | { kind: "remote"; deviceId: string };

export type SessionController = HumanController | { kind: "assistant"; jobId: string };

/** 화면용. remote에는 기기 이름이 붙는다. */
export type SessionControlHolder =
  | { kind: "local" }
  | { kind: "remote"; deviceId: string; name: string }
  | { kind: "assistant"; jobId: string };

export interface SessionControlView {
  sessionId: string;
  /** null이면 아무도 제어하지 않는다. */
  holder: SessionControlHolder | null;
}

export const CONTROL_REFUSED = "다른 곳에서 제어 중입니다. 제어권을 가져온 뒤 다시 하세요.";
export const VIEW_ONLY_REFUSED = "보기 전용 기기입니다. PC의 설정에서 바꿀 수 있습니다.";

/** 제어권 때문에 거절됐는지. IPC를 거치면 Electron이 문구 앞에 설명을 붙이므로 포함 여부로 본다. */
export function isControlRefusal(error: unknown): boolean {
  return (error instanceof Error ? error.message : String(error)).includes(CONTROL_REFUSED);
}

export function sameController(
  a: SessionController | SessionControlHolder | null,
  b: SessionController | SessionControlHolder | null,
): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "remote") return b.kind === "remote" && a.deviceId === b.deviceId;
  if (a.kind === "assistant") return b.kind === "assistant" && a.jobId === b.jobId;
  return b.kind === "local";
}
