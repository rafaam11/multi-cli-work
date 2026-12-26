// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  buildEditorSpawn,
  buildToolLaunch,
  knownInstallLocations,
  pickWindowsExecutable,
  vsCodeExecutableCandidate,
} from "./provider-launch";

const base = {
  cwd: "C:\\Work Space\\Example",
  executables: {
    agents: {
      powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      claude: "C:\\Users\\me\\.local\\bin\\claude.exe",
      codex: "C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd",
    },
    vscode: "C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd",
  },
};

describe("executable resolution", () => {
  it("prefers executable and cmd shims over extensionless or PowerShell shims", () => {
    expect(
      pickWindowsExecutable([
        "C:\\Users\\me\\AppData\\Roaming\\npm\\codex",
        "C:\\Users\\me\\AppData\\Roaming\\npm\\codex.ps1",
        "C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd",
      ]),
    ).toBe("C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd");
  });

  it("knows where the Antigravity installer puts agy on Windows, and nothing else", () => {
    expect(knownInstallLocations("agy", "win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" })).toEqual([
      "C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe",
    ]);
    expect(knownInstallLocations("agy", "win32", {})).toEqual([]);
    expect(knownInstallLocations("codex", "win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" })).toEqual([]);
  });
});

describe("tool launch commands", () => {
  it("runs each CLI update inside a PowerShell session that stays open", () => {
    expect(buildToolLaunch("claude-update", base.executables, "win32")).toEqual({
      executable: base.executables.agents.powershell,
      args: ["-NoLogo", "-NoExit", "-Command", "claude update"],
      providerConversationId: null,
    });
    expect(buildToolLaunch("codex-update", base.executables, "win32").args).toEqual([
      "-NoLogo",
      "-NoExit",
      "-Command",
      "codex update",
    ]);
    expect(buildToolLaunch("agy-update", base.executables, "win32").args).toEqual([
      "-NoLogo",
      "-NoExit",
      "-Command",
      "agy update",
    ]);
  });

  it("runs update commands in a login Bash on Linux", () => {
    const linux = {
      ...base.executables,
      agents: { ...base.executables.agents, bash: "/bin/bash" },
    };
    expect(buildToolLaunch("claude-update", linux, "linux")).toEqual({
      executable: "/bin/bash",
      args: ["--login", "-i", "-c", "claude update; exec bash --login"],
      providerConversationId: null,
    });
    expect(buildToolLaunch("agy-update", linux, "linux")).toEqual({
      executable: "/bin/bash",
      args: ["--login", "-i", "-c", "agy update; exec bash --login"],
      providerConversationId: null,
    });
  });

  it("updates every installed CLI one after another in a single session", () => {
    const agents = { ...base.executables.agents, claude: "claude.exe", codex: null, agy: "agy.exe" };
    const command = "echo '=== claude update ==='; claude update; echo '=== agy update ==='; agy update";
    expect(buildToolLaunch("all-update", { ...base.executables, agents }, "win32").args).toEqual([
      "-NoLogo",
      "-NoExit",
      "-Command",
      command,
    ]);
    expect(
      buildToolLaunch("all-update", { ...base.executables, agents: { ...agents, bash: "/bin/bash" } }, "linux").args,
    ).toEqual(["--login", "-i", "-c", `${command}; exec bash --login`]);
  });

  it("refuses to update everything when no CLI is installed", () => {
    const agents = { ...base.executables.agents, claude: null, codex: null, agy: null };
    expect(() => buildToolLaunch("all-update", { ...base.executables, agents }, "win32")).toThrow(/업데이트할 CLI/);
  });

  it("fails when PowerShell is unavailable", () => {
    const withoutPowerShell = { ...base.executables, agents: { ...base.executables.agents, powershell: null } };

    expect(() => buildToolLaunch("claude-update", withoutPowerShell, "win32")).toThrow(/PowerShell executable is not available/);
  });
});

describe("VS Code launch", () => {
  it("resolves the sibling Code.exe for the bin/code.cmd shim", () => {
    expect(vsCodeExecutableCandidate(base.executables.vscode)).toBe(
      "C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
    );
    expect(vsCodeExecutableCandidate("/usr/local/bin/code")).toBeNull();
  });

  it("spawns the resolved executable directly, unhidden, so no shell quoting is needed", () => {
    expect(
      buildEditorSpawn(base.executables.vscode, base.cwd, "C:\\Programs\\VS Code\\Code.exe"),
    ).toEqual({
      command: "C:\\Programs\\VS Code\\Code.exe",
      args: [base.cwd],
      shell: false,
      // windowsHide would put SW_HIDE in STARTUPINFO and VS Code would start with no window.
      windowsHide: false,
    });
  });

  it("falls back to a quoted shell invocation when only a cmd shim exists, hiding only the console", () => {
    expect(buildEditorSpawn(base.executables.vscode, base.cwd, null)).toEqual({
      command: `"${base.executables.vscode}"`,
      args: [`"${base.cwd}"`],
      shell: true,
      windowsHide: true,
    });
  });

  it("spawns a POSIX code script without a shell", () => {
    expect(buildEditorSpawn("/usr/local/bin/code", "/home/me/project", null)).toEqual({
      command: "/usr/local/bin/code",
      args: ["/home/me/project"],
      shell: false,
      windowsHide: false,
    });
  });

  it("opens a file at a line and column with --goto, quoted for the cmd shim too", () => {
    const file = "C:\\Work Space\\Example\\src\\a.ts";
    expect(
      buildEditorSpawn(base.executables.vscode, file, "C:\\Programs\\VS Code\\Code.exe", { line: 42, column: 7 }).args,
    ).toEqual([
      "--goto",
      `${file}:42:7`,
    ]);
    expect(buildEditorSpawn(base.executables.vscode, file, null, { line: 3, column: 1 }).args).toEqual([
      "--goto",
      `"${file}:3:1"`,
    ]);
  });
});
