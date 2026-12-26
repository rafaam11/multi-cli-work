// @vitest-environment node
import { describe, expect, it } from "vitest";
import { applyDoc, docDifferences, portableDoc } from "./global-docs.js";

const HOME = "C:\\Users\\me";
const block = (name: string, body: string) => `<!-- USER:${name}:START -->\n${body}\n<!-- USER:${name}:END -->\n`;

describe("전역 문서 맞추기", () => {
  it("다른 블록은 제자리에서 바꾸고 없는 블록은 끝에 붙이며, 두 번째에는 바꿀 것이 없다", () => {
    const mine = `${block("A", "# 가\n옛 글")}\n# 내 것\n그대로\n`;
    const template = `${block("A", "# 가\n새 글")}\n${block("B", "# 나\n글")}`;
    expect(docDifferences(mine, template, HOME)).toEqual({ missing: ["USER:B"], changed: ["USER:A"], total: 2 });
    const after = applyDoc(mine, template, HOME);
    expect(after).toBe(`${block("A", "# 가\n새 글")}\n# 내 것\n그대로\n\n${block("B", "# 나\n글")}`);
    expect(docDifferences(after, template, HOME)).toMatchObject({ missing: [], changed: [] });
    expect(applyDoc(after, template, HOME)).toBe(after);
  });

  it("서비스 블록은 보내지도 비교하지도 않고, 이 PC의 것은 남긴다", () => {
    const mine = `# 규칙\n글\n\n${block("QMD", "## 검색\n안내")}`;
    expect(portableDoc(mine, HOME, () => false).text).toBe("# 규칙\n글\n");
    const after = applyDoc(mine, `# 규칙\n새 글\n\n${block("QMD", "## 검색\n다른 안내")}`, HOME);
    expect(after).toContain("새 글");
    expect(after).toContain("## 검색\n안내");
    expect(after).not.toContain("다른 안내");
  });

  it("거절된 단위와 이름 없는 글은 빼고 알려 준다", () => {
    const doc = `# 가\n비밀\n\n${block("B", "글")}\n떠 있는 글\n`;
    const result = portableDoc(doc, HOME, (text) => text.includes("비밀"));
    expect(result.text).toBe(block("B", "글"));
    expect(result.rejected.sort()).toEqual(["(제목 없는 글)", "가"]);
  });

  it("홈 import는 ~로 옮기고 같은 것으로 본다. CRLF와 코드 블록 속 #은 지킨다", () => {
    const mine = "@C:/Users/me/.codex/AGENTS.md\r\n\r\n# 가\r\n```\r\n# 주석\r\n```\r\n";
    expect(portableDoc(mine, HOME, () => false).text).toBe("@~/.codex/AGENTS.md\n\n# 가\n```\n# 주석\n```\n");
    expect(applyDoc(mine, "@~/.codex/AGENTS.md\n", HOME)).toBe(mine);
    expect(applyDoc(mine, "# 나\n글\n", HOME)).toBe(`${mine}\r\n# 나\r\n글\r\n`);
  });
});
