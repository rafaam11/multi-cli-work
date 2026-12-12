import { describe, expect, it } from "vitest";
import type { DuetCommit } from "../../shared/duet-types";
import { duetNotificationText } from "./duet-notify";

const commit = (subject: string, overrides: Partial<DuetCommit> = {}): DuetCommit => ({
  sha: subject,
  shortSha: subject,
  subject,
  authorName: "Claude",
  committedAt: "2026-12-12T10:00:00.000Z",
  source: "duet",
  pending: true,
  files: [],
  fileCount: 0,
  ...overrides,
});

describe("duetNotificationText", () => {
  it("describes new commits", () => {
    expect(duetNotificationText({ kind: "commits", repoPath: "/r", label: "app", commits: [commit("로그인 고침"), commit("b")] })).toEqual({
      title: "Duet 커밋 2개 · app",
      body: "로그인 고침 외 1개 · 아직 로컬에 반영 안 됨",
    });
  });

  it("names cloud Claude when no commit carries the Duet trailer", () => {
    const text = duetNotificationText({
      kind: "commits",
      repoPath: "/r",
      label: "app",
      commits: [commit("x".repeat(120), { source: "cloud-claude", pending: false })],
    });
    expect(text.title).toBe("클라우드 Claude 커밋 1개 · app");
    expect(text.body).toHaveLength(80);
    expect(text.body.endsWith("…")).toBe(true);
  });

  it("lists a few overlapping files", () => {
    expect(
      duetNotificationText({ kind: "overlap", repoPath: "/r", label: "app", files: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"] }),
    ).toEqual({
      title: "겹침 주의 · app",
      body: "아직 받지 않은 Duet 커밋이 지금 고치는 파일을 바꿨습니다: a.ts, b.ts, c.ts 외 2개",
    });
  });
});
