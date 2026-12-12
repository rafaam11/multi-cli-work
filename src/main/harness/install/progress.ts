/**
 * 설치 진행 보고. harness-manager `window-progress.ts`에서 타입만 옮겼다.
 * 작업표시줄 표시는 MCW 쪽 진행 막대를 쓴다(HM 폐기 Task 11).
 */
export interface ProgressReport {
  state: "normal" | "indeterminate" | "error" | "warning";
  value: number | null;
}
