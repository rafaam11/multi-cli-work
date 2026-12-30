import {
  barWindows,
  orderedWindows,
  tightestWindows,
  type ProviderUsage,
  type UsageIssues,
  type UsageProvider,
  type UsageSnapshot,
  type UsageWindow,
} from "@shared/usage-types";
import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AntigravityIcon, ClaudeCodeIcon, CodexIcon } from "./brand-icons";
import { ageText, gaugeLevel, issueText, remainingPercent, resetText, windowLabel } from "./usage-format";

const PROVIDERS = [
  { id: "claude", name: "Claude", Icon: ClaudeCodeIcon },
  { id: "codex", name: "Codex", Icon: CodexIcon },
  { id: "agy", name: "Antigravity", Icon: AntigravityIcon },
] as const;

function rowLabel(window: UsageWindow): string {
  return window.group ? `${window.group} ${windowLabel(window.kind)}` : windowLabel(window.kind);
}

function remainingLabel(window: UsageWindow): string {
  return `${Math.round(remainingPercent(window.usedPercent))}%`;
}

function summary(name: string, usage: ProviderUsage): string {
  return `${name} ${tightestWindows(usage.windows).map((window) => `${windowLabel(window.kind)} ${remainingLabel(window)}`).join(" · ")}`;
}

/**
 * Subscription usage in the title bar: a battery-like meter per limit window, filled by how much is
 * left with the percentage inside, amber and then red as it runs out. The bar keeps to the five-hour
 * window and shows the week only once it is running low (`barWindows`). A subscription with several quota groups (Antigravity) shows the group nearest
 * its limit and lists every group in the popover. Opening it asks for fresh figures and shows each
 * window as a bar of what is left with the time until it resets.
 */
export function UsageGauge({
  usage,
  refreshing = false,
  issues = {},
  refreshFailed = false,
  onOpen,
  onRefresh,
  handoffProviders,
  onHandoff,
}: {
  usage: UsageSnapshot;
  refreshing?: boolean;
  /** What the last reading could not get, per provider. */
  issues?: UsageIssues;
  /** The last request failed as a whole. */
  refreshFailed?: boolean;
  onOpen(): void;
  /** The button: reads every provider now, unlike `onOpen`. */
  onRefresh(): void;
  handoffProviders?: ReadonlySet<UsageProvider>;
  onHandoff?(provider: UsageProvider): void;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement>(null);
  const shown = PROVIDERS.flatMap((provider) => {
    const figures = usage[provider.id];
    return figures && figures.windows.length > 0 ? [{ ...provider, usage: figures }] : [];
  });

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 30_000);
    const closeOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", closeOutside);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener("mousedown", closeOutside);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  if (shown.length === 0) return null;
  const problems = [
    ...(refreshFailed ? ["사용량을 읽지 못했습니다."] : []),
    ...PROVIDERS.flatMap(({ id, name }) => {
      const issue = issues[id];
      return issue ? [issueText(name, issue, usage[id] !== null, now)] : [];
    }),
  ];
  const label = `구독 사용량 남은 한도: ${shown.map((provider) => summary(provider.name, provider.usage)).join(", ")}`;

  return (
    <div className="usage-gauges" ref={rootRef}>
      <button
        type="button"
        className="usage-gauge-button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        {shown.map(({ id, Icon, usage: figures }) => (
          <span key={id} className="usage-provider">
            <Icon size={11} />
            {barWindows(figures.windows).map((window) => (
              <span key={window.kind} className="usage-figure" data-level={gaugeLevel(window.usedPercent)}>
                <span className="usage-figure-label">{windowLabel(window.kind)} </span>
                <span className="usage-meter">
                  <span className="usage-meter-fill" style={{ width: `${remainingPercent(window.usedPercent)}%` }} />
                  <span className="usage-meter-value">{remainingLabel(window)}</span>
                </span>
              </span>
            ))}
          </span>
        ))}
      </button>
      {open ? (
        <div className="usage-popover" role="dialog" aria-label="구독 사용량">
          {shown.map(({ id, name, Icon, usage: figures }) => (
            <section key={id} className="usage-section" data-grouped={figures.windows.some((window) => window.group) || undefined} role="region" aria-label={`${name} 사용량`}>
              <header className="usage-section-header">
                <Icon size={13} />
                <strong>{name}</strong>
                {figures.plan ? <span className="usage-plan">{figures.plan}</span> : null}
              </header>
              {orderedWindows(figures.windows).map((window) => {
                const reset = resetText(window.resetsAt, now);
                return (
                  <div key={`${window.group ?? ""}:${window.kind}`} className="usage-row">
                    <span className="usage-row-label">{rowLabel(window)}</span>
                    <span className="usage-bar" data-level={gaugeLevel(window.usedPercent)}>
                      <span className="usage-bar-fill" style={{ width: `${remainingPercent(window.usedPercent)}%` }} />
                    </span>
                    <span className="usage-row-value">{remainingLabel(window)} 남음</span>
                    {reset ? <span className="usage-row-reset">{reset}</span> : null}
                  </div>
                );
              })}
              {id === "codex" ? (
                <p className="usage-note">마지막 사용 기록에서 읽으므로 새로 읽어도 값이 그대로일 수 있습니다.</p>
              ) : null}
              <footer className="usage-section-footer">
                <span>{ageText(figures.updatedAt, now)}</span>
                {onHandoff && handoffProviders?.has(id) ? (
                  <button
                    type="button"
                    className="text-button compact usage-handoff"
                    onClick={() => {
                      setOpen(false);
                      onHandoff(id);
                    }}
                  >
                    다른 에이전트로 인계…
                  </button>
                ) : null}
              </footer>
            </section>
          ))}
          {problems.length > 0 ? (
            <div className="usage-problems" role="status">
              {problems.map((problem) => (
                <p key={problem}>{problem}</p>
              ))}
            </div>
          ) : null}
          <button type="button" className="text-button compact usage-refresh" disabled={refreshing} onClick={onRefresh}>
            <RefreshCw size={11} className={refreshing ? "spinning" : undefined} aria-hidden="true" />
            {refreshing ? "읽는 중…" : "새로 읽기"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
