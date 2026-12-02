import { describe, expect, it } from "vitest";
import type { PcHandoffFile } from "./cross-pc-types";
import { HANDOFF_PROMPT_MAX, buildHandoffPrompt } from "./handoff-prompt";

const CUT_MARK = "…(줄임)";
const MISMATCH = "주의: 이 답변은 위 요청에 대한 것이 아닐 수 있다.";

function makeFile(over: Partial<PcHandoffFile> = {}): PcHandoffFile {
  return {
    format: "multi-cli-work/pc-handoff",
    version: 1,
    hostId: "host-1",
    pcName: "집-데스크톱",
    writtenAt: "2026-12-01T09:00:00.000Z",
    session: {
      sessionId: "s1",
      kind: "claude",
      provider: "claude",
      label: "작업",
      status: "idle",
      lastActivityAt: "2026-12-01T08:00:00.000Z",
      closedAt: null,
      project: { name: "multi-cli-work", path: "C:\\dev\\multi-cli-work", pathKind: "absolute" },
      workProject: "노바테크",
      git: null,
      lastPrompt: null,
      lastReplyAt: null,
    },
    lastPrompt: { text: "요청 본문", at: "2026-12-01T07:00:00.000Z", turnKey: "t1", truncated: false },
    lastReply: { text: "답변 본문", at: "2026-12-01T07:05:00.000Z", event: "stop", turnKey: "t1", truncated: false },
    replyMatchesPrompt: true,
    git: {
      branch: "feat/x",
      head: "0123456789abcdef",
      changedFiles: [{ status: " M", path: "src/a.ts" }],
      changedCount: 0,
      ahead: 0,
      behind: 0,
      remote: "origin",
    },
    authored: null,
    ...over,
  } as PcHandoffFile;
}

const opts = { localPath: "D:\\dev\\multi-cli-work" };

describe("buildHandoffPrompt", () => {
  it("opens with the PC name and lists the sections", () => {
    const out = buildHandoffPrompt(makeFile(), opts);
    const lines = out.split("\n");
    expect(lines[0]).toBe("집-데스크톱에서 하던 작업을 이어받는다. 먼저 `git status`로 아래 상태와 같은지 확인한다.");
    expect(lines).toContain("- 이름: multi-cli-work (업무 프로젝트: 노바테크)");
    expect(lines).toContain("- 원래 PC 경로: C:\\dev\\multi-cli-work");
    expect(lines).toContain("- 이 PC 경로: D:\\dev\\multi-cli-work");
    expect(lines).toContain("- 브랜치: feat/x @ 0123456");
    expect(lines).toContain("- 원격: origin");
    expect(lines).toContain("- upstream 대비: ahead 0 / behind 0");
    const i = out.indexOf("## 프로젝트");
    const j = out.indexOf("## 마지막 요청 (2026-12-01T07:00:00.000Z)");
    const k = out.indexOf("## 마지막 답변 (2026-12-01T07:05:00.000Z)");
    const l = out.indexOf("## 원래 PC의 변경 파일");
    expect(i).toBeGreaterThan(0);
    expect(j).toBeGreaterThan(i);
    expect(k).toBeGreaterThan(j);
    expect(l).toBeGreaterThan(k);
    expect(lines).toContain("요청 본문");
    expect(lines).toContain("답변 본문");
    expect(lines).toContain("-  M src/a.ts");
  });

  it("omits the work project parentheses when null", () => {
    const base = makeFile();
    const out = buildHandoffPrompt(makeFile({ session: { ...base.session, workProject: null } }), opts);
    expect(out.split("\n")).toContain("- 이름: multi-cli-work");
    expect(out).not.toContain("업무 프로젝트");
  });

  it("writes one line when git is null", () => {
    const out = buildHandoffPrompt(makeFile({ git: null }), opts);
    const lines = out.split("\n");
    expect(lines).toContain("- git 정보 없음");
    expect(out).not.toContain("- 브랜치:");
    expect(out).not.toContain("- 원격:");
    expect(out).not.toContain("upstream");
    expect(out).not.toContain("주의: 원래 PC");
    expect(out).not.toContain("## 원래 PC의 변경 파일");
  });

  it("says no upstream when ahead and behind are null", () => {
    const base = makeFile();
    const out = buildHandoffPrompt(makeFile({ git: { ...base.git!, ahead: null, behind: null } }), opts);
    expect(out.split("\n")).toContain("- upstream 없음");
    expect(out).not.toContain("upstream 대비");
  });

  it("writes placeholders for a missing prompt or reply", () => {
    const out = buildHandoffPrompt(makeFile({ lastPrompt: null, lastReply: null, replyMatchesPrompt: false }), opts);
    const lines = out.split("\n");
    expect(lines).toContain("## 마지막 요청");
    expect(lines).toContain("(요청 기록 없음)");
    expect(lines).toContain("## 마지막 답변");
    expect(lines).toContain("(답변 없음)");
    expect(out).not.toContain(MISMATCH);
  });

  it("warns about unpushed commits and uncommitted changes", () => {
    const base = makeFile();
    const warn = buildHandoffPrompt(makeFile({ git: { ...base.git!, ahead: 2, changedCount: 3 } }), opts).split("\n");
    expect(warn).toContain("- 주의: 원래 PC에 푸시하지 않은 커밋 2개가 있다. 이 PC에는 없다.");
    expect(warn).toContain("- 주의: 원래 PC에 커밋하지 않은 변경 3개가 있다. 이 PC로 넘어오지 않았다.");
    const none = buildHandoffPrompt(makeFile(), opts);
    expect(none).not.toContain("주의: 원래 PC");
    const nulls = buildHandoffPrompt(makeFile({ git: { ...base.git!, changedCount: null } }), opts);
    expect(nulls).not.toContain("주의: 원래 PC");
  });

  it("marks a missing local path", () => {
    const out = buildHandoffPrompt(makeFile(), { localPath: null });
    expect(out.split("\n")).toContain("- 이 PC 경로: 이 PC에 없음");
  });

  it("notes a truncated prompt, a missing reply and a mismatched reply", () => {
    const base = makeFile();
    const truncated = buildHandoffPrompt(
      makeFile({ lastPrompt: { ...base.lastPrompt!, truncated: true } }),
      opts,
    ).split("\n");
    const at = truncated.indexOf("요청 본문");
    expect(truncated[at + 1]).toBe("(앞부분만 남음)");

    const noText = buildHandoffPrompt(
      makeFile({ lastReply: { ...base.lastReply!, text: null } }),
      opts,
    ).split("\n");
    expect(noText).toContain("## 마지막 답변 (2026-12-01T07:05:00.000Z)");
    expect(noText).toContain("(답변 없음)");

    const mismatch = buildHandoffPrompt(makeFile({ replyMatchesPrompt: false }), opts).split("\n");
    const h = mismatch.indexOf("## 마지막 답변 (2026-12-01T07:05:00.000Z)");
    expect(mismatch[h + 1]).toBe(MISMATCH);
    expect(mismatch[h + 2]).toBe("답변 본문");
  });

  it("omits the file section when there are no changes and marks null as unreadable", () => {
    const base = makeFile();
    const empty = buildHandoffPrompt(makeFile({ git: { ...base.git!, changedFiles: [] } }), opts);
    expect(empty).not.toContain("## 원래 PC의 변경 파일");
    const unread = buildHandoffPrompt(makeFile({ git: { ...base.git!, changedFiles: null } }), opts).split("\n");
    const h = unread.indexOf("## 원래 PC의 변경 파일");
    expect(h).toBeGreaterThan(0);
    expect(unread[h + 1]).toBe("(읽지 못함)");
  });

  it("cuts the reply first, then files, then the prompt, within 16000", () => {
    const base = makeFile();
    // only the reply overflows
    const reply = "R".repeat(14_000);
    const prompt = "P".repeat(4_000);
    const files = Array.from({ length: 50 }, (_, i) => ({ status: " M", path: `src/file-${i}.ts` }));
    const a = buildHandoffPrompt(
      makeFile({
        lastPrompt: { ...base.lastPrompt!, text: prompt },
        lastReply: { ...base.lastReply!, text: reply },
        git: { ...base.git!, changedFiles: files },
      }),
      opts,
    );
    expect(a.length).toBeLessThanOrEqual(HANDOFF_PROMPT_MAX);
    expect(a).toContain(CUT_MARK);
    expect(a).toContain(prompt);
    expect(a).toContain("-  M src/file-49.ts");
    expect(a.split(CUT_MARK).length).toBe(2);

    // reply alone cannot absorb it: files are cut next, the prompt stays whole
    const bigFiles = Array.from({ length: 1_500 }, (_, i) => ({ status: "??", path: `src/dir/file-${i}.ts` }));
    const b = buildHandoffPrompt(
      makeFile({
        lastPrompt: { ...base.lastPrompt!, text: prompt },
        lastReply: { ...base.lastReply!, text: "short" },
        git: { ...base.git!, changedFiles: bigFiles },
      }),
      opts,
    );
    expect(b.length).toBeLessThanOrEqual(HANDOFF_PROMPT_MAX);
    expect(b).toContain(prompt);
    expect(b).toContain("short");
    expect(b.split(CUT_MARK).length).toBe(2);

    // reply and files cannot absorb it: the prompt is cut last
    const hugePrompt = "Q".repeat(20_000);
    const c = buildHandoffPrompt(
      makeFile({
        lastPrompt: { ...base.lastPrompt!, text: hugePrompt },
        lastReply: { ...base.lastReply!, text: "short" },
      }),
      opts,
    );
    expect(c.length).toBeLessThanOrEqual(HANDOFF_PROMPT_MAX);
    expect(c).toContain("short");
    expect(c).toContain(CUT_MARK);
    expect(c).not.toContain(hugePrompt);
  });

  it("never ends a cut on a lone high surrogate", () => {
    const base = makeFile();
    for (let pad = 0; pad < 4; pad++) {
      const reply = "x".repeat(pad) + "😀".repeat(9_000);
      const out = buildHandoffPrompt(makeFile({ lastReply: { ...base.lastReply!, text: reply } }), opts);
      expect(out.length).toBeLessThanOrEqual(HANDOFF_PROMPT_MAX);
      const at = out.indexOf(CUT_MARK);
      expect(at).toBeGreaterThan(0);
      const code = out.charCodeAt(at - 1);
      expect(code >= 0xd800 && code <= 0xdbff).toBe(false);
    }
  });
});
