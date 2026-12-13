import type { PcHandoffFile, ResumeLocalState } from "./cross-pc-types";
import { HANDOFF_PROMPT_MAX, buildHandoffPrompt } from "./handoff-prompt";
import { REPO_FAIL_LABELS, REPO_SKIP_LABELS, type RepoSyncReport } from "./repo-sync-types";
import { cutUtf16 } from "./text-cut";

/** The fetch + fast-forward of the open location just before the session opened. */
export type ResumeSyncOutcome =
  | { state: "updated"; commits: number }
  | { state: "up-to-date" }
  | { state: "skipped"; label: string }
  | { state: "failed"; label: string }
  | { state: "unknown" };

export interface ResumePromptHere extends ResumeLocalState {
  sync: ResumeSyncOutcome;
}

/** A value in the 이 PC 상태 section is at most this long, so the section cannot crowd out the handoff. */
const VALUE_MAX = 300;

/**
 * Some values here come from another PC through Drive (the source branch name). They go in as one
 * line: control characters, line breaks included, become a space, so a value cannot start a line
 * of its own in the prompt.
 */
function oneLine(value: string): string {
  const flat = value
    .replace(/[\u0000-\u001f\u007f-\u009f\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  const cut = cutUtf16(flat, VALUE_MAX);
  return cut.truncated ? `${cut.text}…` : cut.text;
}

/**
 * The single repo result of a one-path sync. A report still pending, an empty one, or none at all
 * (the 10-second deadline won) means the outcome is not known yet.
 */
export function resumeSyncOutcome(report: RepoSyncReport | null): ResumeSyncOutcome {
  if (!report || report.pending.length > 0) return { state: "unknown" };
  const result = report.results[0];
  if (!result) return { state: "unknown" };
  switch (result.status) {
    case "updated":
      return { state: "updated", commits: result.commits ?? 0 };
    case "up-to-date":
      return { state: "up-to-date" };
    case "skipped":
      return { state: "skipped", label: result.reason ? REPO_SKIP_LABELS[result.reason] ?? result.reason : "알 수 없음" };
    case "failed":
      return { state: "failed", label: result.failKind ? REPO_FAIL_LABELS[result.failKind] ?? result.failKind : REPO_FAIL_LABELS.git };
    default:
      return { state: "unknown" };
  }
}

export function describeResumeSync(outcome: ResumeSyncOutcome): string {
  switch (outcome.state) {
    case "updated":
      return `${outcome.commits}커밋 fast-forward`;
    case "up-to-date":
      return "이미 최신";
    case "skipped":
      return `건너뜀(${outcome.label})`;
    case "failed":
      return `실패(${outcome.label})`;
    case "unknown":
      return "최신화 확인 못 함";
  }
}

function hereSection(here: ResumePromptHere): string {
  const unknown = "알 수 없음";
  const lines = [
    "## 이 PC 상태",
    `- 열 위치: ${oneLine(here.openPath)} (${here.openKind === "worktree" ? "worktree" : "프로젝트 루트"})`,
    `- 브랜치: ${here.branch === null ? unknown : oneLine(here.branch)}`,
  ];
  if (here.branchMismatch) {
    const { source, local } = here.branchMismatch;
    lines.push(`- 브랜치 다름: 원래 ${oneLine(source)}, 이 PC ${local === null ? unknown : oneLine(local)}. 브랜치는 바꾸지 않았다.`);
  }
  lines.push(`- 최신화: ${describeResumeSync(here.sync)}`);
  lines.push(`- 이 PC의 커밋 안 한 변경: ${here.changedCount === null ? "읽지 못함" : `${here.changedCount}개`}`);
  return lines.join("\n");
}

/**
 * The first prompt of a session resumed on this PC: the handoff as built for the source session,
 * then this PC's state. The 이 PC 상태 section is never cut; the handoff part gets what is left of
 * the 16,000-character cap.
 */
export function buildResumePrompt(file: PcHandoffFile, options: { localPath: string | null; here: ResumePromptHere }): string {
  const section = hereSection(options.here);
  const separator = "\n\n";
  const handoff = buildHandoffPrompt(file, {
    localPath: options.localPath,
    max: HANDOFF_PROMPT_MAX - section.length - separator.length,
  });
  return handoff + separator + section;
}
