import { describe, expect, it } from "vitest";
import {
  cleanMessage,
  cleanTitle,
  escapeHeadings,
  groupOf,
  isMailGroup,
  mailFileName,
  mailText,
  nextGroup,
  unescapeHeadings,
  type MailDraft,
} from "./assistant-compose";

const draft: MailDraft = { group: "20261216-153012", to: "duet", title: "논문 초안 검토", message: "표 3을 확인해 주세요.", urgent: false };

/** 설계 문서의 "우편 형식" 그대로. 비서들의 _TEMPLATE.md와 같은 문단이라 글자가 바뀌면 안 된다. */
const SPEC_MAIL = `---
task_id: 20261216-153012-duet
from: jinmin
to: duet
status: pending
priority: normal
created: 2026-12-16
parent_task:
---

# 업무 목적
논문 초안 검토

# 요청 사항
표 3을 확인해 주세요.

# 현재까지 확인한 내용
없음

# 관련 자료 및 근거 링크
할 말에 적힌 것 외에는 없음

# 완료 조건
요청 사항에 답하거나 결과를 남긴다.

# 결과 기록 위치
Handoff에 to: jinmin 새 우편으로 답한다. parent_task에 20261216-153012-duet을 적는다.

# 사용자 승인 필요 여부
결제, 해지, 예약 확정, 외부 발송, 계정 변경은 이 우편으로 승인하지 않는다. 대화창에서 사용자에게 확인한다. 전화는 걸지 않는다.
`;

describe("what I typed", () => {
  it("makes the title one line", () => {
    expect(cleanTitle("  논문\r\n초안\t 검토 ")).toBe("논문 초안 검토");
    expect(cleanTitle("한")).toBe("한");
  });

  it("keeps the message's lines and drops only the outer blanks", () => {
    expect(cleanMessage("\r\n첫 줄\r\n\r\n  둘째 줄\r\n")).toBe("첫 줄\n\n  둘째 줄");
  });
});

describe("mailFileName", () => {
  it("names the file after the group's day, the assistant and the title", () => {
    expect(mailFileName(draft)).toBe("2026-12-16-jinmin-to-duet-논문-초안-검토.md");
    expect(mailFileName(draft, 2)).toBe("2026-12-16-jinmin-to-duet-논문-초안-검토-2.md");
    const topic = (title: string) => mailFileName({ ...draft, title }).slice("2026-12-16-jinmin-to-duet-".length, -3);
    expect(topic('A/B: "비교"?  v1.')).toBe("A-B-비교-v1");
    expect(topic("???")).toBe("업무");
    expect(Array.from(topic("가".repeat(59) + "😀나"))).toEqual([..."가".repeat(59), "😀"]);
  });
});

describe("mailText", () => {
  it("writes the body the spec fixes", () => {
    expect(mailText(draft)).toBe(SPEC_MAIL);
    expect(mailText({ ...draft, urgent: true })).toContain("\npriority: high\n");
  });

  it("escapes and restores lines that start with #", () => {
    const text = "# 하나\n본문 # 그대로\n\\# 원래부터\n#태그";
    expect(escapeHeadings(text)).toBe("\\# 하나\n본문 # 그대로\n\\\\# 원래부터\n\\#태그");
    expect(unescapeHeadings(escapeHeadings(text))).toBe(text);
  });
});

describe("the group number", () => {
  it("moves to the next free second, across midnight too", () => {
    const at = new Date(2026, 11, 16, 23, 59, 59);
    expect(nextGroup(at, new Set())).toBe("20261216-235959");
    expect(nextGroup(at, new Set(["20261216-235959"]))).toBe("20261217-000000");
  });

  it("is a real date and time", () => {
    expect(isMailGroup("20261216-153012")).toBe(true);
    for (const value of ["20261216-001", "20261340-153012", "20261216-256199", "20261216-153012-duet", "../20261216-153012", ""]) {
      expect(isMailGroup(value), value).toBe(false);
    }
  });

  it("reads a group only from my own mail whose number names its receiver", () => {
    expect(groupOf({ from: "jinmin", to: "duet", taskId: "20261216-153012-duet" })).toBe("20261216-153012");
    expect(groupOf({ from: "jinmin", to: "duet", taskId: "20261216-153012-dots" })).toBeNull();
    expect(groupOf({ from: "jinmin", to: "duet", taskId: "20261216-001" })).toBeNull();
    expect(groupOf({ from: "jinmin", to: "duet", taskId: null })).toBeNull();
    expect(groupOf({ from: "muse", to: "duet", taskId: "20261216-153012-duet" })).toBeNull();
  });
});
