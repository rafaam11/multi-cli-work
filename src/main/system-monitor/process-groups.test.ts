import { describe, expect, it } from "vitest";
import { buildProcessGroups, chromiumRole, isProtectedProcess, type SampledProcess } from "./process-groups";

let clock = 1_000;
const proc = (pid: number, parentPid: number, name: string, extra: Partial<SampledProcess> = {}): SampledProcess => ({
  pid,
  parentPid,
  name,
  createdAt: (clock += 10),
  commandLine: null,
  cpuPercent: 0,
  memoryBytes: 1_000,
  gpuPercent: null,
  ...extra,
});

const noSessions = { sessions: [], ended: [], ownPid: 9_999 };

describe("chromiumRole", () => {
  it("names what a Chromium child does", () => {
    expect(chromiumRole('"chrome.exe" --type=renderer --renderer-client-id=7')).toBe("탭·페이지");
    expect(chromiumRole("chrome.exe --type=renderer --extension-process")).toBe("확장 프로그램");
    expect(chromiumRole("chrome.exe --type=gpu-process")).toBe("GPU");
    expect(chromiumRole("chrome.exe --type=utility --utility-sub-type=network.mojom.NetworkService")).toBe("네트워크");
    expect(chromiumRole("chrome.exe --type=utility --utility-sub-type=x.y")).toBe("유틸리티");
    expect(chromiumRole("chrome.exe --flag")).toBeNull();
    expect(chromiumRole(null)).toBeNull();
  });
});

describe("isProtectedProcess", () => {
  it("covers the kernel and what the desktop cannot lose", () => {
    expect(isProtectedProcess({ pid: 4, name: "System" })).toBe(true);
    expect(isProtectedProcess({ pid: 800, name: "CSRSS.exe" })).toBe(true);
    expect(isProtectedProcess({ pid: 800, name: "explorer.exe" })).toBe(true);
    expect(isProtectedProcess({ pid: 800, name: "node.exe" })).toBe(false);
  });
});

describe("buildProcessGroups", () => {
  it("puts everything a session started on the session's line", () => {
    const app = proc(10, 1, "Multi CLI Work.exe");
    const worker = proc(11, 10, "Multi CLI Work.exe", { commandLine: "x --type=utility" });
    const shell = proc(20, 11, "claude.exe", { cpuPercent: 1 });
    const test = proc(21, 20, "node.exe", { cpuPercent: 40, memoryBytes: 5_000 });
    const groups = buildProcessGroups([app, worker, shell, test, proc(30, 1, "notepad.exe")], {
      sessions: [{ id: "s1", label: "multi-cli-work", agent: "claude", pid: 20 }],
      ended: [],
      ownPid: 10,
    });

    expect(groups.map((group) => group.id)).toEqual(["session:s1", "self", "app:notepad.exe"]);
    const session = groups[0]!;
    expect(session).toMatchObject({ kind: "session", label: "multi-cli-work", detail: "claude", cpuPercent: 41, memoryBytes: 6_000, killable: true });
    expect(session.processes.map((row) => [row.pid, row.killable, row.role])).toEqual([[21, true, undefined], [20, false, "세션"]]);
    const self = groups[1]!;
    expect(self).toMatchObject({ kind: "self", killable: false });
    expect(self.processes.map((row) => [row.pid, row.killable, row.role])).toEqual([[10, false, "본체"], [11, false, "유틸리티"]]);
  });

  it("merges an app's processes by executable and labels a browser's parts", () => {
    const groups = buildProcessGroups(
      [
        proc(100, 1, "chrome.exe", { cpuPercent: 2, commandLine: "chrome.exe" }),
        proc(101, 100, "chrome.exe", { cpuPercent: 45, commandLine: "chrome.exe --type=renderer", gpuPercent: 0 }),
        proc(102, 100, "chrome.exe", { cpuPercent: 5, commandLine: "chrome.exe --type=gpu-process", gpuPercent: 30 }),
        proc(200, 1, "notepad.exe", { cpuPercent: 60 }),
      ],
      noSessions,
    );
    expect(groups.map((group) => [group.label, group.cpuPercent, group.gpuPercent])).toEqual([["notepad", 60, null], ["Chrome", 52, 30]]);
    expect(groups[1]!.processes.map((row) => row.role)).toEqual(["탭·페이지", "GPU", "본체"]);
  });

  it("does not follow a parent pid that was reused by a younger process", () => {
    const child = proc(50, 77, "node.exe");
    const reused = proc(77, 1, "claude.exe");
    const groups = buildProcessGroups([child, reused], { sessions: [{ id: "s", label: "s", agent: "claude", pid: 77 }], ended: [], ownPid: 9_999 });
    expect(groups.find((group) => group.kind === "session")!.processes.map((row) => row.pid)).toEqual([77]);
  });

  it("marks what an ended session left, and guesses at parentless dev tools", () => {
    const left = proc(300, 250, "node.exe");
    const under = proc(301, 300, "esbuild.exe");
    const tooYoung = proc(302, 250, "node.exe", { createdAt: 9_000_000 });
    const stray = proc(303, 4_444, "python.exe");
    const owned = proc(304, 305, "node.exe", { createdAt: 9_000_100 });
    const shell = proc(305, 4_445, "pwsh.exe", { createdAt: 9_000_050 });
    const groups = buildProcessGroups([left, under, tooYoung, stray, owned, shell], {
      sessions: [],
      ended: [{ label: "bolt · codex", pid: 250, endedAt: 5_000_000 }],
      ownPid: 9_999,
    });
    const orphans = new Map(groups.flatMap((group) => group.processes).map((row) => [row.pid, row.orphan]));
    expect(orphans.get(300)).toEqual({ kind: "left", sessionLabel: "bolt · codex" });
    expect(orphans.get(301)).toEqual({ kind: "left", sessionLabel: "bolt · codex" });
    expect(orphans.get(302)).toEqual({ kind: "guess" });
    expect(orphans.get(303)).toEqual({ kind: "guess" });
    expect(orphans.get(304)).toBeUndefined();
    expect(orphans.get(305)).toBeUndefined();
    expect(groups.find((group) => group.id === "app:node.exe")!.orphanCount).toBe(2);
  });

  it("offers no kill on protected processes", () => {
    const groups = buildProcessGroups([proc(0, 0, "System Idle Process"), proc(4, 0, "System"), proc(900, 4, "csrss.exe"), proc(901, 4, "svchost.exe"), proc(902, 4, "notepad.exe")], noSessions);
    expect(groups.map((group) => [group.id, group.killable])).toEqual(
      expect.arrayContaining([["app:system", false], ["app:csrss.exe", false], ["app:svchost.exe", false], ["app:notepad.exe", true]]),
    );
    expect(groups.some((group) => group.label === "System Idle Process")).toBe(false);
  });
});
