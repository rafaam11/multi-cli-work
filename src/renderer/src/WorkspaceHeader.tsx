import type { AgentView } from "@shared/agent-types";
import { REMOTE_CONTROL_AGENT_ID } from "@shared/remote-control-types";
import type { SessionAttention, TerminalSessionView } from "@shared/api-types";
import type { SharedProject } from "@shared/project-types";
import type { TerminalKind } from "@shared/terminal-types";
import { ChevronDown, Clock3, EyeOff, LayoutGrid, MonitorDot, PanelsTopLeft, Plus, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { AgentIcon, agentAccentClass } from "./brand-icons";
import { isAutoLayout } from "./grid-layouts";
import { LayoutPicker } from "./LayoutPicker";
import { newSessionLabel, projectName, statusLabels } from "./session-labels";
import { SHELF_TEXT, type ShelfKind } from "./shelves";
import { useHeaderMenu } from "./use-header-menu";

interface WorkspaceHeaderProps {
  /** Set when a shelf is on screen rather than a folder; the folder controls step aside for it. */
  workspace: { kind: ShelfKind; paneCount: number; folderCount: number } | null;
  /**
   * The grid's arrangement, or null on a surface that has no grid to arrange. The picker rides here
   * rather than above the grid so choosing a layout costs no terminal height.
   */
  layout: { layoutId: string; paneCount: number; onSelect(layoutId: string): void } | null;
  savedViews?: ReactNode;
  /**
   * Which page of the arrangement is showing. Panes that do not fit the layout paginate rather than
   * disappear, so this row is the way back to them — it rides beside the workspace name.
   * Each page is a tab reading 페이지 N — the panes it holds go in its tooltip, since a first
   * pane's title made a poor name for a page — with the sidebar's waiting dot when one of them
   * wants the user, so the page worth turning to says so itself.
   */
  pages: {
    page: number;
    items: { labels: string[]; attention: SessionAttention | null }[];
    onChange(page: number): void;
  } | null;
  /**
   * Redrawing every pane on screen, or null on a surface with no panes to redraw. Refreshing is a
   * property of the window rather than of a session — every pane rebuilds its terminal against the
   * size it now has — so one button here replaces the one each pane header used to carry.
   */
  refreshAll: { count: number; busy: boolean; onRefresh(): void } | null;
  selectedProject: SharedProject | null;
  selectedSession: TerminalSessionView | null;
  selectedSessionLabel: string | null;
  /**
   * The session in the pane that has the focus, wherever that pane came from. A shelf holds panes
   * from several folders and has no folder of its own, so there the launchers aim at the focused
   * pane's path, and `launchDisabledReason` says why that path cannot start anything right now.
   */
  focusedSession: { session: TerminalSessionView; label: string; launchDisabledReason: string | null } | null;
  projectMissing: boolean;
  agents: AgentView[];
  pendingAction: boolean;
  /** Whether the 상세 page is what the workspace is already showing. */
  detailActive: boolean;
  onOpenDetail(): void;
  onStartSession(kind: TerminalKind): void;
  /**
   * Opens the recent-folders launcher under the button. `자동` has no empty slots to press — the
   * arrangement closes every gap — so on that layout this is the only way in to the list.
   */
  onRequestNewSession(anchor: { x: number; y: number }): void;
  /**
   * The folder's `claude remote-control` switch, beside 상세. The server is an agent like any other
   * underneath, but it is a thing to turn on and off rather than a chat to open, so it leaves the
   * launcher row and takes this place instead.
   */
  remoteControl?: ReactNode;
}

function CompactLauncherMenu({
  agents,
  canLaunch,
  launchDisabledReason,
  launchTargetLabel,
  pendingAction,
  includeRecent,
  onStartSession,
  onRequestNewSession,
}: Pick<WorkspaceHeaderProps, "agents" | "pendingAction" | "onStartSession" | "onRequestNewSession"> & {
  canLaunch: boolean;
  launchDisabledReason: string | null;
  launchTargetLabel: string | null;
  includeRecent: boolean;
}) {
  const menu = useHeaderMenu();
  return (
    <div className="launcher-menu-anchor">
      <button
        ref={menu.triggerRef}
        className="launcher-button launcher-menu-button"
        type="button"
        aria-label="새 세션 메뉴 열기"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        // The narrowest header drops the word and keeps the icon, so the word moves here.
        title="새 세션"
        onClick={() => menu.setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            menu.setOpen(true);
          }
        }}
      >
        <Plus size={15} aria-hidden="true" />
        <span>새 세션</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {menu.open ? (
        <div ref={menu.menuRef} className="provider-menu header-compact-menu launcher-menu" role="menu" aria-label="새 세션">
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              role="menuitem"
              disabled={!canLaunch || !agent.available}
              aria-label={`${agent.label} 시작`}
              title={
                !agent.available
                  ? `${agent.label} 미설치`
                  : (launchDisabledReason ??
                    (launchTargetLabel
                      ? `${launchTargetLabel}와 같은 경로에서 ${agent.label} 시작`
                      : newSessionLabel(agent)))
              }
              onClick={() => {
                menu.close(true);
                onStartSession(agent.id);
              }}
            >
              <AgentIcon agent={agent} size={15} className={agent.available ? agentAccentClass(agent) : undefined} />
              <span>{agent.label}</span>
              {!agent.available ? <span className="provider-unavailable">미설치</span> : null}
            </button>
          ))}
          {includeRecent ? (
            <>
              {agents.length > 0 ? <span className="compact-menu-divider" aria-hidden="true" /> : null}
              <button
                type="button"
                role="menuitem"
                disabled={pendingAction}
                onClick={() => {
                  const rect = menu.triggerRef.current?.getBoundingClientRect();
                  menu.close(true);
                  if (rect) onRequestNewSession({ x: rect.left, y: rect.bottom + 4 });
                }}
              >
                <Clock3 size={15} aria-hidden="true" />
                <span>최근 폴더에서 시작</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The header names what is on screen and starts new work. Per-session controls live on the pane
 * headers instead — with a grid of terminals, only the pane itself says which session a button
 * would act on — and so does 제거, which every pane header already carries. 폴더 다시 연결 is
 * the missing-folder notice's button, the 파일 menu's and the folder's right-click menu's.
 *
 * A shelf holds panes from several folders at once, so there is no folder for 상세 to open. That
 * control is for folder surfaces only; a shelf gets a title saying how much it holds and where from.
 * The launchers do follow it there, aimed at the focused pane's path — see `focusedSession`.
 */
export function WorkspaceHeader({
  workspace,
  layout,
  savedViews,
  pages,
  refreshAll,
  selectedProject,
  selectedSession,
  selectedSessionLabel,
  focusedSession,
  projectMissing,
  agents,
  pendingAction,
  detailActive,
  onOpenDetail,
  onStartSession,
  onRequestNewSession,
  remoteControl,
}: WorkspaceHeaderProps) {
  const launchAgents = agents.filter((agent) => agent.id !== REMOTE_CONTROL_AGENT_ID);
  /**
   * A folder surface launches into the folder it is showing; a shelf launches into whichever pane
   * holds the focus, since that is the only path on screen that belongs to anything.
   */
  const showsAgentLaunchers = workspace ? focusedSession !== null : selectedProject !== null;
  const launchDisabledReason = workspace
    ? focusedSession?.launchDisabledReason ?? null
    : projectMissing
      ? "세션을 시작하려면 먼저 폴더를 다시 연결하세요"
      : pendingAction
        ? "다른 작업이 끝난 뒤에 시작할 수 있습니다"
        : null;
  const canLaunch = showsAgentLaunchers && launchDisabledReason === null;
  /** Where a launched session lands, in words — the launchers' tooltip on a shelf says so. */
  const launchTargetLabel = workspace ? focusedSession?.label ?? null : null;
  const showsNewSessionButton = layout !== null && isAutoLayout(layout.layoutId);
  const title = workspace
    ? SHELF_TEXT[workspace.kind].name
    : selectedSession?.tool
      ? "도구"
      : selectedProject
        ? projectName(selectedProject)
        : "선택된 폴더 없음";
  const subtitle = workspace
    ? workspace.paneCount === 0
      ? SHELF_TEXT[workspace.kind].subtitle
      : `패인 ${workspace.paneCount}개 · 폴더 ${workspace.folderCount}곳`
    : selectedSession?.tool
      ? selectedSession.cwd
      : (selectedProject?.rootPath ?? "폴더를 열어 세션을 시작하세요");

  return (
    <header className="workspace-header">
      <div className="workspace-heading">
        <div className="workspace-identity">
          {/* The two shelves take different icons: with the same title bar for both, the mark is what
              says at a glance which of them is on screen. */}
          {workspace?.kind === "hidden" ? (
            <EyeOff size={16} aria-hidden="true" />
          ) : workspace ? (
            <LayoutGrid size={16} aria-hidden="true" />
          ) : (
            <MonitorDot size={16} aria-hidden="true" />
          )}
          <div className="workspace-copy">
            <span className="workspace-title">
              <span className="workspace-primary-title" title={title}>{title}</span>
              {!workspace && selectedSession && selectedSessionLabel ? (
                <>
                  <span className="breadcrumb-separator">/</span>
                  <span className="workspace-secondary-title" title={selectedSessionLabel}>{selectedSessionLabel}</span>
                </>
              ) : null}
            </span>
            <span className="workspace-path" title={subtitle}>
              {subtitle}
            </span>
          </div>
        </div>

        {pages && pages.items.length > 1 ? (
          <div
            className="workspace-page-tabs"
            role="tablist"
            aria-label={`${pages.items.length}페이지 중 ${pages.page + 1}페이지`}
          >
            {pages.items.map((item, index) => {
              const names = item.labels.join(", ");
              const current = index === pages.page;
              return (
                <button
                  key={index}
                  className={`workspace-page-tab${current ? " current" : ""}`}
                  type="button"
                  role="tab"
                  aria-selected={current}
                  aria-label={`페이지 ${index + 1}: ${names || "빈 페이지"}`}
                  title={`페이지 ${index + 1} — ${names || "빈 페이지"}`}
                  onClick={() => pages.onChange(index)}
                >
                  <span className="workspace-page-word">페이지</span>{" "}
                  <span className="workspace-page-number">{index + 1}</span>
                  {item.attention ? (
                    <span className={`unread-dot unread-${item.attention}`} aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="workspace-actions">
        {savedViews}
        {layout ? (
          <LayoutPicker layoutId={layout.layoutId} paneCount={layout.paneCount} onSelect={layout.onSelect} />
        ) : null}
        {refreshAll ? (
          <button
            className="icon-button workspace-refresh"
            type="button"
            onClick={refreshAll.onRefresh}
            disabled={refreshAll.busy || refreshAll.count === 0}
            aria-label="화면 새로고침"
            title={
              refreshAll.count === 0
                ? "새로고침할 세션이 없습니다"
                : `화면에 보이는 세션 ${refreshAll.count}개 새로고침`
            }
          >
            <RefreshCw className={refreshAll.busy ? "spin" : undefined} size={13} />
          </button>
        ) : null}
        {workspace ? null : selectedSession ? (
          <span className={`active-status status-${selectedSession.status}`}>
            <span className={`status-dot status-${selectedSession.status}`} aria-hidden="true" />
            {statusLabels[selectedSession.status]}
          </span>
        ) : null}
        {!workspace && selectedProject && !selectedSession?.tool ? remoteControl : null}
        {/* Opening a folder goes straight to its terminals, so the 상세 page needs its own way in. */}
        {!workspace && selectedProject ? (
          <button
            className="command-button"
            type="button"
            onClick={onOpenDetail}
            disabled={detailActive}
            aria-label="폴더 상세"
            title="폴더 상세"
          >
            <PanelsTopLeft size={14} />
            <span>상세</span>
          </button>
        ) : null}

        {/* The launchers stay out in the open whether or not the folder already has sessions. */}
        {showsAgentLaunchers || showsNewSessionButton ? (
          <div className="launcher-row">
            {showsAgentLaunchers
              ? launchAgents.map((agent) => (
                  <button
                    key={agent.id}
                    className="launcher-button"
                    type="button"
                    disabled={!canLaunch || !agent.available}
                    onClick={() => onStartSession(agent.id)}
                    aria-label={newSessionLabel(agent)}
                    title={
                      !agent.available
                        ? `${agent.label} 미설치`
                        : (launchDisabledReason ??
                          (launchTargetLabel
                            ? `${launchTargetLabel}와 같은 경로에서 ${agent.label} 시작`
                            : newSessionLabel(agent)))
                    }
                  >
                    <AgentIcon
                      agent={agent}
                      size={15}
                      className={agent.available ? agentAccentClass(agent) : undefined}
                    />
                    <span>{agent.label}</span>
                  </button>
                ))
              : null}
            {/* The list of recent folders, for starting somewhere other than what is on screen. */}
            {showsNewSessionButton ? (
              <button
                className="launcher-button"
                type="button"
                disabled={pendingAction}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  onRequestNewSession({ x: rect.left, y: rect.bottom + 4 });
                }}
                aria-label="최근 폴더에서 새 세션"
                title="최근 폴더에서 새 세션"
              >
                <Plus size={15} />
                <span>새 세션</span>
              </button>
            ) : null}
          </div>
        ) : null}
        {showsAgentLaunchers || layout !== null ? (
          <CompactLauncherMenu
            agents={showsAgentLaunchers ? launchAgents : []}
            canLaunch={canLaunch}
            launchDisabledReason={launchDisabledReason}
            launchTargetLabel={launchTargetLabel}
            pendingAction={pendingAction}
            includeRecent={layout !== null}
            onStartSession={onStartSession}
            onRequestNewSession={onRequestNewSession}
          />
        ) : null}
      </div>
    </header>
  );
}
