import type { TerminalSessionView } from "@shared/api-types";
import type { SlotViewState } from "@shared/app-state-types";
import type { SessionFollowUp } from "@shared/follow-up";
import { describe, expect, it } from "vitest";
import { doneSessionIds, dropFromFolderViews, folderCatchUpIds, settleDoneOnShelves } from "./follow-up-shelves";

function view(...slots: string[]): SlotViewState {
  return { layoutId: "auto", slots };
}

function session(id: string, updatedAt: string, followUp?: SessionFollowUp): TerminalSessionView {
  return { id, updatedAt, ...(followUp ? { followUp } : {}) } as TerminalSessionView;
}

describe("follow-up shelves", () => {
  it("collects the ids of done sessions", () => {
    const ids = doneSessionIds([session("a", "1", "done"), session("b", "2", "continue"), session("c", "3")]);
    expect([...ids]).toEqual(["a"]);
  });

  it("moves done panes from 작업공간 to the end of 숨김", () => {
    const result = settleDoneOnShelves({ active: view("a", "b", "c"), hidden: view("d") }, new Set(["b"]));
    expect(result.active.slots).toEqual(["a", "c"]);
    expect(result.hidden.slots).toEqual(["d", "b"]);
    expect(result.hidden.layoutId).toBe("auto");
  });

  it("returns the same shelves when no done pane is on 작업공간", () => {
    const input = { active: view("a", "b", "c"), hidden: view("d") };
    expect(settleDoneOnShelves(input, new Set(["d"]))).toBe(input);
    expect(settleDoneOnShelves(input, new Set(["x"]))).toBe(input);
  });

  it("takes ids out of every folder grid and keeps untouched grids", () => {
    const input = { p: view("a", "b"), q: view("c") };
    const result = dropFromFolderViews(input, new Set(["b"]));
    expect(result.p!.slots).toEqual(["a"]);
    expect(result.q).toBe(input.q);
    expect(dropFromFolderViews(input, new Set(["z"]))).toBe(input);
  });

  it("catches folder grids up on recent sessions without done ones", () => {
    const sessions = [
      session("1시", "2026-07-11T01:00:00.000Z", "continue"),
      session("3시", "2026-07-11T03:00:00.000Z"),
      session("2시", "2026-07-11T02:00:00.000Z", "done"),
    ];
    expect(folderCatchUpIds(sessions, () => true)).toEqual(["3시", "1시"]);
  });
});
