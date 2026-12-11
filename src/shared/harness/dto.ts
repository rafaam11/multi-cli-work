/** harness 엔진이 쓰는 DTO. harness-manager `src/shared/api-types.ts`에서 엔진이 쓰는 것만 옮겼다. */

export interface CleanupCandidate {
  path: string;
  category: string; // archive 하위 디렉토리명. "warn-only"는 표시 전용(이동 불가)
  reason: string;
  size: number;
  ageDays: number;
}
