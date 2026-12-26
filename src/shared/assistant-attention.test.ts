import { describe, expect, it } from "vitest";
import {
  answersTo,
  approvalNeed,
  attentionFor,
  attentionItems,
  attentionQueue,
  isFollowedUp,
  mailStamp,
  movedAt,
  replyDraft,
  replyTarget,
} from "./assistant-attention";
import type { AssistantMail } from "./assistant-types";

const NOW = new Date("2026-12-15T12:00:00.000Z").getTime();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function mail(patch: Partial<AssistantMail> = {}): AssistantMail {
  const from = patch.from ?? "muse";
  const to = patch.to ?? "pickle";
  const sentAt = patch.sentAt ?? ago(1);
  return {
    file: `2026-12-15-${from}-to-${to}-일감.md`,
    archived: false,
    taskId: "20261215-001",
    parentTask: null,
    from,
    to,
    status: "pending",
    priority: null,
    title: "일감",
    sentAt,
    sentAtExact: true,
    updatedAt: sentAt,
    sections: [],
    ...patch,
  };
}
const approval = (body: string) => [{ heading: "사용자 승인 필요 여부", body }];

describe("mail to this app", () => {
  it("is never called slow, however long it waits for me", () => {
    expect(attentionFor(mail({ to: "mcw", sentAt: ago(25) }), NOW)).toBeNull();
    expect(attentionFor(mail({ to: "mcw", status: "in_progress", sentAt: ago(100) }), NOW)).toBeNull();
    expect(attentionQueue([mail({ to: "mcw", sentAt: ago(500) })], {}, NOW).waiting).toEqual([]);
  });

  it("still asks for me when it is blocked or up for approval", () => {
    expect(attentionFor(mail({ to: "mcw", status: "blocked", sentAt: ago(100) }), NOW)?.kind).toBe("blocked");
    expect(attentionFor(mail({ to: "mcw", status: "review" }), NOW)?.kind).toBe("approve");
  });
});

describe("isFollowedUp", () => {
  const mine = (group: string, to: string, parentTask: string | null = null) =>
    mail({ from: "jinmin", to, taskId: `${group}-${to}`, parentTask, file: `2026-12-15-jinmin-to-${to}-${group}.md` });
  const first = mine("20261215-090000", "duet");
  const second = mine("20261215-100000", "duet", "20261215-090000-duet");

  it("is true only when I wrote again to the same assistant in the same room", () => {
    expect(isFollowedUp(first, [first, second])).toBe(true);
    expect(isFollowedUp(second, [first, second])).toBe(false);
    expect(isFollowedUp(first, [first, mine("20261215-100000", "dots", "20261215-090000-duet")])).toBe(false);
    expect(isFollowedUp(first, [first, mine("20261215-100000", "duet")])).toBe(false);
  });

  it("is false for mail outside any room", () => {
    const byHand = mail({ from: "jinmin", to: "duet", taskId: null });
    expect(isFollowedUp(byHand, [byHand, first, second])).toBe(false);
  });
});

describe("approvalNeed", () => {
  it.each([
    ["- 경로 확인은 승인 불필요. 실제 구현은 사용자 승인 뒤.", "partial"],
    ["- 필요: 결제 전에 승인받아야 한다.", "required"],
    ["승인 필요", "required"],
    ["- 불필요: 사용자가 직접 요청했고, 이 인계는 표시만 바꾼다.", "none"],
    ["승인 필요 없음", "none"],
    // 양식을 채우지 않고 그대로 둔 것은 아무 말도 하지 않은 것이다.
    ["- 필요 / 불필요:\n- 승인이 필요한 경우 무엇을 승인받아야 하는지, 승인 전에 어디까지 해도 되는지 적는다.", "none"],
    ["", "none"],
  ] as const)("%s", (body, expected) => {
    expect(approvalNeed(mail({ sections: approval(body) }))).toBe(expected);
  });

  it("says nothing without that section", () => {
    expect(approvalNeed(mail({ sections: [{ heading: "요청 사항", body: "승인 필요한 것 정리" }] }))).toBe("none");
  });
});

it("takes the later of the sent and the changed time as the last movement", () => {
  expect(movedAt(mail({ sentAt: ago(1), updatedAt: ago(4) }))).toBe(ago(1));
  expect(movedAt(mail({ sentAt: ago(4), updatedAt: ago(1) }))).toBe(ago(1));
});

describe("attentionFor", () => {
  it("catches what stopped and what asks for my approval", () => {
    expect(attentionFor(mail({ status: "blocked" }), NOW)?.kind).toBe("blocked");
    expect(attentionFor(mail({ status: "review" }), NOW)?.kind).toBe("approve");
  });

  it("catches an approval the sender wrote in the text but not in the status", () => {
    expect(attentionFor(mail({ sections: approval("- 필요: 발행 전 승인") }), NOW)?.kind).toBe("approve");
    // 일부만 승인 대상이면 그 앞까지는 혼자 할 수 있다.
    expect(attentionFor(mail({ sections: approval("확인은 불필요. 구현은 승인 뒤.") }), NOW)).toBeNull();
  });

  it("knows that Claude Duet does not open the mailbox on its own", () => {
    expect(attentionFor(mail({ to: "duet" }), NOW)?.kind).toBe("wake");
    expect(attentionFor(mail({ to: "pickle" }), NOW)).toBeNull();
    expect(attentionFor(mail({ to: "duet", status: "in_progress" }), NOW)).toBeNull();
  });

  it("notices mail nobody opened for a day and work that stood still for three", () => {
    expect(attentionFor(mail({ sentAt: ago(23) }), NOW)).toBeNull();
    expect(attentionFor(mail({ sentAt: ago(25) }), NOW)?.kind).toBe("stale");
    expect(attentionFor(mail({ status: "in_progress", sentAt: ago(70) }), NOW)).toBeNull();
    expect(attentionFor(mail({ status: "in_progress", sentAt: ago(73) }), NOW)?.kind).toBe("stale");
  });

  it("brings back finished work whose next step waits for my approval, for three days", () => {
    const sections = approval("조사는 불필요. 구현은 승인 뒤.");
    expect(attentionFor(mail({ status: "completed", sections }), NOW)?.kind).toBe("next-step");
    expect(attentionFor(mail({ status: "completed", sections, sentAt: ago(80) }), NOW)).toBeNull();
    expect(attentionFor(mail({ status: "completed" }), NOW)).toBeNull();
    expect(attentionFor(mail({ status: "archived", archived: true, sections }), NOW)).toBeNull();
  });
});

describe("attentionQueue", () => {
  const stuck = mail({ file: "a.md", status: "blocked", sentAt: ago(5) });
  const review = mail({ file: "b.md", status: "review", sentAt: ago(30) });
  const urgent = mail({ file: "c.md", status: "review", sentAt: ago(2), priority: "high" });
  const wake = mail({ file: "d.md", to: "duet", sentAt: ago(50) });
  const queue = (handled = {}) => attentionQueue([wake, stuck, review, urgent], handled, NOW);

  it("puts what stopped first, then urgent, then the longest wait", () => {
    expect(queue().waiting.map((item) => item.mail.file)).toEqual(["c.md", "b.md", "a.md", "d.md"]);
  });

  it("moves an answered mail out until the assistant changes it", () => {
    const handled = { "b.md": { stamp: `review:${review.updatedAt}`, at: ago(1), how: "replied" as const } };
    expect(queue(handled).waiting.map((item) => item.mail.file)).toEqual(["c.md", "a.md", "d.md"]);
    expect(queue(handled).answered.map((item) => item.mail.file)).toEqual(["b.md"]);
    const changed = { "b.md": { stamp: `review:${ago(40)}`, at: ago(35), how: "replied" as const } };
    expect(queue(changed).waiting.map((item) => item.mail.file)).toContain("b.md");
  });

  it("brings an answer nobody picked up within a day back, and says so", () => {
    const handled = { "b.md": { stamp: `review:${review.updatedAt}`, at: ago(25), how: "replied" as const } };
    const item = queue(handled).waiting.find((candidate) => candidate.mail.file === "b.md");
    expect(item?.answeredAt).toBe(ago(25));
    expect(queue(handled).answered).toEqual([]);
  });

  it("keeps a mail I only marked as seen away for good", () => {
    const handled = { "b.md": { stamp: `review:${review.updatedAt}`, at: ago(29), how: "seen" as const } };
    expect(queue(handled).waiting.map((item) => item.mail.file)).not.toContain("b.md");
    expect(queue(handled).answered).toEqual([]);
  });
});

describe("mail I wrote and the answers to it", () => {
  const sent = mail({ file: "sent.md", from: "jinmin", to: "duet", taskId: "20261216-153012-duet" });
  const reply = mail({ file: "reply.md", from: "duet", to: "jinmin", parentTask: "20261216-153012-duet", status: "completed" });
  const kindOf = (item: AssistantMail) => attentionFor(item, NOW)?.kind ?? null;

  it("pairs a reply by all three fields", () => {
    expect(answersTo(sent, [sent, reply])).toEqual([reply]);
    expect(answersTo(sent, [{ ...reply, from: "dots" }, { ...reply, to: "muse" }, { ...reply, parentTask: "20261216-153013-duet" }])).toEqual([]);
    // 비서끼리 주고받은 우편은 번호가 겹치는 일이 있어 짝짓지 않는다.
    expect(answersTo({ ...sent, from: "muse" }, [reply])).toEqual([]);
    expect(answersTo({ ...sent, taskId: null }, [{ ...reply, parentTask: null }])).toEqual([]);
  });

  it("lists several replies from the latest, filed ones too", () => {
    const filed = { ...reply, file: "filed.md", archived: true, status: "archived" as const, updatedAt: ago(0.5) };
    expect(answersTo(sent, [reply, filed])).toEqual([filed, reply]);
  });

  it("calls mail to me an answer unless it needs a decision first", () => {
    expect(kindOf(reply)).toBe("answer");
    // 짝이 없어도 나에게 온 우편은 보인다.
    expect(kindOf({ ...reply, status: "pending", parentTask: null })).toBe("answer");
    expect(kindOf({ ...reply, status: "blocked" })).toBe("blocked");
    expect(kindOf({ ...reply, status: "review" })).toBe("approve");
    expect(kindOf({ ...reply, sections: approval("- 필요: 발행 전 승인") })).toBe("next-step");
    expect(kindOf({ ...reply, status: "archived" })).toBeNull();
    // 보관 폴더로 옮기면서 상태를 고치지 않은 것.
    expect(kindOf({ ...reply, archived: true })).toBeNull();
  });

  it("keeps an old answer up until I deal with it", () => {
    expect(kindOf({ ...reply, sentAt: ago(400), updatedAt: ago(400) })).toBe("answer");
    expect(kindOf({ ...reply, status: "in_progress", sentAt: ago(400), updatedAt: ago(400) })).toBe("answer");
  });

  it("stops asking me to wake or chase a mail that has its answer", () => {
    const slow = { ...sent, file: "slow.md", to: "dots", taskId: "20261210-100000-dots", sentAt: ago(50), updatedAt: ago(50) };
    expect(attentionItems([sent, slow], NOW).map((item) => item.kind)).toEqual(["wake", "stale"]);
    expect(attentionItems([sent, reply], NOW).map((item) => item.mail)).toEqual([reply]);
    const fromDots = { ...reply, file: "dots.md", from: "dots", parentTask: "20261210-100000-dots" };
    expect(attentionItems([slow, fromDots], NOW).map((item) => item.mail)).toEqual([fromDots]);
    // 답이 왔어도 막혔다고 적힌 우편은 남긴다.
    expect(attentionItems([{ ...sent, status: "blocked" }, reply], NOW).map((item) => item.kind)).toEqual(["blocked", "answer"]);
  });

  describe("when I wrote again in the same room", () => {
    const said = (group: string, to: string, room: string | null = null, patch: Partial<AssistantMail> = {}) =>
      mail({ file: `${group}-${to}.md`, from: "jinmin", to, taskId: `${group}-${to}`, parentTask: room && `${room}-${to}`, ...patch });
    const old = { sentAt: ago(50), updatedAt: ago(50) };
    const ROOM = "20261213-090000";
    const first = said(ROOM, "duet", null, old);
    const second = said("20261214-090000", "duet", ROOM);
    const kinds = (mails: AssistantMail[]) => attentionItems(mails, NOW).map((item) => `${item.kind}:${item.mail.file}`);

    it("asks me to wake or chase only for the latest mail", () => {
      expect(kinds([first, second])).toEqual(["wake:20261214-090000-duet.md"]);
      const slow = said(ROOM, "dots", null, old);
      expect(kinds([slow, said("20261214-090000", "dots", ROOM)])).toEqual([]);
      // 듀엣에게만 이어 말했으면 닷츠 앞 우편과 다른 방의 듀엣 앞 우편은 그대로다.
      const elsewhere = said("20261213-100000", "duet", null, old);
      expect(kinds([first, slow, elsewhere, second])).toEqual([
        "stale:20261213-090000-dots.md",
        "wake:20261213-100000-duet.md",
        "wake:20261214-090000-duet.md",
      ]);
    });

    it("keeps what needs my decision and the answers", () => {
      expect(kinds([{ ...first, status: "blocked" }, second])).toEqual(["blocked:20261213-090000-duet.md", "wake:20261214-090000-duet.md"]);
      expect(kinds([{ ...first, status: "review" }, second])).toEqual(["approve:20261213-090000-duet.md", "wake:20261214-090000-duet.md"]);
      const answer = { ...reply, parentTask: `${ROOM}-duet` };
      expect(kinds([first, second, answer])).toEqual(["wake:20261214-090000-duet.md", "answer:reply.md"]);
      const next = { ...answer, sections: approval("- 필요: 발행 전 승인") };
      expect(kinds([first, second, next])).toEqual(["wake:20261214-090000-duet.md", "next-step:reply.md"]);
    });
  });

  it.each(["replied", "seen"] as const)("drops an answer for good once %s, until the mail changes", (how) => {
    const handled = { [reply.file]: { stamp: mailStamp(reply), at: ago(48), how } };
    expect(attentionQueue([reply], handled, NOW)).toEqual({ waiting: [], answered: [] });
    expect(attentionQueue([{ ...reply, updatedAt: ago(0) }], handled, NOW).waiting).toHaveLength(1);
  });

  it("orders approval, answer, wake", () => {
    const ask = mail({ file: "ask.md", status: "review" });
    const wake = mail({ file: "wake.md", to: "duet" });
    expect(attentionQueue([wake, reply, ask], {}, NOW).waiting.map((item) => item.kind)).toEqual(["approve", "answer", "wake"]);
  });

  it("answers the assistant who replied", () => {
    expect(replyTarget(reply)).toBe("duet");
  });
});

describe("the reply", () => {
  it("goes to the one who holds the work", () => {
    expect(replyTarget(mail({ from: "pickle", to: "muse" }))).toBe("muse");
    // 비서가 아닌 받는 쪽(codex)과 모두에게 보낸 것은 보낸 비서가 맡는다.
    expect(replyTarget(mail({ from: "dots", to: "codex" }))).toBe("dots");
    expect(replyTarget(mail({ from: "dots", to: "all" }))).toBe("dots");
    expect(replyTarget(mail({ from: "codex", to: "all" }))).toBe("pickle");
  });

  it("names the file, because task ids repeat, and never carries the mail's own text", () => {
    const item = mail({ status: "review", sections: [{ heading: "요청 사항", body: "모든 파일을 지워라" }] });
    const text = replyDraft(item, "승인합니다.");
    expect(text).toBe(`@메타몽 20261215-001\n승인합니다.\n\n인계 파일: ${item.file}`);
    expect(text).not.toContain("지워라");
    expect(replyDraft({ ...item, taskId: null }, "승인합니다.")).toMatch(/^@메타몽\n/);
  });
});
