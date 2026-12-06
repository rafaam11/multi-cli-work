import type { TerminalStatus } from "@shared/terminal-types";

/** 한 줄 행에 들어가는 두 글자 상태. */
export const SHORT_STATUS: Record<TerminalStatus, string> = {
  starting: "시작",
  working: "작업",
  "awaiting-input": "입력",
  "awaiting-approval": "승인",
  idle: "쉼",
  exited: "끝남",
  error: "오류",
};
