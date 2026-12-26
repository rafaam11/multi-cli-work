import type { InstallRunResult, InstallStep } from "@shared/harness/harness-view-types";

const TOOL_LOGINS: Record<string, string> = {
  "tools.claude": "Claude Code: 새 터미널에서 claude를 실행해 로그인",
  "tools.codex": "Codex: 새 터미널에서 codex login 실행",
  "tools.linear": "Linear CLI: 새 터미널에서 linear auth login 실행",
  "packages.winget.gh": "GitHub CLI: 새 터미널에서 gh auth login 실행",
};

/** 설치가 끝난 뒤 사용자가 직접 할 일. 로그인은 앱이 대신하지 않는다. */
export function followUps(result: InstallRunResult, steps: readonly InstallStep[]): string[] {
  const done = result.results.filter((entry) => entry.outcome === "done").map((entry) => entry.id);
  const logins = done.flatMap((id) => {
    if (TOOL_LOGINS[id]) return [TOOL_LOGINS[id]];
    const mcp = /^mcp\.(.+)\.(claude|codex)$/.exec(id);
    const byUrl = steps.find((step) => step.id === id)?.actions.some((action) => / --transport http | --url /.test(action.summary));
    if (!mcp || !byUrl) return [];
    return mcp[2] === "claude" ? [`MCP ${mcp[1]}: 로그인이 필요하면 Claude Code에서 /mcp`] : [`MCP ${mcp[1]}: 로그인이 필요하면 codex mcp login ${mcp[1]}`];
  });
  return [...(result.notices ?? []), ...logins];
}
