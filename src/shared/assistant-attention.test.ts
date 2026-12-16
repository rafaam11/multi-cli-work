import { describe, expect, it } from "vitest";
import { approvalNeed, attentionFor, attentionQueue, movedAt, replyDraft, replyTarget } from "./assistant-attention";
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
