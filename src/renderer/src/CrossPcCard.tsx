import type { CrossPcClaim } from "@shared/cross-pc-types";
import { cutUtf16 } from "@shared/text-cut";
import { useState } from "react";
import { CrossPcHandoffPanel } from "./CrossPcHandoffPanel";
import { buildCrossPcView, claimBadge, latestClaim, type CrossPcProjectRow } from "./cross-pc-model";
import { relativeTime } from "./session-labels";
import { useCrossPcHandoff } from "./use-cross-pc-handoff";

const PROMPT_LINE_LIMIT = 80;
const PROMPT_TITLE_LIMIT = 300;

function promptLine(text: string): { line: string; title: string } | null {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  const line = cutUtf16(collapsed, PROMPT_LINE_LIMIT);
  return {
    line: line.truncated ? `${line.text}…` : line.text,
    title: cutUtf16(collapsed, PROMPT_TITLE_LIMIT).text,
  };
}

function ProjectRow({
  row,
  now,
  claims,
  selected,
  onSelect,
}: {
  row: CrossPcProjectRow;
  now: number;
  claims: readonly CrossPcClaim[];
  selected: boolean;
  onSelect(): void;
}) {
  const { summary } = row;
  const prompt = summary.lastPrompt ? promptLine(summary.lastPrompt.text) : null;
  const claim = latestClaim(claims, row.hostId, summary.sessionId);
  const badge = claim ? claimBadge(claim, summary.lastActivityAt) : null;
  return (
    <li>
      <button type="button" className={`cross-pc-row${selected ? " selected" : ""}`} onClick={onSelect}>
        <span className="cross-pc-project">{summary.project.name}</span>
        <span className="cross-pc-branch">{summary.git?.branch ?? "—"}</span>
        {prompt ? (
          <span className="cross-pc-prompt" title={prompt.title}>
            {prompt.line}
          </span>
        ) : (
          <span className="cross-pc-prompt cross-pc-prompt-none">요청 기록 없음</span>
        )}
        <span className="cross-pc-time">{relativeTime(summary.lastActivityAt, now)}</span>
        {badge ? (
          <span className="cross-pc-claim" title={badge}>
            {badge}
          </span>
        ) : null}
      </button>
    </li>
  );
}

interface Props {
  /** Every PC's resume claims; a row shows the newest claim on its session. */
  claims?: readonly CrossPcClaim[];
  /** A session was opened on this PC from a detail window. */
  onResumed?(sessionId: string): void;
}

/** "다른 PC에서 하던 일" — other PCs' recent projects. Renders nothing when there are none. */
export function CrossPcCard({ claims = [], onResumed }: Props) {
  const { pcs, hosts } = useCrossPcHandoff();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<{ hostId: string; key: string } | null>(null);
  const now = Date.now();
  const view = buildCrossPcView(pcs, hosts, now);
  if (view.length === 0) return null;
  const selectedPc = selected ? view.find((pc) => pc.hostId === selected.hostId) : undefined;
  const selectedRow = selectedPc
    ? [...selectedPc.projects, ...selectedPc.hiddenProjects].find((row) => row.key === selected?.key)
    : undefined;

  return (
    <section className="home-card home-card-cross-pc" aria-label="다른 PC에서 하던 일">
      <h2>다른 PC에서 하던 일</h2>
      {view.map((pc) => {
        const open = expanded.has(pc.hostId);
        const rows = open ? [...pc.projects, ...pc.hiddenProjects] : pc.projects;
        return (
          <div key={pc.hostId} className="cross-pc-pc">
            <p className={`cross-pc-pc-head status-${pc.status}`}>
              <span className="cross-pc-pc-name">{pc.pcName}</span>
              <span> · {pc.statusLabel}</span>
              {pc.remoteConnected ? <span className="cross-pc-badge">원격 연결됨</span> : null}
            </p>
            <ul className="cross-pc-list">
              {rows.map((row) => (
                <ProjectRow
                  key={row.key}
                  row={row}
                  now={now}
                  claims={claims}
                  selected={selected?.hostId === row.hostId && selected.key === row.key}
                  onSelect={() => setSelected({ hostId: row.hostId, key: row.key })}
                />
              ))}
            </ul>
            {pc.hiddenCount > 0 && !open ? (
              <button
                type="button"
                className="cross-pc-more"
                onClick={() => setExpanded((current) => new Set(current).add(pc.hostId))}
              >
                {pc.hiddenCount}개 더 보기
              </button>
            ) : null}
          </div>
        );
      })}
      {selectedPc && selectedRow ? (
        <CrossPcHandoffPanel
          key={`${selectedRow.hostId}:${selectedRow.key}`}
          hostId={selectedPc.hostId}
          pcName={selectedPc.pcName}
          statusLabel={selectedPc.statusLabel}
          remoteRegistered={selectedPc.remoteRegistered}
          summary={selectedRow.summary}
          others={selectedRow.others}
          onClose={() => setSelected(null)}
          onResumed={(sessionId) => {
            setSelected(null);
            onResumed?.(sessionId);
          }}
        />
      ) : null}
    </section>
  );
}
