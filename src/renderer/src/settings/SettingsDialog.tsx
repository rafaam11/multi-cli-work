import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentView } from "@shared/agent-types";
import type { AppSettings, AppSettingsPatch } from "@shared/settings-types";
import type { ToolCommand } from "@shared/terminal-types";
import { isImeComposing } from "../ime";
import { errorMessage } from "../ipc-error";
import { RemoteSettings } from "../RemoteSettings";
import {
  SETTINGS_GROUPS,
  searchSettings,
  settingsTabLabel,
  type SettingsSearchEntry,
  type SettingsTab,
} from "./settings-index";
import { AppearanceTab, FilesTab, GeneralTab, NotificationsTab, TerminalTab, UsageTab } from "./tabs/BasicTabs";
import { KeybindingsTab } from "./tabs/KeybindingsTab";
import { PcTab, ProfileSection } from "./tabs/PcTab";
import { ProjectsTab } from "./tabs/ProjectsTab";

export type { SettingsTab } from "./settings-index";

interface SettingsDialogProps {
  /** 하네스 창을 연다. 설정 창은 부르는 쪽이 닫는다. */
  onOpenHarness?: () => void;
  settings: AppSettings;
  /** CLI 업데이트 버튼이 쓴다. onStartTool이 없으면 버튼을 그리지 않는다. */
  agents?: AgentView[];
  toolsBusy?: boolean;
  onStartTool?(tool: ToolCommand): void;
  onClose(): void;
  /** 사이드바의 "다시 페어링 필요"처럼 특정 탭으로 바로 열 때. */
  initialTab?: SettingsTab;
}

/**
 * 저장 버튼이 없는 즉시 적용 폼. 컨트롤 변경 → settings:update → settings:changed 브로드캐스트로
 * App의 사본이 갱신되어 되돌아온다 — 이 다이얼로그 자신도 그 사본을 props로 받는다.
 */
export function SettingsDialog({
  settings,
  onClose,
  initialTab,
  onOpenHarness,
  agents = [],
  toolsBusy = false,
  onStartTool,
}: SettingsDialogProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "general");
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // 검색에서 고른 줄. 탭이 그려진 뒤에 그 줄로 가야 해서 한 번 들고 있는다.
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const matches = searchSettings(query);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const update = useCallback((patch: AppSettingsPatch) => {
    setError(null);
    // main's own reason (a shortcut another program holds, a rejected value) says more than a generic line.
    window.multiCliWork.settings
      .update(patch)
      .catch((cause: unknown) => setError(`설정 저장에 실패했습니다. ${errorMessage(cause)}`));
  }, []);

  useEffect(() => {
    if (!pendingTarget) return;
    const control = document.getElementById(pendingTarget);
    setPendingTarget(null);
    if (!control) return;
    const row = control.closest<HTMLElement>(".settings-row") ?? control;
    row.scrollIntoView?.({ block: "center" });
    control.focus();
    row.classList.add("settings-row-found");
    const timer = window.setTimeout(() => row.classList.remove("settings-row-found"), 1600);
    return () => window.clearTimeout(timer);
  }, [pendingTarget, tab]);

  const openTab = (next: SettingsTab) => {
    setTab(next);
    setQuery("");
    body.current?.scrollTo?.({ top: 0 });
  };

  const openEntry = (entry: SettingsSearchEntry) => {
    setTab(entry.tab);
    setQuery("");
    setPendingTarget(entry.target ?? null);
    if (!entry.target) body.current?.scrollTo?.({ top: 0 });
  };

  const tabProps = { settings, update };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="confirm-dialog settings-dialog" role="dialog" aria-modal="true" aria-label="설정">
        <div className="settings-side">
          <div className="settings-search" role="search" aria-label="설정 검색">
            <input
              type="search"
              aria-label="설정 검색어"
              placeholder="설정 검색"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isImeComposing(event) && matches[0]) {
                  event.preventDefault();
                  openEntry(matches[0]);
                }
                if (event.key === "Escape" && query) {
                  event.stopPropagation();
                  event.nativeEvent.stopImmediatePropagation();
                  setQuery("");
                }
              }}
            />
          </div>
          <nav className="settings-nav" aria-label="설정 분류">
            {SETTINGS_GROUPS.map((group) => (
              <div key={group.label} className="settings-nav-group" role="group" aria-label={group.label}>
                <span className="settings-nav-caption" aria-hidden="true">
                  {group.label}
                </span>
                {group.tabs.map((candidate) => (
                  <button
                    key={candidate.id}
                    type="button"
                    className={tab === candidate.id && !query ? "active" : ""}
                    aria-current={tab === candidate.id ? "page" : undefined}
                    onClick={() => openTab(candidate.id)}
                  >
                    {candidate.label}
                  </button>
                ))}
              </div>
            ))}
          </nav>
        </div>
        <div className="settings-body" ref={body}>
          {query.trim() ? (
            <div className="settings-search-results">
              <h2>검색 결과</h2>
              <p className="settings-hint" aria-live="polite">
                {matches.length > 0 ? `${matches.length}개를 찾았습니다.` : "맞는 설정이 없습니다. 다른 말로 찾아 보세요."}
              </p>
              {matches.map((entry) => (
                <button type="button" key={`${entry.tab}:${entry.title}`} onClick={() => openEntry(entry)}>
                  <span>{entry.title}</span>
                  <small>{settingsTabLabel(entry.tab)}</small>
                </button>
              ))}
            </div>
          ) : (
            <>
              {tab === "appearance" ? <AppearanceTab {...tabProps} /> : null}
              {tab === "general" ? (
                <GeneralTab {...tabProps} agents={agents} toolsBusy={toolsBusy} onStartTool={onStartTool} />
              ) : null}
              {tab === "notifications" ? <NotificationsTab {...tabProps} /> : null}
              {tab === "keybindings" ? <KeybindingsTab {...tabProps} /> : null}
              {tab === "terminal" ? <TerminalTab {...tabProps} /> : null}
              {tab === "projects" ? (
                <ProjectsTab projects={settings.projects} onChange={(next) => update({ projects: next })} />
              ) : null}
              {tab === "files" ? <FilesTab {...tabProps} /> : null}
              {tab === "usage" ? <UsageTab {...tabProps} /> : null}
              {tab === "mobile" ? <RemoteSettings settings={settings} /> : null}
              {tab === "pc" ? (
                <PcTab settings={settings} onUpdate={update} profileSection={<ProfileSection />} onOpenHarness={onOpenHarness} />
              ) : null}
            </>
          )}
          {error ? (
            <p className="settings-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
