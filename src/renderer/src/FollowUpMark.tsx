import type { SessionFollowUp } from "@shared/follow-up";
import { CircleCheck, Lock } from "lucide-react";

/**
 * 세션 이름 옆의 표시 — 🔒는 이어서 할 세션, ✓는 끝낸 세션. 표시가 없으면 아무것도 그리지 않는다.
 * 읽는 쪽 이름에 새지 않게 장식으로만 둔다(`aria-hidden`). 원격 화면도 이 컴포넌트를 쓰므로 다른
 * 렌더러 모듈에 기대지 않는다.
 */
export function FollowUpMark({ followUp, size = 12 }: { followUp: SessionFollowUp | undefined; size?: number }) {
  if (followUp === "continue") {
    return (
      <span className="follow-up-mark follow-up-continue" title="이어서 할 세션" aria-hidden="true">
        <Lock size={size} />
      </span>
    );
  }
  if (followUp === "done") {
    return (
      <span className="follow-up-mark follow-up-done" title="끝낸 세션" aria-hidden="true">
        <CircleCheck size={size} />
      </span>
    );
  }
  return null;
}
