import {
  Archive,
  ArrowUpFromLine,
  Brush,
  Cherry,
  Check,
  Copy,
  CornerDownRight,
  GitBranch,
  GitMerge,
  GitPullRequestArrow,
  History,
  Info,
  Pencil,
  RotateCcw,
  Tag,
  Trash2,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { useClampedMenuPosition } from "../context-menu-position";
import type { MenuChoice, MenuEntry, MenuIcon } from "./graph-menus";

const ICONS: Record<MenuIcon, LucideIcon> = {
  branch: GitBranch,
  checkout: CornerDownRight,
  "cherry-pick": Cherry,
  clean: Brush,
  copy: Copy,
  delete: Trash2,
  discard: Undo2,
  info: Info,
  merge: GitMerge,
  push: ArrowUpFromLine,
  rebase: GitPullRequestArrow,
  rename: Pencil,
  reset: History,
  revert: RotateCcw,
  stash: Archive,
  tag: Tag,
};

/** 켜고 끄는 항목. 그래프의 열 보이기·숨기기에 쓴다. */
export interface ToggleEntry {
  id: string;
  label: string;
  checked: boolean;
  toggle(): void;
}

export type OpenMenu = { x: number; y: number; label: string } & ({ entries: MenuEntry[] } | { toggles: ToggleEntry[] });

export function GraphMenu({ menu, onChoose, onClose }: { menu: OpenMenu; onChoose(choice: MenuChoice): void; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const position = useClampedMenuPosition(menu.x, menu.y, ref);

  useEffect(() => {
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector("button")?.focus();
    const outside = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener("mousedown", outside);
    window.addEventListener("wheel", outside, { passive: true });
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("wheel", outside);
      window.removeEventListener("blur", onClose);
      returnTo?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  const onKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape") return onClose();
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = [...(ref.current?.querySelectorAll("button") ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  };

  return (
    <div
      ref={ref}
      className="context-menu gg-menu"
      role="menu"
      aria-label={menu.label}
      style={{ "--context-menu-x": `${position.x}px`, "--context-menu-y": `${position.y}px` } as CSSProperties}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {"toggles" in menu
        ? menu.toggles.map((entry) => (
            <button key={entry.id} type="button" role="menuitemcheckbox" aria-checked={entry.checked} onClick={entry.toggle}>
              {entry.checked ? <Check size={14} /> : <span />}
              <span>{entry.label}</span>
            </button>
          ))
        : menu.entries.map((entry, index) => {
            if (entry === "separator") return <div key={`separator-${index}`} className="context-menu-separator" role="separator" />;
            const Icon = ICONS[entry.icon];
            return (
              <button
                key={entry.id}
                type="button"
                role="menuitem"
                className={entry.danger ? "danger-item" : undefined}
                onClick={() => {
                  onClose();
                  onChoose(entry.choice);
                }}
              >
                <Icon size={14} />
                <span>{entry.label}</span>
              </button>
            );
          })}
    </div>
  );
}
