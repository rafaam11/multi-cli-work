/**
 * `claude remote-control` 서버 — PC에서 띄워 두면 claude.ai/code·Claude 앱·Claude 프로젝트가 이 폴더에
 * Claude Code 세션을 시작하거나 지시를 보낼 수 있다. 앱은 이것을 내장 에이전트 하나로 돌리고(PTY가 있어야
 * 신뢰·활성화 질문에 답할 수 있다), 그 출력에서 상태를 읽어 머리줄과 패인 칩에 보여 준다.
 */
export const REMOTE_CONTROL_AGENT_ID = "claude-rc";

/**
 * 출력에서 읽은 서버 상태.
 *
 * - `starting` — 프로세스는 떴고 아직 아무 신호도 없다.
 * - `needs-input` — 신뢰(`Trust …? [y/N]`)·활성화(`Enable Remote Control? (y/n)`)·생성 방식 질문에서
 *   멈춰 있다. 패인에서 답해야 한다.
 * - `on` — 서버가 연결을 받고 있다. 접속 주소를 읽었으면 `url`이 있다.
 * - `error` — CLI가 오류를 찍었거나 0이 아닌 코드로 끝났다.
 * - `stopped` — 프로세스가 끝났다.
 */
export type RemoteControlState = "starting" | "needs-input" | "on" | "error" | "stopped";

export interface RemoteControlStatus {
  sessionId: string;
  state: RemoteControlState;
  /** 출력에 찍힌 claude.ai/code 주소. 아직 못 읽었으면 null. */
  url: string | null;
  /** 오류·질문 한 줄(ANSI를 걷어 낸 원문, 최대 200자). */
  message: string | null;
  updatedAt: string;
}

export interface RemoteControlSnapshot {
  servers: RemoteControlStatus[];
}

export const EMPTY_REMOTE_CONTROL_SNAPSHOT: RemoteControlSnapshot = { servers: [] };

export const REMOTE_CONTROL_STATE_LABELS: Record<RemoteControlState, string> = {
  starting: "시작 중",
  "needs-input": "입력 필요",
  on: "켜짐",
  error: "오류",
  stopped: "꺼짐",
};
