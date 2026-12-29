// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONVERSATION_BYTES_MAX } from "../../shared/remote-conversation-types";
import { ConversationBuilder, claudeUserText, toolTarget, type ConversationFormat } from "./conversation-parser";
import { ConversationReader } from "./conversation-reader";
import { defaultTranscriptIo } from "./transcript-tail";

const at = "2026-12-27T00:00:00.000Z";
let id = 0;
const user = (content: unknown, extra: object = {}) => ({ type: "user", uuid: `u${++id}`, timestamp: at, message: { content }, ...extra });
const assistant = (...content: object[]) => ({ type: "assistant", uuid: `a${++id}`, timestamp: at, message: { content } });
const says = (text: string) => assistant({ type: "text", text });
const uses = (toolId: string, name: string, input: object) => assistant({ type: "tool_use", id: toolId, name, input });
const result = (toolId: string, toolUseResult: unknown = {}, is_error = false) =>
  user([{ type: "tool_result", tool_use_id: toolId, content: "", is_error }], { toolUseResult });

function build(entries: object[], format: ConversationFormat = "claude") {
  const builder = new ConversationBuilder(format);
  for (const entry of entries) builder.push(JSON.stringify(entry));
  return builder.build(false);
}
const brief = (conversation: ReturnType<typeof build>) =>
  conversation.items.map((item) => (item.role === "tools" ? `tools:${item.count}` : `${item.role}:${item.text}`));

describe("Claude conversation", () => {
  it("joins the talk and folds the tools between", () => {
    const conversation = build([
      user("고쳐 줘"),
      says("볼게요"),
      uses("t1", "Read", { file_path: "a.ts" }),
      result("t1"),
      assistant({ type: "thinking", thinking: "비밀" }),
      uses("t2", "mcp__jk__board_read", {}),
      result("t2"),
      says("고쳤습니다"),
    ]);
    expect(brief(conversation)).toEqual(["user:고쳐 줘", "assistant:볼게요", "tools:2", "assistant:고쳤습니다"]);
    expect(conversation.items[2]).toMatchObject({ tools: [{ name: "Read", target: "a.ts" }, { name: "jk board_read", target: null }] });
    expect(conversation).toMatchObject({ running: null, more: false });
  });

  it("names the tool that has not finished, and forgets one given up", () => {
    const working = [user("시험해"), uses("t1", "Bash", { command: "npm\n test" })];
    expect(build(working).running).toEqual({ name: "Bash", target: "npm test", at });
    expect(build([...working, user("[Request interrupted by user for tool use]")]).running).toBeNull();
  });

  it("leaves out subagents, the CLI's own notes and compaction summaries", () => {
    expect(
      brief(
        build([
          user("하위", { isSidechain: true }),
          user("스킬 본문", { isMeta: true }),
          user("요약", { isCompactSummary: true }),
          user("<task-notification>x</task-notification>", { origin: { kind: "task-notification" } }),
          user("<local-command-stdout>x</local-command-stdout>"),
          { type: "system", content: "x" },
        ]),
      ),
    ).toEqual([]);
  });

  it("shows what was typed: pastes without tags, commands, and messages queued while working", () => {
    expect(claudeUserText('\n<pasted_content id="ab">\n글\n</pasted_content id="ab">')).toBe("글");
    expect(claudeUserText("<command-name>/model</command-name>\n<command-args>opus</command-args>")).toBe("/model opus");
    const queued = (kind: string) => ({ type: "attachment", uuid: `q${kind}`, timestamp: at, attachment: { type: "queued_command", prompt: "이것도", origin: { kind } } });
    expect(brief(build([queued("human"), queued("task-notification")]))).toEqual(["user:이것도"]);
  });

  it("shows a question and its answer once answered, and neither while it waits", () => {
    const ask = uses("q", "AskUserQuestion", { questions: [{ question: "어느 쪽?", options: [] }] });
    const waiting = build([says("두 가지입니다"), ask]);
    expect(brief(waiting)).toEqual(["assistant:두 가지입니다"]);
    expect(waiting.running).toBeNull();
    expect(brief(build([ask, result("q", { answers: { "어느 쪽?": "왼쪽" } })]))).toEqual(["assistant:어느 쪽?", "user:왼쪽"]);
    expect(brief(build([ask, result("q", "rejected", true)]))).toEqual(["assistant:어느 쪽?", "user:(답하지 않음)"]);
  });

  it("shows a plan with the decision on it", () => {
    const plan = uses("p", "ExitPlanMode", {});
    expect(brief(build([plan, result("p", { plan: "# 계획" })]))).toEqual(["assistant:# 계획", "user:(계획 승인)"]);
  });

  it("shows a plan opened in the terminal's sidebar once it is written", () => {
    const write = uses("w", "Write", { file_path: "C:\\Users\\me\\.claude\\plans\\c1-drafts\\plan-for-review.md", content: "# 계획\n- 하나" });
    expect(brief(build([write, result("w"), says("확인해 주세요")]))).toEqual(["tools:1", "assistant:# 계획\n- 하나", "assistant:확인해 주세요"]);
    expect(brief(build([write]))).toEqual(["tools:1"]);
    expect(brief(build([write, result("w", "denied", true)]))).toEqual(["tools:1"]);
  });

  it("leaves other files to the tools, plan mode's own plan file included", () => {
    for (const file_path of ["/home/me/.claude/plans/brave-fox.md", "/repo/plan-for-review.md"]) {
      expect(brief(build([uses("w", "Write", { file_path, content: "# 계획" }), result("w")]))).toEqual(["tools:1"]);
    }
  });

  it("sends the newest talk within the limits", () => {
    const many = build(Array.from({ length: 100 }, (_, i) => says(`글 ${i}`)));
    expect(many.items).toHaveLength(40);
    expect(many.items.at(-1)).toMatchObject({ text: "글 99" });
    expect(many.more).toBe(true);
    const long = build(Array.from({ length: 30 }, () => says("가".repeat(13_000))));
    expect(long.items[0]).toMatchObject({ truncated: true });
    expect(Buffer.byteLength(JSON.stringify(long.items))).toBeLessThan(CONVERSATION_BYTES_MAX + 1_000);
    expect(long.more).toBe(true);
  });
});

describe("Codex conversation", () => {
  const event = (payload: object) => ({ timestamp: at, type: "event_msg", payload });
  const response = (payload: object) => ({ timestamp: at, type: "response_item", payload });
  const message = (role: string, text: string) => response({ type: "message", id: `m${++id}`, role, content: [{ type: "output_text", text }] });

  it("reads the person's words from events, not from the instructions around them", () => {
    const conversation = build(
      [
        message("developer", "지침"),
        message("user", "# AGENTS.md"),
        event({ type: "user_message", message: "해 줘" }),
        event({ type: "item_completed", item: { type: "UserMessage", id: "i1", content: [{ type: "text", text: "해 줘" }] } }),
        message("assistant", "하겠습니다"),
        event({ type: "item_completed", item: { type: "AgentMessage", id: "i2", content: [{ type: "Text", text: "하겠습니다" }] } }),
        response({ type: "function_call", call_id: "c1", name: "shell", arguments: '{"command":["npm","test"]}' }),
        response({ type: "function_call_output", call_id: "c1" }),
        response({ type: "custom_tool_call", call_id: "c2", name: "exec", input: "const a = 1" }),
      ],
      "codex",
    );
    expect(brief(conversation)).toEqual(["user:해 줘", "assistant:하겠습니다", "tools:2"]);
    expect(conversation.items[2]).toMatchObject({ tools: [{ name: "shell", target: "npm test" }, { name: "exec", target: "const a = 1" }] });
    expect(conversation.running).toMatchObject({ name: "exec" });
  });

  it("shows the command itself when Codex wraps it in a script", () => {
    const run = (input: string) => build([response({ type: "custom_tool_call", call_id: "c1", name: "exec", input })], "codex").running?.target;
    expect(run('const result = await tools.exec_command({cmd:"echo \\"a\\"; npm test",yield_time_ms:10000}); text(result);')).toBe('echo "a"; npm test');
    expect(run("const t = ALL_TOOLS.length")).toBe("const t = ALL_TOOLS.length");
  });

  it("has nothing running after the turn ends", () => {
    const call = response({ type: "function_call", call_id: "c1", name: "shell", arguments: "{}" });
    expect(build([call, event({ type: "task_complete" })], "codex").running).toBeNull();
  });
});

it("keeps a target to one short line", () => {
  expect(toolTarget({ command: `a\n${"b".repeat(300)}` })).toHaveLength(160);
  expect(toolTarget({ other: 1 })).toBeNull();
});

describe("ConversationReader", () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcw-conversation-"));
    file = path.join(dir, "a.jsonl");
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));
  const lines = (...entries: object[]) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");

  it("reads only the end of a large file, and only what is new after that", async () => {
    await fs.writeFile(file, lines(...Array.from({ length: 2_000 }, (_, i) => says(`글 ${i}`))));
    const reads: number[] = [];
    const io = { ...defaultTranscriptIo, read: (p: string, start: number, length: number) => (reads.push(length), defaultTranscriptIo.read(p, start, length)) };
    const reader = new ConversationReader("claude", io, { first: 20_000, last: 80_000 });
    const first = await reader.read(file);
    expect(first?.items.at(-1)).toMatchObject({ text: "글 1999" });
    expect(first?.more).toBe(true);
    expect(reads).toEqual([20_000]);
    await fs.appendFile(file, lines(says("새 글")));
    expect((await reader.read(file))?.items.at(-1)).toMatchObject({ text: "새 글" });
    expect(reads[1]).toBeLessThan(1_000);
  });

  it("widens the window when the end holds only tool output", async () => {
    await fs.writeFile(file, lines(user("첫 요청"), uses("t", "Read", {}), user([{ type: "tool_result", tool_use_id: "t", content: "x".repeat(30_000) }])));
    const conversation = await new ConversationReader("claude", defaultTranscriptIo, { first: 1_000, last: 100_000 }).read(file);
    expect(conversation?.items[0]).toMatchObject({ text: "첫 요청" });
    expect(conversation?.more).toBe(false);
  });

  it("waits for a half-written line, even one cut inside a character", async () => {
    const bytes = Buffer.from(lines(says("가나다")));
    const cut = bytes.indexOf(Buffer.from("나")) + 1;
    await fs.writeFile(file, bytes.subarray(0, cut));
    const reader = new ConversationReader("claude");
    expect((await reader.read(file))?.items).toEqual([]);
    await fs.appendFile(file, bytes.subarray(cut));
    expect((await reader.read(file))?.items).toMatchObject([{ text: "가나다" }]);
  });

  it("shows the plan file as it is now, where it was last touched", async () => {
    const plan = path.join(dir, "plans", "c1-drafts", "plan-for-review.md");
    await fs.mkdir(path.dirname(plan), { recursive: true });
    await fs.writeFile(plan, "# 계획 1\r\n");
    await fs.writeFile(file, lines(uses("w", "Write", { file_path: plan, content: "# 계획 1\n" }), result("w"), says("확인해 주세요")));
    const reader = new ConversationReader("claude");
    const shown = async (from = reader) => brief((await from.read(file))!);
    expect(await shown()).toEqual(["tools:1", "assistant:# 계획 1", "assistant:확인해 주세요"]);
    // A shell command leaves no text in the transcript.
    await fs.writeFile(plan, "# 계획 2\n");
    await fs.appendFile(file, lines(user("고쳐 줘"), uses("s", "Bash", { command: `sed -i s/1/2/ '${plan}'` }), result("s"), says("고쳤습니다")));
    const revised = ["tools:1", "assistant:# 계획 1", "assistant:확인해 주세요", "user:고쳐 줘", "tools:1", "assistant:# 계획 2", "assistant:고쳤습니다"];
    expect(await shown()).toEqual(revised);
    expect(await shown(new ConversationReader("claude"))).toEqual(revised);
    await fs.rm(plan);
    expect(await shown()).toEqual(revised.filter((line) => line !== "assistant:# 계획 2"));
  });

  it("starts over for another file or a rewritten one, and has nothing for a missing one", async () => {
    const other = path.join(dir, "b.jsonl");
    await fs.writeFile(file, lines(says("앞 대화"), says("더")));
    await fs.writeFile(other, lines(says("새 대화")));
    const reader = new ConversationReader("claude");
    await reader.read(file);
    expect((await reader.read(other))?.items).toMatchObject([{ text: "새 대화" }]);
    await reader.read(file);
    await fs.writeFile(file, lines(says("다시")));
    expect((await reader.read(file))?.items).toMatchObject([{ text: "다시" }]);
    expect(await reader.read(path.join(dir, "none.jsonl"))).toBeNull();
  });
});
