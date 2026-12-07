import type { TerminalSessionView } from "@shared/api-types";
import type { SlotViewState } from "@shared/app-state-types";
import type { Shelves } from "./shelves";
import { appendSession, removeSession } from "./slot-view";

/** ✓(완료) 표시가 붙은 세션의 id. ✓ 세션은 숨김에만 산다. */
export function doneSessionIds(sessions: readonly TerminalSessionView[]): Set<string> {
  return new Set(sessions.filter((session) => session.followUp === "done").map((session) => session.id));
}

/** 작업공간에 있는 ✓ 패인을 숨김 끝으로 옮긴다. 옮길 것이 없으면 받은 객체를 그대로 돌려준다. */
export function settleDoneOnShelves(shelves: Shelves, done: ReadonlySet<string>): Shelves {
  let { active, hidden } = shelves;
  let changed = false;
  for (const id of shelves.active.slots) {
    if (id === null || !done.has(id)) continue;
    active = removeSession(active, id);
    hidden = appendSession(hidden, id);
    changed = true;
  }
  return changed ? { active, hidden } : shelves;
}

/** 모든 폴더 그리드에서 ids를 뺀다. 바뀐 그리드가 없으면 받은 객체를, 안 바뀐 그리드는 같은 객체를 돌려준다. */
export function dropFromFolderViews(
  views: Record<string, SlotViewState>,
  ids: ReadonlySet<string>,
): Record<string, SlotViewState> {
  let changed = false;
  const next: Record<string, SlotViewState> = {};
  for (const [key, view] of Object.entries(views)) {
    let result = view;
    for (const id of ids) result = removeSession(result, id);
    if (result !== view) changed = true;
    next[key] = result;
  }
  return changed ? next : views;
}

/** 폴더 그리드가 따라잡을 세션: matches에 맞고 ✓가 아닌 것, 최근 활동 순. */
export function folderCatchUpIds(
  sessions: readonly TerminalSessionView[],
  matches: (session: TerminalSessionView) => boolean,
): string[] {
  return sessions
    .filter((session) => session.followUp !== "done" && matches(session))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map((session) => session.id);
}
