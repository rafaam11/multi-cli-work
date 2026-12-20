import { describe, expect, it } from "vitest";
import {
  cleanMessage,
  cleanTitle,
  escapeHeadings,
  groupOf,
  groupTime,
  isMailGroup,
  mailFileName,
  mailText,
  nextGroup,
  roomIdOf,
  sameMail,
  SHARED_NOTE,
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

describe("mail that follows up in a room", () => {
  const FIRST = "20261215-090000-duet";
  const files = ["2026-12-15-jinmin-to-duet-논문-초안.md", "2026-12-15-duet-to-jinmin-답.md"];

  it("changes only the four places the spec names", () => {
    const expected = SPEC_MAIL.replace("\nparent_task:\n", `\nparent_task: ${FIRST}\n`)
      .replace("# 현재까지 확인한 내용\n없음", "# 현재까지 확인한 내용\n같은 방에서 이어 말하는 우편이다. 앞에서 주고받은 우편은 아래 관련 자료에 있다.")
      .replace("할 말에 적힌 것 외에는 없음", `${files.join("\n")}\nHandoff에 없으면 Handoff/아카이브에 있다.`)
      .replace(
        "parent_task에 20261216-153012-duet을 적는다.",
        `parent_task에 20261216-153012-duet을 적는다. 머리말의 parent_task(${FIRST})는 방 번호이므로 답장에 옮겨 적지 않는다.`,
      );
    expect(mailText({ ...draft, followUp: { parent: FIRST, files } })).toBe(expected);
  });

  it("tells an assistant who joins later that this is the first mail it gets", () => {
    const text = mailText({ ...draft, to: "muse", followUp: { parent: FIRST, files: null } });
    expect(text).toContain(`\nparent_task: ${FIRST}\n`);
    expect(text).toContain("# 현재까지 확인한 내용\n이 방에서 처음 받는 우편이다.\n");
    expect(text).toContain("# 관련 자료 및 근거 링크\n할 말에 적힌 것 외에는 없음\n");
    expect(text).toContain(`머리말의 parent_task(${FIRST})는 방 번호이므로`);
  });

  it("names the latest twenty files, oldest first", () => {
    const many = Array.from({ length: 25 }, (_, index) => `2026-12-15-jinmin-to-duet-${index + 1}.md`);
    const text = mailText({ ...draft, followUp: { parent: FIRST, files: many } });
    expect(text).toContain(`# 관련 자료 및 근거 링크\n${many.slice(5).join("\n")}\nHandoff에 없으면`);
    expect(text).not.toContain("to-duet-5.md");
  });

  it("is the same mail when only the related files differ", () => {
    const followUp = { parent: FIRST, files };
    const text = mailText({ ...draft, followUp });
    expect(sameMail(mailText({ ...draft, followUp: { parent: FIRST, files: files.slice(0, 1) } }), text)).toBe(true);
    expect(sameMail(mailText({ ...draft, message: "표 4를 확인해 주세요.", followUp }), text)).toBe(false);
    expect(sameMail(mailText({ ...draft, followUp: { ...followUp, parent: "20261215-090000-dots" } }), text)).toBe(false);
  });

  it("asks to read the whole room when it is shared", () => {
    const text = mailText({ ...draft, to: "muse", followUp: { parent: FIRST, files, shared: true } });
    expect(text).toContain(`# 현재까지 확인한 내용\n${SHARED_NOTE} 이 방에서 다른 비서와 주고받은 우편도`);
    expect(text).toContain("다른 비서 앞 요청은 그 비서의 일이므로 대신 하지 않는다.");
    expect(text).toContain(`# 관련 자료 및 근거 링크\n${files.join("\n")}\nHandoff에 없으면`);
    expect(text).toContain(`\nparent_task: ${FIRST}\n`);
  });

  it("names the latest forty files when it is shared", () => {
    const many = Array.from({ length: 45 }, (_, index) => `2026-12-15-jinmin-to-duet-${index + 1}.md`);
    const text = mailText({ ...draft, followUp: { parent: FIRST, files: many, shared: true } });
    expect(text).toContain(`# 관련 자료 및 근거 링크\n${many.slice(5).join("\n")}\nHandoff에 없으면`);
    expect(text).not.toContain("to-duet-5.md");
  });

  it("is another mail when sharing is turned on or off", () => {
    const text = mailText({ ...draft, followUp: { parent: FIRST, files } });
    expect(sameMail(mailText({ ...draft, followUp: { parent: FIRST, files, shared: true } }), text)).toBe(false);
  });

  it("does not take a heading I typed for the related files", () => {
    const typed = (body: string) => mailText({ ...draft, message: `# 관련 자료 및 근거 링크\n${body}\n## 관련 자료\n${body}` });
    expect(sameMail(typed("가"), typed("나"))).toBe(false);
  });
});

describe("the room of my mail", () => {
  const mine = (patch: Partial<Parameters<typeof roomIdOf>[0]> = {}) =>
    roomIdOf({ from: "jinmin", to: "duet", taskId: "20261216-153012-duet", parentTask: null, ...patch });

  it("is its own group, or the group of the first mail it names", () => {
    expect(mine()).toBe("20261216-153012");
    expect(mine({ parentTask: "20261215-090000-dots" })).toBe("20261215-090000");
    expect(mine({ parentTask: "20261215-001" })).toBe("20261216-153012");
    expect(mine({ parentTask: "20261215-090000-someone" })).toBe("20261216-153012");
  });

  it("is missing for mail I wrote by hand and for mail the assistants wrote", () => {
    expect(mine({ taskId: null })).toBeNull();
    expect(mine({ taskId: "20261216-001" })).toBeNull();
    expect(mine({ from: "muse" })).toBeNull();
  });

  it("reads the group as a time on this PC", () => {
    expect(groupTime("20261216-153012")).toEqual(new Date(2026, 11, 16, 15, 30, 12));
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
