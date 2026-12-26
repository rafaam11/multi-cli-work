import { describe, expect, it } from "vitest";
import { approvalNeed } from "../../shared/assistant-attention";
import { mailFileName, mailText, type MailDraft } from "../../shared/assistant-compose";
import { parseMail, parseMailName } from "./mail-parse";

/** 이 PC의 시간대로 만든 시각. 우편의 `created` 날짜도 이 PC의 날짜로 읽는다. */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const stamps = { birthtime: at(14, 9, 30), mtime: at(14, 18, 5) };

const NAME = "2026-12-14-muse-to-duet-deck-press-로그인경로.md";

function mail(head: string, body = "", options: Partial<Parameters<typeof parseMail>[0]> = {}) {
  return parseMail({ file: NAME, archived: false, text: `---\n${head}\n---\n${body}`, ...stamps, ...options });
}

describe("parseMailName", () => {
  it("splits the date, both sides and the topic", () => {
    expect(parseMailName(NAME)).toEqual({ date: "2026-12-14", from: "muse", to: "duet", topic: "deck press 로그인경로" });
  });

  it("refuses names that are not mail", () => {
    for (const name of ["README.md", "2026-12-14-muse-duet-x.md", "2026-12-14-muse-to-duet-x.txt", "2026-12-14-muse-to-duet-.md", "2026-13-40-muse-to-duet-x.md"]) {
      expect(parseMailName(name), name).toBeNull();
    }
  });
});

describe("parseMail", () => {
  it("reads the front matter", () => {
    const parsed = mail("task_id: 20261214-003\nfrom: muse\nto: duet\nstatus: in_progress\npriority: high\ncreated: 2026-12-14\nparent_task: null");
    expect(parsed).toMatchObject({
      file: NAME,
      archived: false,
      taskId: "20261214-003",
      from: "muse",
      to: "duet",
      status: "in_progress",
      priority: "high",
    });
  });

  it("strips quotes and comments, and reads null and empty values as nothing", () => {
    const parsed = mail('task_id: null\nfrom: "Muse"\nto: \'duet\'\nstatus: review # 확인 바람\npriority:');
    expect(parsed).toMatchObject({ taskId: null, from: "muse", to: "duet", status: "review", priority: null });
  });

  it("falls back to the file name when the front matter is missing", () => {
    const parsed = parseMail({ file: NAME, archived: false, text: "본문만 있다", ...stamps });
    expect(parsed).toMatchObject({ from: "muse", to: "duet", status: "pending", taskId: null, title: "deck press 로그인경로" });
  });

  it("reads an unknown status as pending, and an archived file without a final status as archived", () => {
    expect(mail("status: 확인중")?.status).toBe("pending");
    expect(mail("status: pending", "", { archived: true })?.status).toBe("archived");
    expect(mail("status: completed", "", { archived: true })?.status).toBe("completed");
  });

  it("accepts Windows line endings and a byte order mark", () => {
    const parsed = parseMail({ file: NAME, archived: false, text: "﻿---\r\nstatus: blocked\r\n---\r\n# 제목\r\n\r\n## 업무 목적\r\n내용\r\n", ...stamps });
    expect(parsed).toMatchObject({ status: "blocked", title: "제목", sections: [{ heading: "업무 목적", body: "내용" }] });
  });

  it("takes a lone top heading as the title and the rest as sections", () => {
    const parsed = mail("status: pending", "\n# 로그인 경로 확인\n\n머리 문장\n\n## 업무 목적\n왜 하는지\n\n## 요청 사항\n1. 하나\n2. 둘\n");
    expect(parsed?.title).toBe("로그인 경로 확인");
    expect(parsed?.sections).toEqual([
      { heading: "", body: "머리 문장" },
      { heading: "업무 목적", body: "왜 하는지" },
      { heading: "요청 사항", body: "1. 하나\n2. 둘" },
    ]);
  });

  it("keeps every heading as a section when the mail uses # for its sections", () => {
    const parsed = mail("status: pending", "# 업무 목적\n왜\n# 요청 사항\n무엇\n");
    expect(parsed?.title).toBe("deck press 로그인경로");
    expect(parsed?.sections.map((section) => section.heading)).toEqual(["업무 목적", "요청 사항"]);
  });

  it("does not read a # inside a code fence as a heading", () => {
    const parsed = mail("status: pending", "## 요청 사항\n```\n# 주석\n```\n끝\n");
    expect(parsed?.sections).toEqual([{ heading: "요청 사항", body: "```\n# 주석\n```\n끝" }]);
  });

  it("does not read a # in a backtick block inside a longer fence as a heading", () => {
    const parsed = mail("status: pending", "# 실행 프롬프트\n~~~~\n```bash\n# 승인 필요\n```\n~~~~\n# 참고\n끝\n");
    expect(parsed?.sections.map((section) => section.heading)).toEqual(["실행 프롬프트", "참고"]);
  });

  describe("to this app", () => {
    const FILE = "2026-12-14-duet-to-mcw-홈-할-일.md";
    const job = (body: string, head = "status: pending") => mail(head, body, { file: FILE });

    it("carries the repository label and whether there is a prompt to copy", () => {
      expect(job("# 실행 프롬프트\n~~~~\n글\n~~~~", "repo: rafaam11/multi-cli-work")).toMatchObject({
        to: "mcw", title: "홈 할 일", job: { repo: "rafaam11/multi-cli-work", prompt: "ready" },
      });
      expect(job("# 실행 프롬프트\n글")?.job).toEqual({ repo: null, prompt: "missing" });
    });

    it("judges the whole text, not the part the snapshot keeps", () => {
      expect(job(`# 실행 프롬프트\n~~~~\n${"가".repeat(20_000)}\n~~~~`)?.job?.prompt).toBe("ready");
      expect(job(`# 실행 프롬프트\n~~~~\n${"가".repeat(20_000)}`)?.job?.prompt).toBe("unclosed");
    });

    it("does not take the prompt heading for the title", () => {
      expect(job("# 실행 프롬프트\n~~~~\n글\n~~~~\n## 참고\n끝")?.title).toBe("홈 할 일");
    });

    it("leaves other mail without it", () => {
      expect(mail("repo: a/b", "# 실행 프롬프트\n~~~~\n글\n~~~~")).not.toHaveProperty("job");
    });
  });

  it("cuts a very long section", () => {
    const body = mail("status: pending", `## 요청 사항\n${"가".repeat(20_000)}`)?.sections[0].body ?? "";
    expect(body.length).toBeLessThanOrEqual(8_001);
    expect(body.endsWith("…")).toBe(true);
  });

  it("uses a time in created as it is", () => {
    expect(mail("created: 2026-12-14T07:15:00+09:00")).toMatchObject({ sentAt: "2026-12-13T22:15:00.000Z", sentAtExact: true });
  });

  it("fills a date-only created from the file time that falls on that day", () => {
    expect(mail("created: 2026-12-14")).toMatchObject({ sentAt: at(14, 9, 30).toISOString(), sentAtExact: true });
    // 바로가기로 늦게 내려온 파일: 만든 시각은 오늘이지만 고친 시각이 그 날짜다.
    expect(mail("created: 2026-12-14", "", { birthtime: at(15, 8) })).toMatchObject({ sentAt: at(14, 18, 5).toISOString(), sentAtExact: true });
  });

  it("knows only the day when no file time falls on it", () => {
    const parsed = mail("created: 2026-12-10");
    expect(parsed).toMatchObject({ sentAt: at(10, 0).toISOString(), sentAtExact: false, updatedAt: at(14, 18, 5).toISOString() });
  });

  it("returns null for a file that is not mail", () => {
    expect(parseMail({ file: "README.md", archived: false, text: "---\nfrom: muse\nto: duet\n---", ...stamps })).toBeNull();
  });
});

describe("mail written by me", () => {
  const draft: MailDraft = { group: "20261216-153012", to: "duet", title: "논문 초안 검토", message: "표 3을 확인해 주세요.", urgent: false };
  const read = (written: MailDraft) => parseMail({ file: mailFileName(written), archived: false, text: mailText(written), ...stamps });
  const section = (parsed: ReturnType<typeof read>, heading: string) => parsed?.sections.find((item) => item.heading === heading)?.body;
  const FIXED = ["업무 목적", "요청 사항", "현재까지 확인한 내용", "관련 자료 및 근거 링크", "완료 조건", "결과 기록 위치", "사용자 승인 필요 여부"];

  it.each(["A/B 비교: 무엇이?", "가".repeat(80), "# 1안"])("reads back with its title: %s", (title) => {
    const parsed = read({ ...draft, title })!;
    expect(parsed).toMatchObject({ title, from: "jinmin", to: "duet", taskId: "20261216-153012-duet", status: "pending", parentTask: null });
    expect(approvalNeed(parsed)).toBe("none");
  });

  it.each(["# 하나\n본문\n## 둘", "# a\n".repeat(2000).trim()])("reads the message back as written", (message) => {
    expect(section(read({ ...draft, message }), "요청 사항")).toBe(message);
  });

  it.each([
    ["message", { message: "```\nconst a = 1;" }],
    ["message with a shorter fence inside", { message: "~~~~\n```\n안쪽" }],
    ["message with another fence inside", { message: "```\n~~~\n안쪽" }],
    ["title", { title: "``` 블록" }],
  ])("keeps the fixed sections apart when the %s leaves a code block open", (_part, patch) => {
    expect(read({ ...draft, ...patch })?.sections.map((item) => item.heading)).toEqual(FIXED);
  });

  it("takes the time from the group number, not from the file", () => {
    expect(read(draft)).toMatchObject({ sentAt: new Date(2026, 11, 16, 15, 30, 12).toISOString(), sentAtExact: true });
  });

  it("leaves the assistants' mail as it was", () => {
    const parsed = mail("from: muse", "# 업무 목적\n왜\n# 요청 사항\n\\# 줄\n");
    expect(parsed?.title).toBe("deck press 로그인경로");
    expect(section(parsed, "요청 사항")).toBe("\\# 줄");
  });

  it("reads the number of the mail it answers", () => {
    expect(mail("parent_task: 20261216-153012-duet")?.parentTask).toBe("20261216-153012-duet");
    expect(mail("parent_task:")?.parentTask).toBeNull();
    expect(mail("parent_task: null")?.parentTask).toBeNull();
    expect(mail("status: pending")?.parentTask).toBeNull();
  });
});
