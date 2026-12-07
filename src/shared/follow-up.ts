/** 세션에 붙이는 표시: 이어서 할(🔒) / 끝냄(✓). 표시가 없으면 값이 없다. */
export type SessionFollowUp = "continue" | "done";

export function isSessionFollowUp(value: unknown): value is SessionFollowUp {
  return value === "continue" || value === "done";
}

/** 🔒 항목을 앞으로, 나머지는 받은 순서 그대로(안정 분할). 입력은 바꾸지 않는다. */
export function followUpFirst<T extends { followUp?: SessionFollowUp }>(items: readonly T[]): T[] {
  return [
    ...items.filter(item => item.followUp === "continue"),
    ...items.filter(item => item.followUp !== "continue"),
  ];
}
