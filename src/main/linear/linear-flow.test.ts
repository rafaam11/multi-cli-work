import { describe, expect, it } from "vitest";
import type { LinearIssueSummary, LinearProjectContext } from "../../shared/linear-types";
import { LINEAR_ISSUE_LIMIT } from "./linear-client";
import { localDateKey, summarizeLinearProject } from "./linear-flow";

function issue(identifier: string, patch: Partial<LinearIssueSummary> = {}): LinearIssueSummary {
  return { identifier, title: identifier, stateName: "할 일", stateType: "unstarted", dueDate: null, priority: 0, labels: [], ...patch };
}

function context(issues: LinearIssueSummary[]): LinearProjectContext {
  return { name: "세컨드브레인", url: "https://linear.app/x", issues, comments: [] };
}

// 2026-12-06 12:00 local time.
const NOW = new Date(2026, 11, 6, 12).getTime();

describe("summarizeLinearProject", () => {
  it("counts open, urgent and overdue issues", () => {
    const summary = summarizeLinearProject(
      "PRJ-0017",
      context([
        issue("A-1", { priority: 1 }),
        issue("A-2", { priority: 2, dueDate: "2026-12-05" }),
        issue("A-3", { priority: 3, dueDate: "2026-12-06" }),
        issue("A-4", { dueDate: "2026-11-30" }),
      ]),
      NOW,
    );
    expect(summary).toMatchObject({ prjKey: "PRJ-0017", name: "세컨드브레인", openCount: 4, capped: false, urgentCount: 2, overdueCount: 2 });
  });

  it("orders top issues by priority, then due date, with no priority last", () => {
    const summary = summarizeLinearProject(
      "PRJ-0017",
      context([
        issue("A-1"),
        issue("A-2", { priority: 3 }),
        issue("A-3", { priority: 1, dueDate: "2026-12-20" }),
        issue("A-4", { priority: 1, dueDate: "2026-12-10" }),
      ]),
      NOW,
    );
    expect(summary.topIssues.map((entry) => entry.identifier)).toEqual(["A-4", "A-3", "A-2"]);
  });

  it("marks a project that reached the query limit as capped", () => {
    const issues = Array.from({ length: LINEAR_ISSUE_LIMIT }, (_, index) => issue(`A-${index}`));
    expect(summarizeLinearProject("PRJ-0017", context(issues), NOW).capped).toBe(true);
  });

  it("formats the local date key", () => {
    expect(localDateKey(NOW)).toBe("2026-12-06");
  });
});
