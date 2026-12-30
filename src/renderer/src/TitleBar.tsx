import { ChevronRight, Copy, House, Minus, Search, Settings, Square, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { TitleBarEntry, TitleBarMenu } from "./title-bar-menu";
import { useDismissable } from "./use-dismissable";

interface TitleBarProps {
  /** 홈 대시보드가 열려 있다. */
  isHome: boolean;
  onOpenHome(): void;
  menus: TitleBarMenu[];
  onAction(id: string): void;
  /** The 업무 프로젝트 the command centre names, when the open folder belongs to one. */
  workProjectName: string | null;
  folderName: string | null;
  /** How many off-screen sessions are waiting for the user, by what they wait for. */
  waiting: TitleBarWaiting;
  onQuickOpen(): void;
  onOpenSettings(): void;
  /** 기다리는 세션으로 간다 — 주의 표시를 누를 때. */
  onJumpToWaiting?(): void;
  /** 창 버튼 왼쪽에 놓이는 구독 사용량 게이지. */
  usageGauge?: ReactNode;
  /** 사용량 게이지 왼쪽의 CPU·RAM 막대. */
  systemGauge?: ReactNode;
}

export interface TitleBarWaiting {
  approval: number;
  input: number;
}

/** 승인이 입력보다 앞선다 — 사이드바·작업 표시줄과 같은 규칙. 기다리는 세션이 없으면 null. */
function waitingSummary(waiting: TitleBarWaiting): { tone: "approval" | "input"; text: string; label: string } | null {
  const parts: string[] = [];
  if (waiting.approval > 0) parts.push(`승인 ${waiting.approval}`);
  if (waiting.input > 0) parts.push(`입력 ${waiting.input}`);
  if (parts.length === 0) return null;
  const spoken = [
    waiting.approval > 0 ? `승인을 기다리는 세션 ${waiting.approval}개` : null,
    waiting.input > 0 ? `입력을 기다리는 세션 ${waiting.input}개` : null,
  ].filter(Boolean);
  return { tone: waiting.approval > 0 ? "approval" : "input", text: parts.join(" · "), label: spoken.join(", ") };
}

export function TitleBar({
  isHome,
  onOpenHome,
  menus,
  onAction,
  workProjectName,
  folderName,
  waiting,
  onQuickOpen,
  onOpenSettings,
  onJumpToWaiting,
  usageGauge,
  systemGauge,
}: TitleBarProps) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [maximized, setMaximized] = useState(false);
  const menuButtons = useRef(new Map<string, HTMLButtonElement>());

  const closeMenus = useCallback(() => {
    setOpenMenuId(null);
    setOpenSubmenuId(null);
  }, []);
  const menuBar = useDismissable(closeMenus);

  useEffect(() => {
    void window.multiCliWork.window
      .state()
      .then((state) => setMaximized(state.maximized))
      .catch(() => undefined);
    return window.multiCliWork.window.onStateChange((state) => setMaximized(state.maximized));
  }, []);

  /**
   * Focus, not an index, is the source of truth for where the keyboard is in a menu: the buttons are
   * already in the document in the order they are read, and `data-menu-list` says which list each
   * one belongs to, so an open submenu never steals its parent's arrow keys.
   */
  const moveFocus = (listId: string, delta: number) => {
    const items = [...(menuBar.current?.querySelectorAll<HTMLButtonElement>(`button[data-menu-list="${listId}"]`) ?? [])]
      .filter((item) => !item.disabled);
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = index === -1 ? (delta > 0 ? 0 : items.length - 1) : (index + delta + items.length) % items.length;
    items[next]?.focus();
  };

  const openMenu = (menuId: string) => {
    setOpenMenuId(menuId);
    setOpenSubmenuId(null);
    menuButtons.current.get(menuId)?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!openMenuId) return;
    const listId = openSubmenuId ?? openMenuId;
    const focused = document.activeElement as HTMLElement | null;

    if (event.key === "Escape") {
      event.preventDefault();
      if (openSubmenuId) {
        setOpenSubmenuId(null);
        menuBar.current?.querySelector<HTMLButtonElement>(`button[data-submenu-id="${openSubmenuId}"]`)?.focus();
        return;
      }
      const menuId = openMenuId;
      closeMenus();
      menuButtons.current.get(menuId)?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(listId, event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "ArrowRight" && focused?.dataset.submenuId) {
      event.preventDefault();
      setOpenSubmenuId(focused.dataset.submenuId);
      return;
    }
    if (event.key === "ArrowLeft" && openSubmenuId) {
      event.preventDefault();
      setOpenSubmenuId(null);
      menuBar.current?.querySelector<HTMLButtonElement>(`button[data-submenu-id="${openSubmenuId}"]`)?.focus();
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const index = menus.findIndex((menu) => menu.id === openMenuId);
      const step = event.key === "ArrowRight" ? 1 : -1;
      const next = menus[(index + step + menus.length) % menus.length];
      if (next) openMenu(next.id);
    }
  };

  // A submenu that has just opened should already have the keyboard, the way a flyout does.
  useEffect(() => {
    if (!openSubmenuId) return;
    menuBar.current?.querySelector<HTMLButtonElement>(`button[data-menu-list="${openSubmenuId}"]:not(:disabled)`)?.focus();
  }, [openSubmenuId, menuBar]);

  const renderEntry = (entry: TitleBarEntry, listId: string, index: number) => {
    if (entry.kind === "separator") {
      return <div key={`separator-${listId}-${index}`} className="title-bar-separator" role="separator" />;
    }
    if (entry.kind === "submenu") {
      const expanded = openSubmenuId === entry.id;
      return (
        <div className="title-bar-submenu-anchor" key={entry.id}>
          <button
            type="button"
            role="menuitem"
            data-menu-list={listId}
            data-submenu-id={entry.id}
            disabled={entry.disabled}
            aria-haspopup="menu"
            aria-expanded={expanded}
            onMouseEnter={() => {
              if (!entry.disabled) setOpenSubmenuId(entry.id);
            }}
            onClick={() => setOpenSubmenuId(expanded ? null : entry.id)}
          >
            <span className="title-bar-item-label">{entry.label}</span>
            <ChevronRight size={13} aria-hidden="true" />
          </button>
          {expanded ? (
            <div className="provider-menu title-bar-submenu" role="menu" aria-label={entry.label}>
              {entry.items.map((child, childIndex) => renderEntry(child, entry.id, childIndex))}
            </div>
          ) : null}
        </div>
      );
    }
    return (
      <button
        key={entry.id}
        type="button"
        role="menuitem"
        data-menu-list={listId}
        disabled={entry.disabled}
        onMouseEnter={() => {
          if (listId === openMenuId) setOpenSubmenuId(null);
        }}
        onClick={() => {
          closeMenus();
          onAction(entry.id);
        }}
      >
        <span className="title-bar-item-label">{entry.label}</span>
        {entry.shortcut ? <span className="title-bar-shortcut">{entry.shortcut}</span> : null}
      </button>
    );
  };

  const location = [workProjectName, folderName].filter((part): part is string => Boolean(part));
  const summary = waitingSummary(waiting);

  return (
    <div className="title-bar">
      <div className="title-bar-start">
        <h1 className="visually-hidden">멀티 터미널 작업기</h1>
        <button
          type="button"
          className="title-bar-home"
          onClick={onOpenHome}
          aria-current={isHome ? "page" : undefined}
          aria-label="홈 대시보드 열기"
        >
          <House size={14} aria-hidden="true" />
          홈
        </button>
        <div className="title-bar-menus" role="menubar" ref={menuBar} onKeyDown={handleKeyDown}>
          {menus.map((menu) => (
            <div className="title-bar-menu-anchor" key={menu.id}>
              <button
                type="button"
                role="menuitem"
                className={`title-bar-menu-button ${openMenuId === menu.id ? "open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={openMenuId === menu.id}
                ref={(node) => {
                  if (node) menuButtons.current.set(menu.id, node);
                  else menuButtons.current.delete(menu.id);
                }}
                // Once one menu is open the bar behaves like a menu bar: hovering switches.
                onMouseEnter={() => {
                  if (openMenuId && openMenuId !== menu.id) {
                    setOpenMenuId(menu.id);
                    setOpenSubmenuId(null);
                  }
                }}
                onClick={() => (openMenuId === menu.id ? closeMenus() : openMenu(menu.id))}
              >
                {menu.label}
              </button>
              {openMenuId === menu.id ? (
                <div className="provider-menu title-bar-dropdown" role="menu" aria-label={menu.label}>
                  {menu.entries.map((entry, index) => renderEntry(entry, menu.id, index))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
        {/* 자주 누르는 둘은 메뉴를 펼치지 않고 바로 닿게 둔다. 이름은 메뉴 항목과 같다. */}
        <div className="title-bar-tools">
          <button type="button" className="title-bar-tool" onClick={onQuickOpen} aria-label="빠른 열기" title="빠른 열기">
            <Search size={14} aria-hidden="true" />
          </button>
          <button type="button" className="title-bar-tool" onClick={onOpenSettings} aria-label="설정 열기" title="설정 열기">
            <Settings size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 가운데는 지금 어디에 있는지와, 화면 밖에서 나를 기다리는 세션 수만 말한다. 창을 끄는 손잡이기도 하다. */}
      <div className="title-bar-centre">
        <span className="title-bar-location" title={location.join(" / ") || undefined}>
          {location.length === 0 ? (
            "멀티 터미널 작업기"
          ) : (
            location.map((part, index) => (
              <span key={`${index}:${part}`} className={index === location.length - 1 ? "title-bar-location-here" : undefined}>
                {index > 0 ? <span aria-hidden="true"> / </span> : null}
                {part}
              </span>
            ))
          )}
        </span>
        {summary ? (
          <button
            type="button"
            className={`title-bar-waiting waiting-${summary.tone}`}
            aria-label={`${summary.label}. 다음 대기 세션으로 이동`}
            title="눌러서 다음 대기 세션으로"
            onClick={onJumpToWaiting}
          >
            {summary.text}
          </button>
        ) : null}
      </div>

      <div className="title-bar-gauges">
        {systemGauge}
        {usageGauge}
      </div>

      <div className="window-controls">
        <button type="button" aria-label="최소화" onClick={() => void window.multiCliWork.window.minimize()}>
          <Minus size={15} />
        </button>
        <button
          type="button"
          aria-label={maximized ? "이전 크기로 복원" : "최대화"}
          onClick={() => void window.multiCliWork.window.toggleMaximize()}
        >
          {maximized ? <Copy size={13} /> : <Square size={13} />}
        </button>
        <button
          type="button"
          className="window-close"
          aria-label="닫기"
          onClick={() => void window.multiCliWork.window.close()}
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
