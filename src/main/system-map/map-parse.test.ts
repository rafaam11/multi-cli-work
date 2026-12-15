import { describe, expect, it } from "vitest";
import { parseSystemNote } from "./map-parse";

const note = (head: string, body = "") => `---\ntitle: Desk\nnote_type: system\n${head}\n---\n# Desk\n\n설명\n${body}`;

describe("parseSystemNote", () => {
  it("reads a service and where it reaches, by note name", () => {
    const text = note(
      'kind: app\nstatus: 사용 중\nowner: 자작\nreads: ["[[systems/shelf|선반]]", "[[systems/devices/home-pc|집 PC]]"]\nwrites: ["[[shelf]]"]\nupdated: 2026-12-08',
    );
    expect(parseSystemNote("desk.md", text)).toEqual({
      id: "desk",
      title: "Desk",
      kind: "app",
      status: "사용 중",
      phase: "active",
      owner: "자작",
      updated: "2026-12-08",
      reads: ["shelf", "home-pc"],
      writes: ["shelf"],
      runs: [],
      sections: [],
    });
  });

  it("reads a list written one item a line, and a byte order mark with Windows line ends", () => {
    const text = `﻿${note('kind: device\nruns:\n  - "[[systems/desk|Desk]]"\n  - "[[systems/shelf]]"\nowner: 개인')}`.replaceAll("\n", "\r\n");
    expect(parseSystemNote("home-pc.md", text)).toMatchObject({ kind: "device", runs: ["desk", "shelf"], owner: "개인" });
  });

  it.each([
    ["계획", "planned"],
    ["중지", "stopped"],
    ["보관됨(삭제 진행)", "stopped"],
    ["해당 없음", "active"],
  ] as const)("takes %s as %s", (status, phase) => {
    expect(parseSystemNote("a.md", note(`kind: app\nreads: []\nstatus: ${status}`))).toMatchObject({ status, phase });
  });

  it("skips the map's own note, other notes, and a note that only points elsewhere", () => {
    expect(parseSystemNote("_map.md", "---\ntitle: 지도\nnote_type: system-map\nreads: []\n---\n")).toBeNull();
    expect(parseSystemNote("memo.md", "# 메모")).toBeNull();
    // 읽기, 쓰기, 실행 칸이 하나도 없는 노트는 다른 노트로 안내하는 쪽지다.
    expect(parseSystemNote("guide.md", note("kind: record\nstatus: 사용 중"))).toBeNull();
  });

  it("keeps the goal, the limits and the open questions as plain text", () => {
    const body = [
      "## 목표",
      "",
      "- **한 곳**에 [[systems/shelf|선반]]을 둔다. [사실: 2026-12-05 `a.ts`]",
      "",
      "| 표 | 는 |",
      "|---|---|",
      "",
      "## 책임",
      "- 길어서 싣지 않는다.",
      "## 하지 않는 일",
      "- [설명](https://example.com)만 한다. [계획]",
      "## 열린 질문",
      "",
    ].join("\n");
    expect(parseSystemNote("a.md", note("kind: app\nreads: []", body))?.sections).toEqual([
      { heading: "목표", body: "- 한 곳에 선반을 둔다." },
      { heading: "하지 않는 일", body: "- 설명만 한다. [계획]" },
    ]);
  });
});
