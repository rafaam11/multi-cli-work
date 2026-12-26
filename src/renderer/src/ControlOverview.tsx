import type { TerminalSessionView } from "@shared/api-types";
import type { TerminalStatus } from "@shared/terminal-types";
import type { ReactNode } from "react";

const SIGNALS: { status: TerminalStatus; label: string }[] = [
  { status: "working", label: "작업 중" },
  { status: "awaiting-input", label: "입력 대기" },
  { status: "awaiting-approval", label: "승인 대기" },
  { status: "error", label: "오류" },
];

/** 홈 맨 위 한 줄. 상태마다 몇 개인지 보이고, 누르면 그 상태로 가장 오래 있던 세션으로 간다. */
export function ControlOverview({ sessions, onSelectSession, children }: {
  sessions: TerminalSessionView[];
  onSelectSession(session: TerminalSessionView): void;
  /** 줄 오른쪽 끝에 놓을 버튼. */
  children?: ReactNode;
}) {
  return <section className="control-overview" aria-label="관제 요약">
    <div className="control-signals">
      {SIGNALS.map(({ status, label }) => {
        const matches = sessions.filter(session => session.status === status)
          .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
        return <button key={status} type="button" className={`control-signal status-${status}`}
          disabled={matches.length === 0} onClick={() => onSelectSession(matches[0])}
          aria-label={`${label} ${matches.length}개${matches.length ? ", 가장 오래된 세션 열기" : ""}`}>
          <span className="status-dot" aria-hidden="true" />
          <span>{label}</span><strong>{matches.length}</strong>
        </button>;
      })}
    </div>
    {children}
  </section>;
}
