import { useState } from "react";
import { ChevronDown, ChevronRight, Eye, EyeOff, GitBranch } from "lucide-react";
import type { RemoteSessionSummary, RemoteShelf } from "@shared/remote-types";
import { AgentIcon } from "../../brand-icons";
import { SHELF_TEXT } from "../../shelves";
import { groupSessionsByPath, shortPath } from "../session-groups";
import { isAwaiting } from "../session-list-model";
import { relativeTime } from "./relative-time";
import { SHORT_STATUS } from "./short-status";
import "./session-list.css";

export { relativeTime } from "./relative-time";
export { SHORT_STATUS } from "./short-status";

export interface SessionListProps {
  variant: "phone" | "rail" | "desk";
  hostId: string;
  sessions: RemoteSessionSummary[];
  activeId: string | null;
  waitingOnly: boolean;
  now?: number;
  onSelect(sessionId: string): void;
  onMoveShelf?(sessionId: string, shelf: RemoteShelf): void;
}

const ICON_SIZE = { phone: 15, rail: 14, desk: 13 } as const;
/** 숨김 칸은 처음에 접혀 있어서 다른 키(접힘)와 달리 "펼침"을 기억한다. 옛 SessionGroups와 같은 키. */
const HIDDEN_KEY = "open:hidden";

function readCollapsed(storageKey: string): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** 목록에 보이는 순서(숨김 제외) — Ctrl+Tab·Ctrl+숫자가 쓴다. 호스트 순서를 폴더별로 묶은 그대로다. */
export function listOrder(sessions: RemoteSessionSummary[]): string[] {
  return groupSessionsByPath(sessions.filter((session) => !session.hidden)).flatMap((project) =>
    project.paths.flatMap((path) => path.sessions.map((session) => session.id)),
  );
}

/**
 * 폰·레일·데스크가 같이 쓰는 촘촘한 한 줄 세션 목록. 묶음 안 순서는 호스트가 보낸 그대로라
 * 대기 세션도 위로 올리지 않고 왼쪽 띠로만 표시한다. 스크롤은 이 목록의 `.sl-scroll`만 한다.
 */
export function SessionList({
  variant,
  hostId,
  sessions,
  activeId,
  waitingOnly,
  now,
  onSelect,
  onMoveShelf,
}: SessionListProps) {
  const storageKey = `mcw.drawer.${hostId}`;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => readCollapsed(storageKey));
  const toggle = (key: string) => {
    const next = { ...collapsed, [key]: !collapsed[key] };
    setCollapsed(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* 사생활 보호 모드. */
    }
  };
  const clock = now ?? Date.now();
  const keep = (session: RemoteSessionSummary) => !waitingOnly || isAwaiting(session.status);
  // 지금 보고 있는 세션이면 숨김이라도 제자리에 둔다.
  const shown = sessions.filter((session) => (!session.hidden || session.id === activeId) && keep(session));
  const hidden = sessions.filter((session) => session.hidden && session.id !== activeId && keep(session));
  const hiddenOpen = collapsed[HIDDEN_KEY] === true;
  const iconSize = ICON_SIZE[variant];

  const row = (session: RemoteSessionSummary, shelf: RemoteShelf) => {
    const waiting = isAwaiting(session.status);
    const time = relativeTime(session.updatedAt, clock);
    return (
      <li key={session.id} className="sl-item">
        <button
          type="button"
          className={["sl-row", waiting ? "sl-waiting" : ""].filter(Boolean).join(" ")}
          aria-current={session.id === activeId ? "true" : undefined}
          onClick={() => onSelect(session.id)}
        >
          <span className={`m-dot m-dot-${session.status}`} aria-hidden="true" />
          <AgentIcon agent={{ id: session.kind, label: session.kind, icon: session.kind, accentColor: null }} size={iconSize} />
          <span className="sl-name" title={session.label}>
            {session.label}
          </span>
          {session.worktreeBranch ? (
            <span className="sl-branch" title={session.worktreeBranch}>
              <GitBranch size={10} aria-hidden="true" />
              {session.worktreeBranch}
            </span>
          ) : null}
          <span className={`sl-status m-status-${session.status}`}>{SHORT_STATUS[session.status]}</span>
          {time ? <span className="sl-time">{time}</span> : null}
        </button>
        {onMoveShelf ? (
          <button
            type="button"
            className="sl-shelf"
            aria-label={`${session.label} ${SHELF_TEXT[shelf].move}`}
            title={SHELF_TEXT[shelf].moveTitle}
            onClick={() => onMoveShelf(session.id, shelf === "active" ? "hidden" : "active")}
          >
            {shelf === "active" ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
          </button>
        ) : null}
      </li>
    );
  };

  return (
    <div className={`sl sl-${variant}`}>
      <ul className="sl-scroll" role="list" aria-label="세션 목록">
        {groupSessionsByPath(shown).map((project) => {
          const count = project.paths.reduce((total, path) => total + path.sessions.length, 0);
          const closed = collapsed[project.key];
          return (
            <li key={project.key} className="sl-group">
              <button
                type="button"
                className="sl-head"
                aria-expanded={!closed}
                title={project.root}
                onClick={() => toggle(project.key)}
              >
                {closed ? <ChevronRight size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                <span className="sl-head-name">{project.label}</span>
                <span className="sl-count">{count}</span>
              </button>
              {closed ? null : (
                <ul className="sl-rows" role="list" aria-label={project.label}>
                  {project.paths.map((path) => {
                    const pathClosed = collapsed[path.key];
                    return (
                      <li key={path.key} className="sl-path">
                        {project.paths.length > 1 ? (
                          <button
                            type="button"
                            className="sl-head sl-head-path"
                            aria-expanded={!pathClosed}
                            title={path.label}
                            onClick={() => toggle(path.key)}
                          >
                            {pathClosed ? <ChevronRight size={11} aria-hidden="true" /> : <ChevronDown size={11} aria-hidden="true" />}
                            <span className="sl-head-name">{shortPath(path.label)}</span>
                          </button>
                        ) : null}
                        {pathClosed ? null : (
                          <ul className="sl-rows" role="list" aria-label={path.label}>
                            {path.sessions.map((session) => row(session, session.hidden ? "hidden" : "active"))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
        {shown.length === 0 && hidden.length === 0 ? (
          <li className="sl-empty">{waitingOnly ? "기다리는 세션이 없습니다" : "열려 있는 세션이 없습니다"}</li>
        ) : null}
        {hidden.length > 0 ? (
          <li className="sl-group sl-hidden">
            <button
              type="button"
              className="sl-head"
              aria-expanded={hiddenOpen}
              onClick={() => toggle(HIDDEN_KEY)}
            >
              {hiddenOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              <span className="sl-head-name">{`${SHELF_TEXT.hidden.name} ${hidden.length}`}</span>
            </button>
            {hiddenOpen ? <ul className="sl-rows" role="list" aria-label={SHELF_TEXT.hidden.name}>{hidden.map((session) => row(session, "hidden"))}</ul> : null}
          </li>
        ) : null}
      </ul>
    </div>
  );
}
