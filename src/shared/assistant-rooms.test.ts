import { describe, expect, it } from "vitest";
import { attentionItems } from "./assistant-attention";
import { groupTime, SHARED_NOTE } from "./assistant-compose";
import { followUpFor, isSharedMail, keepsArchived, RECENT_DAYS, recentMails, ROOM_DAYS, roomOfMail, roomsOf, type Room } from "./assistant-rooms";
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

const G1 = "20261215-090000";
const G2 = "20261215-100000";
const G3 = "20261215-110000";

/** 앱으로 보낸 내 우편. `first`는 방의 첫 우편 번호다. */
function mine(group: string, to: string, first: string | null = null, patch: Partial<AssistantMail> = {}): AssistantMail {
  return mail(`2026-12-15-jinmin-to-${to}-${group}.md`, {
    to,
    taskId: `${group}-${to}`,
    parentTask: first,
    status: "pending",
    priority: "normal",
    title: `제목 ${group}`,
    sentAt: groupTime(group).toISOString(),
    sections: [{ heading: "요청 사항", body: `할 말 ${group}` }],
    ...patch,
  });
}

/** 비서의 답. `hour`는 이 PC의 시각이다. */
function answer(from: string, parentTask: string | null, hour: number, patch: Partial<AssistantMail> = {}): AssistantMail {
  const at = new Date(2026, 11, 15, hour).toISOString();
  return mail(`2026-12-15-${from}-to-jinmin-${hour}.md`, { from, to: "jinmin", parentTask, sentAt: at, updatedAt: at, ...patch });
}

const files = (room: Room) =>
  room.entries.map((entry) => (entry.kind === "mine" ? entry.group : entry.mail.file.slice("2026-12-15-".length, -3)));

describe("roomsOf", () => {
  it("makes one room of what I sent to several assistants at once", () => {
    const [room, ...rest] = roomsOf([mine(G1, "dots"), mine(G1, "duet", null, { priority: "high" })]);
    expect(rest).toEqual([]);
    expect(room).toMatchObject({ id: G1, title: `제목 ${G1}`, assistants: ["duet", "dots"], lastTo: ["duet", "dots"], asked: 2, answered: 0, cut: false });
    expect(room.lastAt).toBe(groupTime(G1).toISOString());
    expect(room.entries).toMatchObject([{ kind: "mine", group: G1, message: `할 말 ${G1}`, urgent: true, deliveries: [{ assistant: "duet" }, { assistant: "dots" }] }]);
  });

  it("keeps the room together when its first mail is gone", () => {
    const [room, ...rest] = roomsOf([mine(G3, "duet", `${G1}-duet`), mine(G2, "duet", `${G1}-duet`)]);
    expect(rest).toEqual([]);
    expect(room).toMatchObject({ id: G1, title: `제목 ${G2}`, cut: true });
    expect(files(room)).toEqual([G2, G3]);
  });

  it("shows the note left in place of words that were too long to send along", () => {
    const sections = [{ heading: "본문", body: "본문은 PC에서 볼 수 있습니다." }];
    const [room] = roomsOf([mail("a.md", { taskId: "20261215-120000-duet", sections })]);
    expect(room!.entries[0]).toMatchObject({ kind: "mine", message: "본문은 PC에서 볼 수 있습니다." });
  });

  it("makes no room of mail I wrote by hand or mail an assistant started", () => {
    expect(roomsOf([mail("2026-12-15-jinmin-to-duet-a.md"), mail("2026-12-15-muse-to-jinmin-b.md", { from: "muse", to: "jinmin" })])).toEqual([]);
  });

  it("puts the room with the latest word first", () => {
    const mails = [mine(G1, "duet"), mine(G2, "dots")];
    expect(roomsOf(mails).map((room) => room.id)).toEqual([G2, G1]);
    expect(roomsOf([...mails, answer("duet", `${G1}-duet`, 11)]).map((room) => room.id)).toEqual([G1, G2]);
  });

  it("counts a mail once while it is being moved to the archive", () => {
    const inbox = mine(G1, "duet");
    const [room] = roomsOf([inbox, { ...inbox, archived: true, status: "completed", updatedAt: "2026-12-15T09:00:00.000Z" }]);
    expect(room.entries).toMatchObject([{ deliveries: [{ assistant: "duet", mail: { archived: true } }] }]);
  });
});

describe("answers in a room", () => {
  const first = [mine(G1, "duet"), mine(G1, "dots")];
  const joined = mine(G2, "muse", `${G1}-duet`);

  it("belongs to the words whose number it names", () => {
    const [room] = roomsOf([...first, mine(G2, "duet", `${G1}-duet`), answer("duet", `${G2}-duet`, 11)]);
    expect(files(room)).toEqual([G1, G2, "duet-to-jinmin-11"]);
    expect(room.entries[2]).toMatchObject({ kind: "answer", assistant: "duet", saying: { group: G2 } });
  });

  it("stays in the room but answers no words when it names another assistant's mail", () => {
    const [room] = roomsOf([...first, joined, answer("muse", `${G1}-duet`, 11)]);
    expect(room.entries[2]).toMatchObject({ kind: "answer", assistant: "muse", saying: null });
    expect(room).toMatchObject({ asked: 3, answered: 0 });
  });

  it("is left out when the assistant never got mail here, or when it names nothing", () => {
    const [room] = roomsOf([...first, answer("pickle", `${G1}-duet`, 11), answer("duet", null, 11), answer("duet", "20261215-001", 12)]);
    expect(files(room)).toEqual([G1]);
  });

  it("stays when it answers a first mail that is gone", () => {
    const [room] = roomsOf([mine(G2, "duet", `${G1}-duet`), answer("duet", `${G1}-duet`, 9)]);
    expect(files(room)).toEqual(["duet-to-jinmin-9", G2]);
    expect(room.entries[0]).toMatchObject({ kind: "answer", saying: null });
    expect(room).toMatchObject({ answered: 0, cut: true });
  });

  it("counts by the last mail each assistant got", () => {
    const mails = [...first, answer("duet", `${G1}-duet`, 9), mine(G2, "duet", `${G1}-duet`)];
    const [room] = roomsOf(mails);
    expect(room).toMatchObject({ asked: 2, answered: 0, lastTo: ["duet"] });
    expect(roomsOf([...mails, answer("duet", `${G2}-duet`, 11)])[0]).toMatchObject({ asked: 2, answered: 1 });
  });

  it("marks mail I wrote past", () => {
    const [room] = roomsOf([...first, mine(G2, "duet", `${G1}-duet`)]);
    expect(room.entries).toMatchObject([
      { deliveries: [{ assistant: "duet", followedUp: true, replies: [] }, { assistant: "dots", followedUp: false }] },
      { deliveries: [{ assistant: "duet", followedUp: false }] },
    ]);
  });
});

describe("the order of a room", () => {
  const second = mine(G2, "duet", `${G1}-duet`);

  it("never puts an answer before the words it answers", () => {
    const dayOnly = answer("duet", `${G2}-duet`, 0, { sentAtExact: false });
    const [room] = roomsOf([mine(G1, "duet"), second, mine(G3, "duet", `${G1}-duet`), dayOnly]);
    expect(files(room)).toEqual([G1, G2, "duet-to-jinmin-0", G3]);
  });

  it("never puts an answer before the first mail its assistant got", () => {
    const dayOnly = answer("muse", `${G1}-duet`, 0, { sentAtExact: false });
    const [room] = roomsOf([mine(G1, "duet"), mine(G2, "muse", `${G1}-duet`), dayOnly]);
    expect(files(room)).toEqual([G1, G2, "muse-to-jinmin-0"]);
    expect(room).toMatchObject({ lastAt: groupTime(G2).toISOString(), lastAtExact: false });
  });

  it("puts my words first at the same time and does not move when an answer is edited", () => {
    const same = answer("duet", `${G1}-duet`, 10);
    const order = [G1, G2, "duet-to-jinmin-10"];
    expect(files(roomsOf([same, second, mine(G1, "duet")])[0])).toEqual(order);
    expect(files(roomsOf([{ ...same, updatedAt: "2026-12-20T00:00:00.000Z" }, second, mine(G1, "duet")])[0])).toEqual(order);
  });
});

describe("roomOfMail", () => {
  it("finds the room of my mail and of an answer", () => {
    const own = mine(G2, "duet", `${G1}-duet`);
    const reply = answer("duet", `${G2}-duet`, 11);
    const byHand = mail("2026-12-15-jinmin-to-duet-a.md");
    const rooms = roomsOf([mine(G1, "duet"), own, reply, byHand, mine(G3, "dots")]);
    expect(roomOfMail(own, rooms)?.id).toBe(G1);
    expect(roomOfMail(reply, rooms)?.id).toBe(G1);
    expect(roomOfMail(byHand, rooms)).toBeNull();
  });
});

describe("followUpFor", () => {
  const first = [mine(G1, "dots"), mine(G1, "duet")];
  const answers = [answer("duet", `${G1}-duet`, 9), answer("dots", `${G1}-dots`, 9)];

  it("names only what this assistant and I wrote, oldest first", () => {
    const mails = [...first, ...answers, mine(G2, "duet", `${G1}-duet`)];
    expect(followUpFor(mails, G1, "duet", null)).toEqual({
      parent: `${G1}-duet`,
      files: [`2026-12-15-jinmin-to-duet-${G1}.md`, "2026-12-15-duet-to-jinmin-9.md", `2026-12-15-jinmin-to-duet-${G2}.md`],
    });
    expect(followUpFor(mails, G1, "dots", null)?.parent).toBe(`${G1}-dots`);
  });

  it("gives an assistant who joins later the first number in our order", () => {
    expect(followUpFor([...first, ...answers], G1, "muse", null)).toEqual({ parent: `${G1}-duet`, files: null });
    expect(followUpFor([mine(G1, "pickle"), mine(G1, "dots")], G1, "muse", null)?.parent).toBe(`${G1}-dots`);
  });

  it("keeps the number when the first mail is gone", () => {
    expect(followUpFor([mine(G2, "muse", `${G1}-duet`)], G1, "muse", null)).toEqual({
      parent: `${G1}-duet`,
      files: [`2026-12-15-jinmin-to-muse-${G2}.md`],
    });
  });

  it("leaves out the mail that is being sent again, and its answer", () => {
    const again = [...first, mine(G2, "muse", `${G1}-duet`), answer("muse", `${G2}-muse`, 11)];
    expect(followUpFor(again, G1, "muse", G2)).toEqual({ parent: `${G1}-duet`, files: null });
  });

  it("is null when the room has no mail left", () => {
    expect(followUpFor(first, G3, "duet", null)).toBeNull();
    expect(followUpFor([], G1, "duet", null)).toBeNull();
  });
});

describe("followUpFor a shared room", () => {
  const first = [mine(G1, "dots"), mine(G1, "duet")];
  const answers = [answer("duet", `${G1}-duet`, 9), answer("dots", `${G1}-dots`, 10)];
  // 한 말풍선 안에서는 비서 순서(듀엣, 닷츠, 뮤즈, 피클)다.
  const all = [
    `2026-12-15-jinmin-to-duet-${G1}.md`,
    `2026-12-15-jinmin-to-dots-${G1}.md`,
    "2026-12-15-duet-to-jinmin-9.md",
    "2026-12-15-dots-to-jinmin-10.md",
  ];

  it("names every mail in the room, other assistants' answers too, oldest first", () => {
    expect(followUpFor([...first, ...answers], G1, "duet", null, true)).toEqual({ parent: `${G1}-duet`, files: all, shared: true });
  });

  it("gives an assistant who joins later the whole room instead of nothing", () => {
    expect(followUpFor([...first, ...answers], G1, "muse", null, true)).toEqual({ parent: `${G1}-duet`, files: all, shared: true });
  });

  it("stays the same when it is sent again", () => {
    const again = [...first, ...answers, mine(G2, "muse", `${G1}-duet`), answer("muse", `${G2}-muse`, 11)];
    expect(followUpFor(again, G1, "muse", G2, true)).toEqual({ parent: `${G1}-duet`, files: all, shared: true });
  });

  it("does not change what a room that is not shared names", () => {
    expect(followUpFor([...first, ...answers], G1, "muse", null, false)).toEqual({ parent: `${G1}-duet`, files: null });
  });
});

describe("shared sayings", () => {
  const sharedSection = { heading: "현재까지 확인한 내용", body: `${SHARED_NOTE} 이 방에서 다른 비서와 주고받은 우편도 아래 관련 자료에 있으니 읽고 이어서 답한다.` };

  it("knows shared mail by the sentence it was written with", () => {
    expect(isSharedMail({ sections: [sharedSection] })).toBe(true);
    expect(isSharedMail({ sections: [{ heading: "현재까지 확인한 내용", body: "같은 방에서 이어 말하는 우편이다." }] })).toBe(false);
    expect(isSharedMail({ sections: [{ heading: "요청 사항", body: SHARED_NOTE }] })).toBe(false);
  });

  it("marks only the saying that was sent shared", () => {
    const plain = mine(G1, "duet");
    const shared = mine(G2, "duet", `${G1}-duet`, { sections: [{ heading: "요청 사항", body: "이어서" }, sharedSection] });
    const [room] = roomsOf([plain, shared]);
    expect(room.entries.map((entry) => entry.kind === "mine" && entry.shared)).toEqual([false, true]);
  });
});
