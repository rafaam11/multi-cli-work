import type { AssistantId, AssistantMail, AssistantMailStatus } from "@shared/assistant-types";
import { describe, expect, it } from "vitest";
import { mail } from "./mail-fixture";
import { sentGroups, sentState, type SentItem } from "./sent-model";

const sent = (group: string, to: AssistantId, patch: Partial<AssistantMail> = {}) =>
  mail(`${group}-${to}`, { from: "jinmin", to, taskId: `${group}-${to}`, title: "논문 초안", ...patch });

describe("sentGroups", () => {
  it("groups one send, newest first, in the compose order", () => {
    const groups = sentGroups([
      sent("20261216-090000", "pickle", { title: "장보기" }),
      sent("20261216-153012", "muse"),
      sent("20261216-153012", "duet"),
    ]);
    expect(groups.map(({ group, title, when }) => [group, title, when])).toEqual([
      ["20261216-153012", "논문 초안", "12월 16일 15:30"],
      ["20261216-090000", "장보기", "12월 16일 09:00"],
    ]);
    expect(groups.map(({ items }) => items.map((item) => item.assistant))).toEqual([["duet", "muse"], ["pickle"]]);
  });

  it("keeps the latest eight", () => {
    const mails = Array.from({ length: 9 }, (_, index) => sent(`2026120${index + 1}-090000`, "duet"));
    expect(sentGroups(mails).map(({ group }) => group.slice(0, 8))).toEqual([
      "20261209",
      "20261208",
      "20261207",
      "20261206",
      "20261205",
      "20261204",
      "20261203",
      "20261202",
    ]);
    expect(sentGroups(mails, 1)).toHaveLength(1);
  });

  it("leaves out what did not go out from here", () => {
    expect(
      sentGroups([
        mail("by-hand", { from: "jinmin", to: "duet", taskId: "20261216-001" }),
        mail("no-id", { from: "jinmin", to: "duet" }),
        mail("not-mine", { from: "muse", to: "duet", taskId: "20261216-153012-duet" }),
        mail("stranger", { from: "jinmin", to: "codex", taskId: "20261216-153012-codex" }),
      ]),
    ).toEqual([]);
  });

  it("puts every reply with its own mail, newest first", () => {
    const reply = (topic: string, from: AssistantId, updatedAt: string) =>
      mail(topic, { from, to: "jinmin", parentTask: `20261216-153012-${from}`, updatedAt });
    const [group] = sentGroups([
      sent("20261216-153012", "duet"),
      sent("20261216-153012", "dots"),
      reply("early", "duet", "2026-12-16T07:00:00.000Z"),
      reply("late", "duet", "2026-12-16T08:00:00.000Z"),
    ]);
    expect(group.items.map(({ replies }) => replies.map(({ title }) => title))).toEqual([["late", "early"], []]);
  });

  it("names the room a follow-up send belongs to", () => {
    const groups = sentGroups([
      sent("20261216-090000", "duet"),
      sent("20261216-153012", "duet", { parentTask: "20261216-090000-duet" }),
      sent("20261216-153012", "dots", { parentTask: "20261216-090000-duet" }),
    ]);
    expect(groups.map(({ group, room }) => [group, room])).toEqual([
      ["20261216-153012", "20261216-090000"],
      ["20261216-090000", null],
    ]);
  });
});

describe("sentState", () => {
  const item = (status: AssistantMailStatus, replies: AssistantMail[] = []): SentItem => ({
    assistant: "duet",
    mail: sent("20261216-153012", "duet", { status }),
    replies,
  });
  const STATUSES: AssistantMailStatus[] = ["pending", "in_progress", "blocked", "review", "completed", "archived"];

  it("follows the status of the mail until an answer comes", () => {
    expect(STATUSES.map((status) => sentState(item(status)))).toEqual(["대기", "진행 중", "막힘", "승인 필요", "끝남", "보관됨"]);
  });

  it("says 답 옴 whatever the original status is", () => {
    const reply = mail("reply", { from: "duet", to: "jinmin" });
    expect(new Set(STATUSES.map((status) => sentState(item(status, [reply]))))).toEqual(new Set(["답 옴"]));
  });
});
