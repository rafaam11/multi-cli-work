import { describe, expect, it } from "vitest";
import { fenceTracker } from "./markdown-fence";

/** 줄마다 코드 블록에 속하는지(울타리 줄도 속한다). */
const inside = (...lines: string[]) => {
  const track = fenceTracker();
  return lines.map((line) => track(line) !== "text");
};

describe("fenceTracker", () => {
  it("closes only on the same character, at least as long, with nothing after it", () => {
    expect(inside("~~~~", "```bash", "# 주석", "```", "~~~", "~~~~ 아님", "~~~~~", "끝")).toEqual([true, true, true, true, true, true, true, false]);
  });

  it("does not open on inline code that starts with three backticks", () => {
    expect(inside("```a``` 는 글이다", "글")).toEqual([false, false]);
  });

  it("says which line opens, which closes and which is code", () => {
    const track = fenceTracker();
    expect(["글", "```ts", "코드", "```"].map(track)).toEqual(["text", "open", "code", "close"]);
  });
});
