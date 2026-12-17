// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { SendMailInput, SendMailOutcome } from "../../shared/assistant-compose";
import type { AssistantMail, AssistantSnapshot } from "../../shared/assistant-types";
import type { RemoteAssistantSnapshot } from "../../shared/remote-assistant-types";
import { INVALID, OMITTED, RemoteAssistantFeed, RESTARTED } from "./remote-assistant-feed";

const ID = "request-0001";
const INPUT: SendMailInput = { to: ["duet", "dots"], title: "일정 확인", message: "이번 주 일정을 알려 주세요.", urgent: false };
const OUTCOME: SendMailOutcome = {
  group: "20261217-090000",
  results: [
    { to: "duet", file: "2026-12-17-jinmin-to-duet-일정-확인.md", error: null },
    { to: "dots", file: "2026-12-17-jinmin-to-dots-일정-확인.md", error: null },
  ],
};

const mail = (file: string, sentAt: string, body: string): AssistantMail => ({
  file,
  archived: false,
  taskId: null,
  parentTask: null,
  from: "duet",
  to: "jinmin",
  status: "completed",
  priority: null,
  title: file,
  sentAt,
  sentAtExact: true,
  updatedAt: sentAt,
  sections: [{ heading: "본문", body }],
});

function setup(mails: AssistantMail[] = []) {
  let current: AssistantSnapshot = {
    state: "ready",
    folder: "G:/private/Handoff",
    writable: true,
    checkedAt: "2026-12-17T00:00:00.000Z",
    mails,
    broken: 0,
  };
  const send = vi.fn<(input: SendMailInput) => Promise<SendMailOutcome>>().mockResolvedValue(OUTCOME);
  const feed = new RemoteAssistantFeed({ enabled: () => true, snapshot: () => current, send, run: "r1" });
  const first = (): RemoteAssistantSnapshot => {
    const received: RemoteAssistantSnapshot[] = [];
    feed.subscribe((snapshot) => received.push(snapshot))();
    return received[0];
  };
  return { feed, send, first, replace: (next: Partial<AssistantSnapshot>) => { current = { ...current, ...next }; } };
}

describe("비서 목록", () => {
  it("leaves the folder out and adds the run", () => {
    const mails = [mail("a.md", "2026-12-16T00:00:00.000Z", "답")];
    expect(setup(mails).first()).toEqual({
      state: "ready",
      writable: true,
      checkedAt: "2026-12-17T00:00:00.000Z",
      mails,
      broken: 0,
      run: "r1",
    });
  });

  it("sends the new list to everyone who is still subscribed", () => {
    const { feed, replace } = setup();
    const staying = vi.fn();
    const leaving = vi.fn();
    feed.subscribe(staying);
    feed.subscribe(leaving)();
    replace({ state: "missing", writable: false });
    feed.changed();
    expect(staying).toHaveBeenCalledTimes(2);
    expect(staying.mock.lastCall?.[0]).toMatchObject({ state: "missing", writable: false });
    expect(leaving).toHaveBeenCalledTimes(1);
  });

  it("drops the older bodies past the limit", () => {
    const middle = mail("middle.md", "2026-12-15T00:00:00.000Z", "나".repeat(300_000));
    const newest = mail("new.md", "2026-12-16T00:00:00.000Z", "가".repeat(300_000));
    const old = mail("old.md", "2026-12-14T00:00:00.000Z", "다".repeat(300_000));
    const { mails } = setup([middle, newest, old]).first();
    expect(mails.map((entry) => entry.file)).toEqual(["middle.md", "new.md", "old.md"]);
    expect(mails[1].sections).toEqual(newest.sections);
    expect(mails[0].sections).toEqual([{ heading: "본문", body: OMITTED }]);
    expect(mails[2].sections).toEqual(mails[0].sections);
  });

  it("keeps dropping after the first body that does not fit", () => {
    const { mails } = setup([
      mail("1.md", "2026-12-16T00:00:00.000Z", "가".repeat(300_000)),
      mail("2.md", "2026-12-15T00:00:00.000Z", "나".repeat(300_000)),
      mail("3.md", "2026-12-14T00:00:00.000Z", "열 글자쯤 되는 답"),
    ]).first();
    expect(mails.map((entry) => entry.sections[0].body === OMITTED)).toEqual([false, true, true]);
  });
});

describe("폰이 넣는 우편", () => {
  it("writes once for a repeated request", async () => {
    const { feed, send } = setup();
    const first = await feed.send("d", ID, "r1", INPUT);
    expect(first).toEqual({ ok: true, outcome: OUTCOME });
    expect(await feed.send("d", ID, "r1", INPUT)).toEqual(first);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(INPUT);
  });

  it("hands on the room I speak in", async () => {
    const { feed, send } = setup();
    const inRoom = { ...INPUT, room: "20261217-080000" };
    expect(await feed.send("d", ID, "r1", inRoom)).toEqual({ ok: true, outcome: OUTCOME });
    expect(send).toHaveBeenCalledWith(inRoom);
    expect(await feed.send("d", "request-0002", "r1", { ...INPUT, room: "../x" })).toEqual({ ok: false, message: INVALID });
  });

  it("shares the result while the first write is still running", async () => {
    const { feed, send } = setup();
    let finish = (_outcome: SendMailOutcome): void => undefined;
    send.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const first = feed.send("d", ID, "r1", INPUT);
    const second = feed.send("d", ID, "r1", INPUT);
    finish(OUTCOME);
    expect(await second).toEqual(await first);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("tells devices apart", async () => {
    const { feed, send } = setup();
    await feed.send("d", ID, "r1", INPUT);
    await feed.send("e", ID, "r1", INPUT);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not write for another run", async () => {
    const { feed, send } = setup();
    expect(await feed.send("d", ID, "r0", INPUT)).toEqual({ ok: false, message: RESTARTED });
    expect(send).not.toHaveBeenCalled();
  });

  it("forgets a request that failed as a whole", async () => {
    const { feed, send } = setup();
    send.mockRejectedValueOnce(new Error("우편함이 연결되지 않았습니다."));
    expect(await feed.send("d", ID, "r1", INPUT)).toEqual({ ok: false, message: "우편함이 연결되지 않았습니다." });
    expect(await feed.send("d", ID, "r1", INPUT)).toEqual({ ok: true, outcome: OUTCOME });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("answers a bad mail as a failed send", async () => {
    const { feed, send } = setup();
    expect(await feed.send("d", ID, "r1", { ...INPUT, from: "pickle" })).toEqual({ ok: false, message: INVALID });
    expect(send).not.toHaveBeenCalled();
  });

  it("remembers the last 200 results", async () => {
    const { feed, send } = setup();
    for (let index = 0; index <= 200; index += 1) await feed.send("d", `request-${index}`, "r1", INPUT);
    expect(send).toHaveBeenCalledTimes(201);
    await feed.send("d", "request-1", "r1", INPUT);
    expect(send).toHaveBeenCalledTimes(201);
    await feed.send("d", "request-0", "r1", INPUT);
    expect(send).toHaveBeenCalledTimes(202);
  });

  it("remembers a send where every assistant failed", async () => {
    const { feed, send } = setup();
    const failed = { ...OUTCOME, results: OUTCOME.results.map((result) => ({ ...result, error: "failed" as const })) };
    send.mockResolvedValueOnce(failed);
    await feed.send("d", ID, "r1", INPUT);
    expect(await feed.send("d", ID, "r1", INPUT)).toEqual({ ok: true, outcome: failed });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
