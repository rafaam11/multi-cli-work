import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { AgentDefinition, AgentId } from "../../shared/agent-types";
import type { ToolCommand } from "../../shared/terminal-types";

const execFileAsync = promisify(execFile);

export interface ProviderExecutables {
  /** Agent id → the executable found on PATH, or null when none of its commands resolved. */
  agents: Record<AgentId, string | null>;
  vscode: string | null;
}

export interface ProviderLaunchCommand {
  executable: string;
  args: string[];
  providerConversationId: string | null;
}

export function agentExecutable(executables: ProviderExecutables, agent: AgentDefinition): string {
  const resolved = executables.agents[agent.id];
  if (!resolved) throw new Error(`${agent.label} executable is not available`);
  return resolved;
}

function requireExecutable(value: string | null | undefined, label: string): string {
  if (!value) throw new Error(`${label} executable is not available`);
  return value;
}

const TOOL_SHELL_COMMANDS: Record<Exclude<ToolCommand, "all-update">, string> = {
  "claude-update": "claude update",
  "codex-update": "codex update",
  "agy-update": "agy update",
};

/** `;` and `echo` mean the same in PowerShell and Bash, and `;` carries on past a CLI whose update failed. */
function toolShellCommand(tool: ToolCommand, executables: ProviderExecutables): string {
  if (tool !== "all-update") return TOOL_SHELL_COMMANDS[tool];
  const commands = [
    executables.agents.claude ? TOOL_SHELL_COMMANDS["claude-update"] : null,
    executables.agents.codex ? TOOL_SHELL_COMMANDS["codex-update"] : null,
    executables.agents.agy ? TOOL_SHELL_COMMANDS["agy-update"] : null,
  ].filter((command) => command !== null);
  if (commands.length === 0) throw new Error("업데이트할 CLI를 찾을 수 없습니다");
  return commands.map((command) => `echo '=== ${command} ==='; ${command}`).join("; ");
}

/**
 * Tool sessions run a CLI maintenance command inside PowerShell. `-NoExit` keeps the shell
 * alive so the output stays readable and interactive prompts can still be answered.
 */
export function buildToolLaunch(
  tool: ToolCommand,
  executables: ProviderExecutables,
  platform: NodeJS.Platform = executables.agents.bash ? "linux" : "win32",
): ProviderLaunchCommand {
  if (platform !== "win32") {
    return {
      executable: requireExecutable(executables.agents.bash, "Bash"),
      args: ["--login", "-i", "-c", `${toolShellCommand(tool, executables)}; exec bash --login`],
      providerConversationId: null,
    };
  }
  return {
    executable: requireExecutable(executables.agents.powershell, "PowerShell"),
    args: ["-NoLogo", "-NoExit", "-Command", toolShellCommand(tool, executables)],
    providerConversationId: null,
  };
}

/**
 * `where code` resolves to the `bin\code.cmd` shim on Windows, and Node refuses to spawn a
 * `.cmd` without a shell. The GUI executable sits one directory above the shim.
 */
export function vsCodeExecutableCandidate(cliPath: string): string | null {
  const normalized = cliPath.replaceAll("/", "\\").toLocaleLowerCase("en-US");
  if (!normalized.endsWith("\\bin\\code.cmd")) return null;
  return path.win32.resolve(path.win32.dirname(cliPath), "..", "Code.exe");
}

export interface EditorSpawnCommand {
  command: string;
  args: string[];
  shell: boolean;
  /**
   * `windowsHide` puts SW_HIDE in the child's STARTUPINFO, and a GUI app honours that for its own
   * first window — setting it on the editor executable launches VS Code with no window at all.
   * Only the cmd.exe wrapper, whose console we do want suppressed, may be hidden.
   */
  windowsHide: boolean;
}

/** Where in a file the editor should put the cursor; both 1-based. */
export interface EditorPosition {
  line: number;
  column: number;
}

export function buildEditorSpawn(
  cliPath: string,
  rootPath: string,
  resolvedExecutable: string | null,
  position?: EditorPosition,
): EditorSpawnCommand {
  // `--goto path:line:col` is how VS Code opens a file at a place; without a position the path
  // alone opens a folder or a file at the top.
  const target = position ? `${rootPath}:${position.line}:${position.column}` : rootPath;
  const flags = position ? ["--goto"] : [];
  if (resolvedExecutable) return { command: resolvedExecutable, args: [...flags, target], shell: false, windowsHide: false };
  // Node does not escape arguments when `shell` is set, so quote them here. Windows paths cannot
  // contain a double quote, and `&`/`^` are inert inside a quoted cmd.exe token.
  if (/\.(cmd|bat)$/i.test(cliPath)) {
    return { command: `"${cliPath}"`, args: [...flags, `"${target}"`], shell: true, windowsHide: true };
  }
  return { command: cliPath, args: [...flags, target], shell: false, windowsHide: false };
}

export function pickWindowsExecutable(candidates: string[]): string | null {
  const usable = candidates.map((candidate) => candidate.trim()).filter(Boolean);
  return (
    usable.find((candidate) => candidate.toLocaleLowerCase("en-US").endsWith(".exe")) ??
    usable.find((candidate) => candidate.toLocaleLowerCase("en-US").endsWith(".cmd")) ??
    usable.find((candidate) => !candidate.toLocaleLowerCase("en-US").endsWith(".ps1")) ??
    null
  );
}

export async function findOnPath(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  try {
    const locator = platform === "win32" ? "where.exe" : "which";
    // The app looks each CLI up once per run, so a lookup that times out shows an installed CLI as
    // missing until restart. `where.exe` usually answers in milliseconds, but a busy cold start (a CI
    // runner's first launch, a PC still logging in) can stretch it past a few seconds.
    const { stdout } = await execFileAsync(locator, [command], { env, windowsHide: true, timeout: 10_000 });
    const candidates = stdout.split(/\r?\n/).filter(Boolean);
    return platform === "win32" ? pickWindowsExecutable(candidates) : candidates[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Where an installer puts a CLI whose directory it adds to the user's PATH. An app started before the
 * install inherited the PATH from before it, so the CLI is looked for here too.
 */
export function knownInstallLocations(command: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (command === "agy" && platform === "win32" && env.LOCALAPPDATA) {
    return [path.win32.join(env.LOCALAPPDATA, "agy", "bin", "agy.exe")];
  }
  return [];
}

/** An agent names its executables in preference order, so PowerShell can ask for `pwsh` first. */
async function resolveAgent(agent: AgentDefinition, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Promise<string | null> {
  for (const command of agent.commands) {
    const resolved = await findOnPath(command, platform, env);
    if (resolved) return resolved;
  }
  for (const command of agent.commands) {
    for (const location of knownInstallLocations(command, platform, env)) {
      if (await access(location).then(() => true, () => false)) return location;
    }
  }
  return null;
}

export async function detectProviderExecutables(
  agents: readonly AgentDefinition[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProviderExecutables> {
  const [resolved, vscode] = await Promise.all([
    Promise.all(agents.map(async (agent) => [agent.id, await resolveAgent(agent, platform, env)] as const)),
    findOnPath("code", platform, env),
  ]);
  return { agents: Object.fromEntries(resolved), vscode };
}
