import { describe, expect, it } from "vitest";
import type { GitContext, LocalSessionRecord } from "../../shared/handoff-types";
import type { LogicalRoots } from "../../shared/logical-path";
import { toLogicalPath } from "../../shared/logical-path";
import type { SharedProject } from "../../shared/project-types";
import type { WorkProject } from "../../shared/work-project-types";
import { buildPcSnapshot, type PcSnapshotInput } from "./pc-snapshot";

const NO_ROOTS: LogicalRoots = { dev: null, data: null, work: null, drive: null, home: null };
const DEV_ROOTS: LogicalRoots = { ...NO_ROOTS, dev: "D:\\dev" };

function git(over: Partial<GitContext> = {}): GitContext {
  return {
    branch: "main",
    head: "abc1234",
    changedFiles: null,
    changedCount: null,
    ahead: 1,
    behind: 0,
    remote: "origin",
    ...over,
  };
}

function rec(over: Partial<LocalSessionRecord> = {}): LocalSessionRecord {
  return {
    sessionId: "s-1",
    kind: "claude",
    provider: "claude",
    label: "L",
    status: "idle",
    cwd: "D:\\dev\\foo",
    projectId: null,
    lastPrompt: null,
    lastReply: null,
    replyMatchesPrompt: false,
    git: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    closedAt: null,
    ...over,
  } as LocalSessionRecord;
}

function prompt(text: string, at: string): NonNullable<LocalSessionRecord["lastPrompt"]> {
  return { text, at, turnKey: "k", truncated: false } as NonNullable<LocalSessionRecord["lastPrompt"]>;
}

function reply(text: string, at: string): NonNullable<LocalSessionRecord["lastReply"]> {
  return { text, at, event: "stop", turnKey: "k", truncated: false } as NonNullable<
    LocalSessionRecord["lastReply"]
  >;
}

function project(over: Partial<SharedProject> = {}): SharedProject {
  return { id: "p1", rootPath: "D:\\dev\\foo", displayName: null, ...over } as SharedProject;
}

function input(over: Partial<PcSnapshotInput> = {}): PcSnapshotInput {
  return {
    local: { sessions: [] } as unknown as PcSnapshotInput["local"],
    hostId: "host-1",
    pcName: "PC-A",
    appVersion: "1.66.0",
    online: true,
    writtenAt: "2026-12-01T00:00:00.000Z",
    roots: NO_ROOTS,
    projects: {},
    workProjects: {},
    ...over,
  };
}

function withSessions(records: LocalSessionRecord[], over: Partial<PcSnapshotInput> = {}) {
  return input({ local: { sessions: records } as unknown as PcSnapshotInput["local"], ...over });
}

describe("buildPcSnapshot", () => {
  it("uses a logical path when the root is under a logical root", () => {
    const expected = toLogicalPath("D:\\dev\\foo", DEV_ROOTS);
    const { snapshot } = buildPcSnapshot(
      withSessions([rec({ projectId: "p1" })], {
        roots: DEV_ROOTS,
        projects: { p1: project() },
      }),
    );
    const p = snapshot.sessions[0].project;
    expect(p.pathKind).toBe("logical");
    expect(p.path).toBe(expected);
    expect(p.path).not.toContain("D:");
  });

  it("falls back to the absolute path", () => {
    const { snapshot } = buildPcSnapshot(
      withSessions([rec({ projectId: "p1" })], { projects: { p1: project() } }),
    );
    expect(snapshot.sessions[0].project).toMatchObject({
      pathKind: "absolute",
      path: "D:\\dev\\foo",
      name: "foo",
    });
  });

  it("names an unknown project after its cwd folder", () => {
    const { snapshot } = buildPcSnapshot(withSessions([rec({ cwd: "C:\\work\\foo\\" })]));
    expect(snapshot.sessions[0].project).toEqual({
      name: "foo",
      path: "C:\\work\\foo\\",
      pathKind: "absolute",
    });
  });

  it("treats a dangling projectId like an unknown project", () => {
    const { snapshot } = buildPcSnapshot(
      withSessions([rec({ projectId: "gone", cwd: "D:\\dev\\bar" })], { roots: DEV_ROOTS }),
    );
    expect(snapshot.sessions[0].project.name).toBe("bar");
    expect(snapshot.sessions[0].project.pathKind).toBe("logical");
  });

  it("trims the display name and picks the work project", () => {
    const wp = (id: string, name: string, projectId: string): WorkProject =>
      ({ id, name, members: [{ projectId, role: "x" }] }) as unknown as WorkProject;
    const { snapshot } = buildPcSnapshot(
      withSessions([rec({ projectId: "p1" })], {
        projects: { p1: project({ displayName: "  MCW  " }) },
        workProjects: { w2: wp("w2", "Second", "p1"), w1: wp("w1", "First", "p1"), w0: wp("w0", "Other", "p9") },
      }),
    );
    expect(snapshot.sessions[0].project.name).toBe("MCW");
    expect(snapshot.sessions[0].workProject).toBe("First");
  });

  it("leaves out sessions of an excluded work project, from pc.json and handoffs alike", () => {
    const wp = (id: string, name: string, projectId: string): WorkProject =>
      ({ id, name, members: [{ projectId, role: "repo" }] }) as unknown as WorkProject;
    const { snapshot, handoffs } = buildPcSnapshot(
      withSessions(
        [
          rec({ sessionId: "med-1", projectId: "p-med" }),
          rec({ sessionId: "own-1", projectId: "p-own" }),
          rec({ sessionId: "loose-1", projectId: null }),
        ],
        {
          projects: {
            "p-med": project({ id: "p-med", rootPath: "C:\\NeuroPilot\\app" }),
            "p-own": project({ id: "p-own", rootPath: "D:\\dev\\mcw" }),
          },
          workProjects: { wMed: wp("wMed", "G_보건의료과제", "p-med"), wOwn: wp("wOwn", "R_바이브코딩", "p-own") },
          excludedWorkProjectIds: ["wMed"],
        },
      ),
    );
    expect(snapshot.sessions.map((s) => s.sessionId).sort()).toEqual(["loose-1", "own-1"]);
    expect(handoffs.map((h) => h.session.sessionId).sort()).toEqual(["loose-1", "own-1"]);
  });

  it("publishes everything when no work project is excluded", () => {
    const wp = { id: "w1", name: "One", members: [{ projectId: "p1", role: "repo" }] } as unknown as WorkProject;
    const { snapshot } = buildPcSnapshot(
      withSessions([rec({ projectId: "p1" })], { projects: { p1: project() }, workProjects: { w1: wp } }),
    );
    expect(snapshot.sessions).toHaveLength(1);
  });

  it("cuts the prompt summary at 300 without splitting a pair", () => {
    const text = "a".repeat(299) + "\u{1F600}";
    const { snapshot, handoffs } = buildPcSnapshot(
      withSessions([rec({ lastPrompt: prompt(text, "2026-02-01T00:00:00.000Z") })]),
    );
    expect(snapshot.sessions[0].lastPrompt?.text).toBe("a".repeat(299));
    expect(handoffs[0].lastPrompt?.text).toBe(text);
  });

  it("keeps changedFiles null as unknown in the handoff", () => {
    const { snapshot, handoffs } = buildPcSnapshot(withSessions([rec({ git: git() })]));
    expect(handoffs[0].git?.changedFiles).toBeNull();
    expect(snapshot.sessions[0].git).not.toBeNull();
    expect(snapshot.sessions[0].git).not.toHaveProperty("changedFiles");
    expect(snapshot.sessions[0].git?.branch).toBe("main");
  });

  it("drops records with an invalid session id", () => {
    const { snapshot, handoffs } = buildPcSnapshot(
      withSessions([rec({ sessionId: "../evil" }), rec({ sessionId: "ok-1" }), rec({ sessionId: "" })]),
    );
    expect(snapshot.sessions.map((s) => s.sessionId)).toEqual(["ok-1"]);
    expect(handoffs).toHaveLength(1);
  });

  it("takes the later turn time and sorts by it", () => {
    const { snapshot } = buildPcSnapshot(
      withSessions([
        rec({
          sessionId: "a",
          lastPrompt: prompt("p", "2026-03-01T00:00:00.000Z"),
          lastReply: reply("r", "2026-03-01T00:05:00.000Z"),
        }),
        rec({ sessionId: "b", lastPrompt: prompt("p", "2026-03-02T00:00:00.000Z") }),
        rec({ sessionId: "c", updatedAt: "2026-01-05T00:00:00.000Z" }),
      ]),
    );
    expect(snapshot.sessions.map((s) => s.sessionId)).toEqual(["b", "a", "c"]);
    expect(snapshot.sessions[1].lastActivityAt).toBe("2026-03-01T00:05:00.000Z");
    expect(snapshot.sessions[1].lastReplyAt).toBe("2026-03-01T00:05:00.000Z");
    expect(snapshot.sessions[2].lastActivityAt).toBe("2026-01-05T00:00:00.000Z");
  });

  it("never publishes updatedAt", () => {
    const { snapshot, handoffs } = buildPcSnapshot(withSessions([rec()]));
    expect(JSON.stringify(snapshot)).not.toContain("updatedAt");
    expect(handoffs[0].authored).toBeNull();
    expect(handoffs[0]).toMatchObject({ hostId: "host-1", pcName: "PC-A", writtenAt: input().writtenAt });
    expect(snapshot).toMatchObject({ online: true, appVersion: "1.66.0" });
  });
});
