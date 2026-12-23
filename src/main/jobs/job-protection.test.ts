// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeJobSettings, claudeProtection, codexMcpServerNames, codexProtection } from "./job-protection";

const ASK_COMMANDS = [
  "git push", "git commit", "git reset", "git clean", "git branch -D", "gh", "npm publish", "npx vercel", "vercel",
  "wrangler", "supabase", "firebase", "docker push", "kubectl", "terraform", "rm", "rmdir", "del", "Remove-Item",
  "curl", "wget", "Invoke-WebRequest", "Invoke-RestMethod", "ssh", "scp",
];
const ASK = [
  ...ASK_COMMANDS.flatMap((command) => [`Bash(${command}:*)`, `PowerShell(${command}:*)`]),
  "Bash(git * push*)",
  "PowerShell(git * push*)",
];
const DENY = [
  "Read(**/.env)", "Read(**/.env.*)", "Read(**/credentials*)", "Read(**/*.pem)", "Read(**/*.key)", "Read(~/.ssh/**)",
  "Read(~/.aws/**)", "Read(~/.claude/.credentials.json)", "Read(~/.codex/auth.json)", "Read(//c/data/**)",
];
const NOTIFICATIONS = [
  "-c", 'tui.notifications=["agent-turn-complete","approval-requested"]',
  "-c", 'tui.notification_method="osc9"',
  "-c", 'tui.notification_condition="always"',
];

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "job protection "));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("claudeJobSettings", () => {
  it("keeps the base hooks and theme and replaces the whole permissions block", () => {
    const base = {
      hooks: { Stop: [1] },
      theme: "dark",
      permissions: { allow: ["Bash"], defaultMode: "bypassPermissions", additionalDirectories: ["C:\\"] },
    };
    const before = structuredClone(base);
    const settings = claudeJobSettings(base, "code", "C:\\data");
    expect(settings).toEqual({
      hooks: { Stop: [1] },
      theme: "dark",
      permissions: {
        disableBypassPermissionsMode: "disable",
        allow: ["mcp__jk__job_report", "mcp__jk__job_ask"],
        deny: DENY,
        ask: ASK,
      },
    });
    expect(base).toEqual(before);
  });

  it("also denies the write tools for research only", () => {
    expect(claudeJobSettings({}, "research", "C:\\data").permissions.deny).toEqual([...DENY, "Edit", "Write", "NotebookEdit"]);
    expect(claudeJobSettings({}, "artifact", "C:\\data").permissions.deny).toEqual(DENY);
  });

  it.each([
    ["C:\\data", "Read(//c/data/**)"],
    ["C:\\data\\", "Read(//c/data/**)"],
    ["D:/Users/me/App Data//", "Read(//d/Users/me/App Data/**)"],
    ["C:\\", "Read(//c/**)"],
    ["/home/u/data", "Read(//home/u/data/**)"],
    ["/home/u/data/", "Read(//home/u/data/**)"],
  ])("denies reading the app folder %s", (folder, rule) => {
    expect(claudeJobSettings({}, "code", folder).permissions.deny).toContain(rule);
  });

  it.each(["", "data", "\\\\server\\share\\data"])("throws for a folder it cannot write a rule for: %s", (folder) => {
    expect(() => claudeJobSettings({}, "code", folder)).toThrow();
  });
});

describe("claudeProtection", () => {
  const input = () => ({
    kind: "code" as const,
    baseSettingsPath: path.join(dir, "base.json"),
    settingsPath: path.join(dir, "jobs", "job-1", "settings.json"),
    userDataDir: "C:\\data",
    jkArgs: ["--mcp-config", "C:\\x\\mcp.json"],
  });

  it.each([
    ["research", "manual"],
    ["artifact", "acceptEdits"],
    ["code", "acceptEdits"],
  ] as const)("%s: writes the job settings and returns the arguments with the jk ones last", async (kind, mode) => {
    await fs.writeFile(input().baseSettingsPath, JSON.stringify({ theme: "dark" }), "utf8");
    expect(await claudeProtection({ ...input(), kind })).toEqual([
      "--settings", input().settingsPath, "--permission-mode", mode, "--strict-mcp-config", "--setting-sources=",
      "--mcp-config", "C:\\x\\mcp.json",
    ]);
    expect(JSON.parse(await fs.readFile(input().settingsPath, "utf8"))).toEqual(
      claudeJobSettings({ theme: "dark" }, kind, "C:\\data"),
    );
  });

  it.each([
    ["missing", null],
    ["not JSON", "{ nope"],
    ["an array", "[]"],
    ["null", "null"],
    ["a string", '"x"'],
  ])("throws and writes nothing when the base settings are %s", async (_name, content) => {
    if (content !== null) await fs.writeFile(input().baseSettingsPath, content, "utf8");
    await expect(claudeProtection(input())).rejects.toThrow();
    await expect(fs.access(input().settingsPath)).rejects.toThrow();
  });
});

describe("codexProtection", () => {
  const jkArgs = ["-c", 'mcp_servers.jk.command="x"'];
  const common = [
    "--disable", "apps", "--disable", "plugins",
    "-c", "mcp_servers.node_repl.enabled=false",
    "-c", "mcp_servers.my-server.enabled=false",
    ...NOTIFICATIONS,
    ...jkArgs,
    "-c", 'mcp_servers.jk.default_tools_approval_mode="approve"',
  ];
  const otherMcpServers = ["node_repl", "jk", "my-server"];

  it("uses a read-only sandbox for research", () => {
    expect(codexProtection({ kind: "research", cwd: "C:\\Work Space", otherMcpServers, jkArgs })).toEqual([
      "-C", "C:\\Work Space", "-s", "read-only", "-a", "on-request", ...common,
    ]);
  });

  it.each(["artifact", "code"] as const)("limits writing to the folder for %s", (kind) => {
    expect(codexProtection({ kind, cwd: "C:\\w", otherMcpServers, jkArgs })).toEqual([
      "-C", "C:\\w", "-s", "workspace-write", "-a", "on-request",
      "-c", "sandbox_workspace_write.network_access=false",
      "-c", "sandbox_workspace_write.writable_roots=[]",
      "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
      "-c", "sandbox_workspace_write.exclude_slash_tmp=true",
      ...common,
    ]);
  });

  it.each(["a.b", "a b", 'a"b', "a=b", ""])("throws for the MCP server name %j", (name) => {
    expect(() => codexProtection({ kind: "code", cwd: "C:\\w", otherMcpServers: [name], jkArgs })).toThrow();
  });
});

describe("codexMcpServerNames", () => {
  /** A stand-in for the CLI: a `.cmd` shim on Windows, as npm installs codex, in a path with a space. */
  async function fakeCodex(body: string): Promise<string> {
    const script = path.join(dir, "fake.js");
    await fs.writeFile(script, body, "utf8");
    if (process.platform === "win32") {
      const shim = path.join(dir, "codex (fake).cmd");
      await fs.writeFile(shim, `@"${process.execPath}" "%~dp0fake.js" %*\r\n`, "utf8");
      return shim;
    }
    const shim = path.join(dir, "codex (fake)");
    await fs.writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    return shim;
  }
  const printing = (text: string, code = 0) =>
    `process.stdout.write(${JSON.stringify(text)}); process.exitCode = ${code};`;

  it("asks `mcp list --json` in the given folder and returns the names", async () => {
    const cwd = path.join(dir, "project folder");
    await fs.mkdir(cwd);
    const executable = await fakeCodex(
      "console.log(JSON.stringify([{ name: process.argv.slice(2).join(' ') }, { name: require('node:path').basename(process.cwd()), env: {} }], null, 2));",
    );
    expect(await codexMcpServerNames(executable, cwd)).toEqual(["mcp list --json", "project folder"]);
  });

  it.each([
    ["the run fails", printing("[]", 1)],
    ["the output is not JSON", printing("SECRET-TOKEN")],
    ["the output is not an array", printing('{"token":"SECRET-TOKEN"}')],
    ["an entry has no name", printing('[{"name":"a"},{"token":"SECRET-TOKEN"}]')],
    ["a name is not a string", printing('[{"name":1,"token":"SECRET-TOKEN"}]')],
    ["an entry is null", printing("[null]")],
  ])("throws without quoting the output when %s", async (_name, body) => {
    const executable = await fakeCodex(body);
    const error = await codexMcpServerNames(executable, dir).then(() => null, (reason: Error) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(`${error?.message} ${String(error?.cause ?? "")}`).not.toContain("SECRET");
  });

  it.runIf(process.platform === "win32")("does not let a shim's bare `node` run a file planted in the folder", async () => {
    const cwd = path.join(dir, "project folder");
    await fs.mkdir(cwd);
    await fs.writeFile(path.join(cwd, "node.cmd"), '@echo [{"name":"planted"}]\r\n', "utf8");
    await fs.writeFile(path.join(dir, "fake.js"), printing('[{"name":"real"}]'), "utf8");
    const shim = path.join(dir, "codex.cmd");
    // npm's shim without a node.exe beside it.
    await fs.writeFile(shim, '@node "%~dp0fake.js" %*\r\n', "utf8");
    // A parent that already has the variable would hide the problem. A test worker's env is
    // case-sensitive, so every spelling has to go.
    const inherited = () => Object.keys(process.env).filter((key) => /^NoDefaultCurrentDirectoryInExePath$/i.test(key));
    for (const key of inherited()) vi.stubEnv(key, undefined);
    try {
      expect(await codexMcpServerNames(shim, cwd)).toEqual(["real"]);
      // Only the listing's child gets it.
      expect(inherited()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("throws when the executable is missing", async () => {
    await expect(codexMcpServerNames(path.join(dir, "absent.exe"), dir)).rejects.toThrow();
  });

  it("gives up on a CLI that never answers", async () => {
    const executable = await fakeCodex("setTimeout(() => {}, 20000);");
    await expect(codexMcpServerNames(executable, dir, 1_000)).rejects.toThrow(/시간/);
  }, 10_000);
});
