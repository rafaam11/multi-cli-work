import { describe, expect, it } from "vitest";
import { attentionItems } from "./assistant-attention";
import { keepsArchived, RECENT_DAYS, recentMails, ROOM_DAYS } from "./assistant-rooms";
import type { AssistantMail } from "./assistant-types";

const NOW = new Date(2026, 11, 15, 12).getTime();

function mail(file: string, patch: Partial<AssistantMail> = {}): AssistantMail {
  return {
    file,
    archived: false,
    taskId: null,
    parentTask: null,
    from: "jinmin",
    to: "duet",
    status: "completed",
    priority: null,
    title: "일감",
    sentAt: "2026-12-15T00:00:00.000Z",
    sentAtExact: true,
    updatedAt: "2026-12-15T00:00:00.000Z",
    sections: [],
    ...patch,
  };
}

describe("how long archived mail is kept", () => {
  it("counts whole days by the date in the name", () => {
    expect(keepsArchived("2026-12-07-dots-to-pickle-a.md", RECENT_DAYS, NOW)).toBe(true);
    expect(keepsArchived("2026-12-06-dots-to-pickle-a.md", RECENT_DAYS, NOW)).toBe(false);
    expect(keepsArchived("2026-11-15-jinmin-to-duet-a.md", ROOM_DAYS, NOW)).toBe(true);
    expect(keepsArchived("2026-11-14-jinmin-to-duet-a.md", ROOM_DAYS, NOW)).toBe(false);
  });

  it("leaves old archived mail out of the recent list, but never mail still in the inbox", () => {
    const recent = mail("2026-12-07-jinmin-to-duet-a.md", { archived: true });
    const old = mail("2026-11-25-jinmin-to-duet-b.md", { archived: true });
    const waiting = mail("2026-10-16-jinmin-to-duet-c.md", { status: "pending" });
    expect(recentMails([recent, old, waiting], NOW)).toEqual([recent, waiting]);
  });

  it("does not call me back to an answer that was filed weeks ago", () => {
    const at = "2026-11-25T03:00:00.000Z";
    const filed = { archived: true, from: "duet", to: "jinmin", sentAt: at, updatedAt: at };
    const answers = [
      mail("2026-11-25-duet-to-jinmin-a.md", { ...filed, status: "archived" }),
      mail("2026-11-25-duet-to-jinmin-b.md", {
        ...filed,
        sections: [{ heading: "사용자 승인 필요 여부", body: "- 필요: 발행 전 승인" }],
      }),
    ];
    expect(attentionItems(answers, NOW)).toEqual([]);
  });
});
