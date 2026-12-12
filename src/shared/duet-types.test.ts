import { describe, expect, it } from "vitest";
import { duetPathKey, duetRepoCounts, duetRepoForPath } from "./duet-types";

describe("duetPathKey", () => {
  it("normalises separators, trailing slashes and Windows case", () => {
    expect(duetPathKey("C:\\Work\\App\\")).toBe("c:/work/app");
    expect(duetPathKey("/home/me/App/")).toBe("/home/me/App");
    expect(duetPathKey("\\\\Server\\Share")).toBe("//server/share");
    expect(duetPathKey("C:\\")).toBe("c:/");
  });
});

describe("duetRepoForPath", () => {
  const repos = [{ path: "C:\\work\\app" }, { path: "C:\\work\\app\\packages\\core" }, { path: "/home/me/site" }];

  it("picks the deepest repo that contains the path", () => {
    expect(duetRepoForPath(repos, "c:/Work/App/packages/core/src")).toBe(repos[1]);
    expect(duetRepoForPath(repos, "C:\\work\\app\\docs")).toBe(repos[0]);
    expect(duetRepoForPath(repos, "/home/me/site")).toBe(repos[2]);
  });

  it("does not match a sibling that only shares a prefix", () => {
    expect(duetRepoForPath(repos, "C:\\work\\application")).toBeNull();
    expect(duetRepoForPath(repos, null)).toBeNull();
  });
});

describe("duetRepoCounts", () => {
  it("counts pending, recent and overlapping", () => {
    const base = { sha: "", shortSha: "", subject: "", authorName: "", committedAt: "", source: "duet" as const, files: [], fileCount: 0 };
    expect(
      duetRepoCounts({ commits: [{ ...base, pending: true }, { ...base, pending: false }], overlap: ["a"] }),
    ).toEqual({ pending: 1, recent: 2, overlap: 1 });
  });
});
