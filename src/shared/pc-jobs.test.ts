import { describe, expect, it } from "vitest";
import type { AssistantMail } from "./assistant-types";
import { extractPrompt, pcJobs } from "./pc-jobs";

const body = (...lines: string[]) => lines.join("\n");

describe("extractPrompt", () => {
  it("takes the inside of the first block under the heading, inner backtick blocks included", () => {
    const prompt = body("먼저 돌려 봐", "", "```bash", "# 승인 주석", "npm test", "```", "", "  들여쓴 끝");
    expect(extractPrompt(body("# 업무 목적", "```", "다른 블록", "```", "# 실행 프롬프트", "안내", "~~~~text", prompt, "~~~~", "~~~~", "둘째", "~~~~"))).toEqual({ state: "ready", text: prompt });
  });

  it("does not cut a long prompt", () => {
    const prompt = "가나다라\n".repeat(5_000) + "끝";
    expect(extractPrompt(`# 실행 프롬프트\n~~~~\n${prompt}\n~~~~\n`)).toEqual({ state: "ready", text: prompt });
  });

  it("reads Windows line endings", () => {
    expect(extractPrompt("# 실행 프롬프트\r\n~~~~\r\n하나\r\n둘\r\n~~~~\r\n")).toEqual({ state: "ready", text: "하나\n둘" });
  });

  it("looks no further than the section, but into its subsections", () => {
    expect(extractPrompt(body("## 실행 프롬프트", "### 세션 하나", "```", "글", "```"))).toEqual({ state: "ready", text: "글" });
    expect(extractPrompt(body("## 실행 프롬프트", "아직", "# 참고", "```", "글", "```"))).toEqual({ state: "missing" });
  });

  it.each([
    ["no heading", body("~~~~", "글", "~~~~"), "missing"],
    ["the heading only inside a block", body("~~~~", "# 실행 프롬프트", "~~~~", "```", "글", "```"), "missing"],
    ["no block", body("# 실행 프롬프트", "글"), "missing"],
    ["nothing in the block", body("# 실행 프롬프트", "~~~~", "  ", "", "~~~~"), "empty"],
    ["a block that never closes", body("# 실행 프롬프트", "~~~~", "글", "```", "안", "```"), "unclosed"],
  ])("gives no text for %s", (_case, text, state) => {
    expect(extractPrompt(text)).toEqual({ state });
  });
});

describe("pcJobs", () => {
  const mail = (file: string, patch: Partial<AssistantMail> = {}): AssistantMail => ({
    file, archived: false, taskId: null, parentTask: null, from: "duet", to: "mcw", status: "pending", priority: null, title: file,
    sentAt: "2026-12-15T00:00:00.000Z", sentAtExact: true, updatedAt: "2026-12-15T00:00:00.000Z", sections: [], ...patch,
  });

  it("puts urgent ones first, then the latest", () => {
    const jobs = pcJobs([
      mail("옛것", { sentAt: "2026-12-13T00:00:00.000Z" }),
      mail("새것"),
      mail("급한 옛것", { priority: "high", sentAt: "2026-12-12T00:00:00.000Z" }),
      mail("급한 새것", { priority: "HIGH", sentAt: "2026-12-14T00:00:00.000Z" }),
    ]);
    expect(jobs.map((job) => job.file)).toEqual(["급한 새것", "급한 옛것", "새것", "옛것"]);
  });

  it("leaves out finished and archived mail, and mail to anyone else", () => {
    const jobs = pcJobs([
      mail("a", { status: "completed" }), mail("b", { status: "archived" }), mail("c", { archived: true }),
      mail("d", { to: "duet" }), mail("e", { status: "blocked" }), mail("f", { status: "in_progress" }),
    ]);
    expect(jobs.map((job) => job.file)).toEqual(["e", "f"]);
  });
});
