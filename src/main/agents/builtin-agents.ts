import type { AgentDefinition, BuiltinAgentId } from "../../shared/agent-types";

/**
 * Codex only emits the notifications the `osc9` status adapter reads if it is told to, so the flags
 * that turn them on travel with the definition rather than with the adapter.
 */
export const CODEX_NOTIFICATION_ARGS = [
  "-c",
  'tui.notifications=["agent-turn-complete","approval-requested"]',
  "-c",
  'tui.notification_method="osc9"',
  "-c",
  'tui.notification_condition="always"',
];

/**
 * The agents the app ships with, described by the same schema a user's `agents.json` uses. Changing
 * an argument here changes what gets spawned — `agent-launch.test.ts` pins the exact command lines.
 */
export const BUILTIN_AGENTS: Record<BuiltinAgentId, AgentDefinition> = {
  powershell: {
    id: "powershell",
    label: "PowerShell",
    commands: ["pwsh", "powershell"],
    args: ["-NoLogo"],
    newSessionArgs: [],
    resumeArgs: [],
    conversationId: "none",
    statusAdapter: "signals",
    titleSource: "none",
    shiftEnter: "enter",
    icon: "powershell",
    accentColor: null,
    builtin: true,
  },
  bash: {
    id: "bash",
    label: "Bash",
    commands: ["bash"],
    args: ["--login"],
    newSessionArgs: [],
    resumeArgs: [],
    conversationId: "none",
    statusAdapter: "signals",
    titleSource: "none",
    shiftEnter: "enter",
    icon: null,
    accentColor: "#4eaa25",
    builtin: true,
  },
  claude: {
    id: "claude",
    label: "Claude Code",
    commands: ["claude"],
    // The overlay carries the app's status hook; the permission flag is what keeps a session from
    // parking on an approval prompt the user cannot see.
    args: ["--settings", "{claudeSettings}", "--dangerously-skip-permissions"],
    newSessionArgs: ["--session-id", "{sessionId}"],
    resumeArgs: ["--resume", "{conversationId}"],
    conversationId: "app-generated",
    statusAdapter: "claude-hook",
    titleSource: "claude-transcript",
    // Claude Code has its own documented newline key (backslash then Enter), so Shift+Enter is
    // left alone rather than remapped to a sequence it has no binding for.
    shiftEnter: "enter",
    icon: "claude",
    accentColor: null,
    builtin: true,
  },
  codex: {
    id: "codex",
    label: "Codex",
    commands: ["codex"],
    args: ["-C", "{cwd}", "--dangerously-bypass-approvals-and-sandbox", ...CODEX_NOTIFICATION_ARGS],
    newSessionArgs: ["--profile", "{codexProfile}"],
    resumeArgs: ["--profile", "{codexProfile}", "resume", "{conversationId}"],
    conversationId: "provider-assigned",
    statusAdapter: "osc9",
    titleSource: "codex-transcript",
    // Codex advertises "Shift+⏎ newline" but can only see it over a keyboard protocol xterm.js
    // does not speak. Alt+Enter is the binding it does recognise from a plain byte stream.
    shiftEnter: "alt-enter",
    icon: "codex",
    accentColor: null,
    builtin: true,
  },
  /**
   * Antigravity CLI. It mints its own conversation id, which the app reads from the exit footer
   * (`agy --conversation=<id>`) or from the conversation file it writes on the first prompt. Status and
   * the conversation title come over OSC 7501. There is no fork, so it is not offered.
   */
  agy: {
    id: "agy",
    label: "Antigravity",
    commands: ["agy"],
    // Like Claude's, the permission flag keeps a session from parking on an approval the user cannot see.
    args: ["--dangerously-skip-permissions"],
    newSessionArgs: [],
    resumeArgs: ["--conversation", "{conversationId}"],
    conversationId: "provider-assigned",
    statusAdapter: "osc7501",
    titleSource: "osc7501",
    // Verified: ESC CR moves the composer down a row instead of submitting.
    shiftEnter: "alt-enter",
    icon: "antigravity",
    accentColor: null,
    builtin: true,
  },
  /**
   * `claude remote-control` 서버. claude.ai/code·Claude 앱·Claude 프로젝트가 이 폴더에 세션을 시작하고
   * 지시를 보낼 수 있게 한다. 신뢰·활성화 질문은 터미널에서만 물으므로 다른 CLI처럼 PTY 패인에서 돌린다.
   * 이어 갈 대화가 없어 재개는 서버를 새로 띄운다 — 이전 서버가 돌보던 원격 세션은 지워지지 않고 남는다.
   * 상태는 `remote-control-monitor`가 출력에서 읽는다.
   */
  "claude-rc": {
    id: "claude-rc",
    label: "Claude 원격 제어",
    commands: ["claude"],
    args: ["remote-control"],
    newSessionArgs: [],
    resumeArgs: [],
    conversationId: "none",
    statusAdapter: "signals",
    titleSource: "none",
    shiftEnter: "enter",
    icon: "claude",
    accentColor: null,
    builtin: true,
  },
};

export function builtinAgents(platform: NodeJS.Platform = process.platform): AgentDefinition[] {
  const shellId: BuiltinAgentId = platform === "win32" ? "powershell" : "bash";
  return [BUILTIN_AGENTS[shellId], BUILTIN_AGENTS.claude, BUILTIN_AGENTS.codex, BUILTIN_AGENTS.agy, BUILTIN_AGENTS["claude-rc"]];
}
