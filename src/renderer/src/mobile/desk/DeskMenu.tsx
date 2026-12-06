import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, Ellipsis } from "lucide-react";

const ITEMS = '[role="menuitem"], [role="menuitemcheckbox"]';

interface DeskMenuProps {
  /** 여는 버튼과 메뉴의 이름 — "세션 메뉴", "호스트 메뉴". */
  label: string;
  open: boolean;
  onOpenChange(open: boolean): void;
  children: ReactNode;
}

/**
 * 원격 PC 창의 ⋯ 메뉴. 폰의 하단 시트(SessionMenu) 대신 버튼 아래 작은 목록으로 뜬다. 화살표로 항목을
 * 옮기고, Escape·바깥 누르기·Tab으로 닫힌다. 항목을 고른 뒤 닫는 것은 쓰는 쪽이 정한다 — 삭제 확인처럼
 * 메뉴 안에서 한 번 더 묻는 항목이 있다.
 */
export function DeskMenu({ label, open, onOpenChange, children }: DeskMenuProps) {
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(() => onOpenChange(false));
  closeRef.current = () => onOpenChange(false);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>(ITEMS)?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) closeRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      triggerRef.current?.focus();
      return;
    }
    if (event.key === "Tab") {
      onOpenChange(false);
      return;
    }
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const last = items.length - 1;
    const next =
      event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at <= 0 ? last : at - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : null;
    if (next === null) return;
    event.preventDefault();
    items[next]!.focus();
  };

  return (
    <span className="d-menu-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="d-icon"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        <Ellipsis size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div className="d-menu" role="menu" aria-label={label} ref={menuRef} onKeyDown={onKeyDown}>
          {children}
        </div>
      ) : null}
    </span>
  );
}

interface DeskMenuItemProps {
  onSelect(): void;
  children: ReactNode;
  /** 있으면 켜고 끄는 항목(menuitemcheckbox)이다. */
  checked?: boolean;
  danger?: boolean;
  /** 뒤에 붙는 작은 글 — 복사 결과 같은 것. */
  note?: ReactNode;
  /** 누르면 메뉴 안에 더 펼쳐지는 항목(삭제 확인)이면 펼쳐졌는지. */
  expanded?: boolean;
}

export function DeskMenuItem({ onSelect, children, checked, danger, note, expanded }: DeskMenuItemProps) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      aria-expanded={expanded}
      tabIndex={-1}
      className={danger ? "d-menu-item d-danger" : "d-menu-item"}
      onClick={onSelect}
    >
      <span className="d-menu-check" aria-hidden="true">
        {checked ? <Check size={12} /> : null}
      </span>
      <span className="d-menu-label">{children}</span>
      {note ? <span className="d-menu-note">{note}</span> : null}
    </button>
  );
}

export function DeskMenuSeparator() {
  return <span className="d-menu-sep" role="separator" />;
}
