// @vitest-environment node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILTIN_AGENTS } from "../agents/builtin-agents";
import { jkMcpLaunchArgs } from "./jk-mcp-launch";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "jk-mcp-launch-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const options = () => ({
  executable: "app.exe",
  scriptPath: "jk-mcp.js",
  configDir: dir,
  environment: () => ({}),
  version: "1.0.0",
});

async function claudeEnv(job?: boolean): Promise<Record<string, string>> {
  const [, configPath] = await jkMcpLaunchArgs(BUILTIN_AGENTS.claude, "s1", { ...options(), job });
  return JSON.parse(await fs.readFile(configPath, "utf8")).mcpServers.jk.env;
}

describe("jkMcpLaunchArgs job flag", () => {
  it("marks only a job session's server, for Claude", async () => {
    expect((await claudeEnv(true)).MULTI_CLI_WORK_JOB).toBe("1");
    expect(await claudeEnv(false)).not.toHaveProperty("MULTI_CLI_WORK_JOB");
    expect(await claudeEnv()).not.toHaveProperty("MULTI_CLI_WORK_JOB");
  });

  it("marks only a job session's server, for Codex", async () => {
    const job = await jkMcpLaunchArgs(BUILTIN_AGENTS.codex, "s1", { ...options(), job: true });
    const plain = await jkMcpLaunchArgs(BUILTIN_AGENTS.codex, "s1", options());
    expect(job.join(" ")).toContain('MULTI_CLI_WORK_JOB="1"');
    expect(plain.join(" ")).not.toContain("MULTI_CLI_WORK_JOB");
  });
});
