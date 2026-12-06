import type { LinearFlowProject, LinearIssueSummary, LinearProjectContext } from "../../shared/linear-types";
import { LINEAR_ISSUE_LIMIT } from "./linear-client";

/** 흐름 보기 상세 패널에 싣는 이슈 수. */
export const LINEAR_FLOW_TOP_ISSUES = 3;

/** Linear 우선순위 0은 "없음"이라 가장 뒤로 보낸다. 1 긴급 … 4 낮음. */
function priorityRank(priority: number): number {
  return priority >= 1 && priority <= 4 ? priority : 5;
}

function compareIssues(left: LinearIssueSummary, right: LinearIssueSummary): number {
  const byPriority = priorityRank(left.priority) - priorityRank(right.priority);
  if (byPriority !== 0) return byPriority;
  // 기한이 있는 쪽이 먼저, 둘 다 있으면 이른 쪽이 먼저.
  if (left.dueDate !== right.dueDate) {
    if (left.dueDate === null) return 1;
    if (right.dueDate === null) return -1;
    return left.dueDate.localeCompare(right.dueDate);
  }
  return left.identifier.localeCompare(right.identifier);
}

/** 이 PC 시간대의 `YYYY-MM-DD`. Linear의 dueDate도 날짜만 담는다. */
export function localDateKey(nowMs: number): string {
  const date = new Date(nowMs);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 조회한 맥락 하나를 흐름 보기용 숫자로 줄인다. 네트워크와 무관한 순수 함수다. */
export function summarizeLinearProject(prjKey: string, context: LinearProjectContext, nowMs: number): LinearFlowProject {
  const today = localDateKey(nowMs);
  const issues = context.issues;
  return {
    prjKey,
    name: context.name,
    url: context.url,
    openCount: issues.length,
    capped: issues.length >= LINEAR_ISSUE_LIMIT,
    urgentCount: issues.filter((issue) => issue.priority === 1 || issue.priority === 2).length,
    overdueCount: issues.filter((issue) => issue.dueDate !== null && issue.dueDate.slice(0, 10) < today).length,
    topIssues: [...issues].sort(compareIssues).slice(0, LINEAR_FLOW_TOP_ISSUES),
  };
}
