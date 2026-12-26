import { roomsOf } from "@shared/assistant-rooms";
import { describe, expect, it } from "vitest";
import { mail, ready } from "./mail-fixture";
import { buildStage, mailEvents, mailsFor, personLabel, replayEvents } from "./orchestra-model";

const NOW = new Date("2026-12-15T12:00:00.000Z").getTime();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

describe("mail to this app", () => {
  const jobs = (["pending", "in_progress", "blocked"] as const).map((status) => mail(status, { from: "duet", to: "mcw", status }));

  it("is nobody's load on the stage, and only an approval stands in front of me", () => {
    const stage = buildStage([...jobs, mail("ask", { from: "duet", to: "mcw", status: "review" })], NOW);
    expect(Object.values(stage.assistants).every((load) => load.held === 0)).toBe(true);
    expect(stage.letters.map((letter) => [letter.mail.title, letter.place])).toEqual([["ask", "me"]]);
    expect(stage.flows).toEqual([]);
  });

  it("flies no letter, is listed under its sender, makes no room, and has a name", () => {
    expect(mailEvents(ready([]), ready(jobs))).toEqual([]);
    expect(mailsFor(jobs, "duet")).toHaveLength(3);
    expect(mailsFor(jobs, "muse")).toEqual([]);
    expect(roomsOf(jobs)).toEqual([]);
    expect(personLabel("mcw")).toBe("MCW");
  });
});

describe("buildStage", () => {
  it("counts what each assistant holds", () => {
    const stage = buildStage(
      [
        mail("a"),
        mail("b"),
        mail("c", { status: "in_progress" }),
        mail("d", { status: "blocked" }),
        mail("e", { status: "review" }),
        mail("f", { status: "completed" }),
        mail("g", { status: "archived", archived: true }),
      ],
      NOW,
    );
    // 승인을 기다리는 일은 내 손에 있으므로 비서가 맡은 일로 세지 않는다.
    expect(stage.assistants.duet).toEqual({ unread: 2, working: 1, blocked: 1, held: 4 });
    expect(stage.assistants.muse).toEqual({ unread: 0, working: 0, blocked: 0, held: 0 });
  });

  it("counts a mail to everyone for the other three", () => {
    const { assistants } = buildStage([mail("a", { from: "pickle", to: "all" })], NOW);
    expect([assistants.pickle.unread, assistants.muse.unread, assistants.duet.unread, assistants.dots.unread]).toEqual([0, 1, 1, 1]);
  });

  it("counts the traffic of the last seven days on the line between two assistants, both ways", () => {
    const { links } = buildStage(
      [
        mail("a", { sentAt: ago(2) }),
        mail("b", { from: "duet", to: "muse", sentAt: ago(100), status: "completed" }),
        mail("c", { sentAt: ago(24 * 8) }),
      ],
      NOW,
    );
    expect(links).toHaveLength(6);
    expect(links.find((link) => link.a === "muse" && link.b === "duet")?.traffic).toBe(2);
    expect(links.filter((link) => link.traffic > 0)).toHaveLength(1);
  });

  it("puts each open mail where its state is, and leaves unread and finished ones off the stage", () => {
    const { letters, flows } = buildStage(
      [
        mail("unread"),
        mail("done", { status: "completed" }),
        mail("work1", { status: "in_progress", sentAt: ago(5) }),
        mail("work2", { status: "in_progress", from: "dots", sentAt: ago(3) }),
        mail("stuck", { status: "blocked" }),
        mail("ask1", { status: "review", sentAt: ago(9) }),
        mail("ask2", { status: "review", sentAt: ago(1) }),
      ],
      NOW,
    );
    expect(letters.map((letter) => [letter.mail.title, letter.place, letter.index, letter.count])).toEqual([
      ["work1", "orbit", 0, 2],
      ["work2", "orbit", 1, 2],
      ["stuck", "line", 0, 1],
      ["ask1", "me", 0, 2],
      ["ask2", "me", 1, 2],
    ]);
    expect(flows).toEqual([
      { from: "muse", to: "duet" },
      { from: "dots", to: "duet" },
    ]);
  });

  it("spaces several blocked mails on one line apart", () => {
    const { letters } = buildStage([mail("a", { status: "blocked" }), mail("b", { status: "blocked" }), mail("c", { from: "dots", status: "blocked" })], NOW);
    expect(letters.map((letter) => [letter.index, letter.count])).toEqual([[0, 2], [1, 2], [0, 1]]);
  });

  it("brings an unread mail to me when its sender wrote that it needs my approval", () => {
    const sections = [{ heading: "사용자 승인 필요 여부", body: "- 필요: 결제 전 승인" }];
    const { letters, assistants } = buildStage([mail("a", { to: "pickle", sections })], NOW);
    expect(letters).toMatchObject([{ place: "me", to: "pickle" }]);
    expect(assistants.pickle.unread).toBe(1);
  });

  it("counts my mail as unread for its receiver and leaves the lines between assistants alone", () => {
    const { assistants, links } = buildStage([mail("a", { from: "jinmin", sentAt: ago(1) })], NOW);
    expect(assistants.duet).toEqual({ unread: 1, working: 0, blocked: 0, held: 1 });
    expect(links.every((link) => link.traffic === 0)).toBe(true);
  });

  it("takes my mail off the assistant's hands once its answer came", () => {
    const sent = (status: "pending" | "in_progress" | "blocked") => mail(status, { from: "jinmin", status, taskId: `20261215-100000-${status}` });
    const reply = (status: string) => mail(`re-${status}`, { from: "duet", to: "jinmin", status: "completed", parentTask: `20261215-100000-${status}` });
    const open = [sent("pending"), sent("in_progress")];
    expect(buildStage(open, NOW).assistants.duet).toEqual({ unread: 1, working: 1, blocked: 0, held: 2 });
    const answered = buildStage([...open, reply("pending"), reply("in_progress")], NOW);
    expect(answered.assistants.duet).toEqual({ unread: 0, working: 0, blocked: 0, held: 0 });
    expect(answered.letters).toEqual([]);
    // 막혔다고 적힌 것은 답이 있어도 내가 풀어야 한다.
    expect(buildStage([sent("blocked"), reply("blocked")], NOW).assistants.duet.blocked).toBe(1);
  });

  it("keeps a mail between names it does not know off the stage", () => {
    expect(buildStage([mail("x", { from: "codex", to: "someone", status: "review" })], NOW).letters).toEqual([]);
  });

  it("still shows work an unknown sender gave to an assistant", () => {
    const { letters, flows, assistants } = buildStage([mail("x", { from: "codex", status: "in_progress" })], NOW);
    expect(assistants.duet.working).toBe(1);
    expect(letters[0]).toMatchObject({ place: "orbit", from: null, to: "duet" });
    expect(flows).toEqual([]);
  });
});

describe("lists", () => {
  it("shows the latest movement first, for one assistant when one is chosen", () => {
    const mails = [
      mail("a", { sentAt: ago(5) }),
      mail("b", { sentAt: ago(9), updatedAt: ago(1) }),
      mail("c", { from: "pickle", to: "dots", sentAt: ago(2) }),
      mail("d", { from: "pickle", to: "all", sentAt: ago(3) }),
    ];
    expect(mailsFor(mails, null).map((item) => item.title)).toEqual(["b", "c", "d", "a"]);
    expect(mailsFor(mails, "duet").map((item) => item.title)).toEqual(["b", "d", "a"]);
  });

  it("names everyone, me, an assistant and a stranger", () => {
    expect([personLabel("all"), personLabel("jinmin"), personLabel("duet"), personLabel("codex")]).toEqual(["모두", "나", "Claude Duet", "codex"]);
  });
});

describe("mailEvents", () => {
  it("is quiet for the first read, a lost folder and another folder", () => {
    const some = ready([mail("a")]);
    expect(mailEvents(null, some)).toEqual([]);
    expect(mailEvents({ ...some, state: "missing", folder: null, mails: [] }, some)).toEqual([]);
    expect(mailEvents(some, { ...some, state: "missing", folder: null, mails: [] })).toEqual([]);
    expect(mailEvents(ready([], { folder: "E:\\mail" }), some)).toEqual([]);
  });

  it("sends a new mail from its sender and returns a finished one", () => {
    const open = mail("a", { status: "in_progress" });
    const done = { ...open, status: "completed" as const, archived: true };
    expect(mailEvents(ready([]), ready([open]))).toEqual([{ kind: "sent", from: "muse", to: "duet", file: open.file }]);
    expect(mailEvents(ready([open]), ready([done]))).toEqual([{ kind: "done", from: "duet", to: "muse", file: open.file }]);
    expect(mailEvents(ready([done]), ready([{ ...done, status: "archived" }]))).toEqual([]);
  });

  it("ignores finished mail that only now appears, and senders it cannot draw", () => {
    expect(mailEvents(ready([]), ready([mail("a", { status: "completed" })]))).toEqual([]);
    expect(mailEvents(ready([]), ready([mail("a", { from: "codex" })]))).toEqual([]);
  });

  it("sends a mail to everyone three ways, and caps a flood", () => {
    expect(mailEvents(ready([]), ready([mail("a", { from: "pickle", to: "all" })])).map((event) => event.to)).toEqual(["muse", "duet", "dots"]);
    const flood = Array.from({ length: 30 }, (_, index) => mail(`t${index}`));
    expect(mailEvents(ready([]), ready(flood))).toHaveLength(6);
  });
});

describe("replayEvents", () => {
  it("replays the last day in order, with the finish as its own event", () => {
    const mails = [
      mail("old", { sentAt: ago(30), updatedAt: ago(2), status: "completed" }),
      mail("new", { sentAt: ago(5) }),
      mail("ancient", { sentAt: ago(50), updatedAt: ago(40), status: "completed" }),
    ];
    expect(replayEvents(mails, NOW).map((event) => [event.kind, event.from, event.to, (NOW - event.at) / 3_600_000])).toEqual([
      ["sent", "muse", "duet", 5],
      ["done", "duet", "muse", 2],
    ]);
  });

  it("leaves out mail whose time is only a date", () => {
    expect(replayEvents([mail("a", { sentAt: ago(5), sentAtExact: false })], NOW)).toEqual([]);
  });
});
