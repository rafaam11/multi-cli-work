import { AGENT_ARG_TOKENS, type AgentArgToken, type AgentDefinition } from "../../shared/agent-types";
import { parseLaunchProfile, type LaunchProfile } from "../../shared/launch-profile";
import { BUILTIN_AGENTS } from "./builtin-agents";

export interface AgentLaunchContext {
  launchProfile?: LaunchProfile | null;
  forkConversationId?: string;
  cwd: string;
  /** The id the app minted for this session. Also Claude's conversation id. */
  sessionId: string;
  claudeSettingsPath: string;
  codexProfileName: string;
  /** Non-null only when an existing conversation is being resumed. */
  resumeConversationId: string | null;
  /**
   * The id a fresh app-generated conversation takes in place of `sessionId`, when an earlier
   * conversation of this session already holds that one (Claude refuses a reused `--session-id`).
   */
  newConversationId?: string;
  /** Codex can let the user select an existing conversation when its exact id was not recorded. */
  codexResumePicker?: boolean;
  /** Appended as they are, after every templated argument — the app's own per-session additions. */
  extraArgs?: readonly string[];
  /**
   * A job session's arguments, appended as they are. When set (even empty), they replace the
   * definition's `args` and `extraArgs`; only the builtin claude and codex take them.
   */
  protectedArgs?: readonly string[];
}

export interface AgentLaunchCommand {
  executable: string;
  args: string[];
  providerConversationId: string | null;
}

export class AgentLaunchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentLaunchError";
  }
}

/** `{{` and `}}` stand for literal braces, so an argument may still carry JSON. */
const TOKEN_PATTERN = /\{\{|\}\}|\{([^{}]*)\}/g;

function isKnownToken(name: string): name is AgentArgToken {
  return (AGENT_ARG_TOKENS as readonly string[]).includes(name);
}

/**
 * Substitutes an argument's placeholders. An unknown placeholder is an error rather than literal
 * text: a typo in `agents.json` should surface as a message, not as a stray word on a command line.
 */
export function substituteAgentArg(arg: string, values: Readonly<Record<AgentArgToken, string | null>>): string {
  return arg.replace(TOKEN_PATTERN, (match, name: string | undefined) => {
    if (match === "{{") return "{";
    if (match === "}}") return "}";
    const token = name ?? "";
    if (!isKnownToken(token)) {
      throw new AgentLaunchError(`Unknown argument placeholder {${token}}. Known: ${AGENT_ARG_TOKENS.join(", ")}`);
    }
    const value = values[token];
    if (value === null) throw new AgentLaunchError(`Argument placeholder {${token}} has no value for this session`);
    return value;
  });
}

/** Every placeholder an agent's arguments use, so a definition can be checked before it is stored. */
export function agentArgTokens(definition: AgentDefinition): string[] {
  const found = new Set<string>();
  for (const arg of [...definition.newSessionArgs, ...definition.resumeArgs, ...definition.args]) {
    for (const match of arg.matchAll(TOKEN_PATTERN)) {
      if (match[0] === "{{" || match[0] === "}}") continue;
      found.add(match[1] ?? "");
    }
  }
  return [...found];
}

/**
 * A resumed session takes `resumeArgs`, a fresh one takes `newSessionArgs`, and `args` follows
 * either. Whether the session *may* resume is settled before this is called — an agent that owns no
 * conversation id (PowerShell) simply relaunches.
 */
export function buildAgentLaunch(
  requested: AgentDefinition,
  executable: string,
  context: AgentLaunchContext,
): AgentLaunchCommand {
  const guard = context.protectedArgs;
  const isProtected = guard !== undefined;
  if (isProtected && (!requested.builtin || (requested.id !== "claude" && requested.id !== "codex"))) {
    throw new AgentLaunchError("This agent cannot run a protected session");
  }
  // An agents.json override must not be able to add a flag to a protected session.
  const definition = isProtected ? BUILTIN_AGENTS[requested.id as "claude" | "codex"] : requested;
  const forking = Boolean(context.forkConversationId);
  if (forking && (isProtected || !definition.builtin || !["codex", "claude"].includes(definition.id) || context.resumeConversationId)) {
    throw new AgentLaunchError("This agent cannot fork this conversation");
  }
  const picker = context.codexResumePicker === true && context.resumeConversationId === null &&
    definition.builtin && definition.id === "codex";
  if (picker && isProtected) throw new AgentLaunchError("A protected session can only resume a known conversation");
  const resuming = context.resumeConversationId !== null || picker;
  const values: Record<AgentArgToken, string | null> = {
    cwd: context.cwd,
    sessionId: context.newConversationId ?? context.sessionId,
    conversationId: context.forkConversationId ?? context.resumeConversationId,
    claudeSettings: context.claudeSettingsPath,
    codexProfile: context.codexProfileName,
  };
  const sessionArgs = forking
    ? definition.id === "codex" ? definition.resumeArgs.map(arg => arg === "resume" ? "fork" : arg) : [...definition.resumeArgs, "--fork-session"]
    : resuming ? definition.resumeArgs : definition.newSessionArgs;
  const template = [
    ...(picker ? sessionArgs.filter((arg) => arg !== "{conversationId}") : sessionArgs),
    ...(isProtected ? [] : definition.args),
  ];
  let args = [...template.map((arg) => substituteAgentArg(arg, values)), ...(isProtected ? [] : context.extraArgs ?? [])];
  if (context.launchProfile) {
    const profile = parseLaunchProfile(context.launchProfile);
    if (!definition.builtin || profile.agentId !== definition.id || resuming || forking) throw new AgentLaunchError("시작 프로필은 같은 CLI의 새 대화에만 적용할 수 있습니다");
    const cleaned: string[] = [];
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (profile.model && ["--model", "-m"].includes(arg)) { index++; continue; }
      if (profile.model && arg.startsWith("--model=")) continue;
      // Claude and Antigravity take a --effort flag; Codex reads it from config.
      const effortFlag = definition.id !== "codex";
      if (profile.effort && effortFlag && arg === "--effort") { index++; continue; }
      if (profile.effort && effortFlag && arg.startsWith("--effort=")) continue;
      cleaned.push(arg);
    }
    args = cleaned;
    if (profile.model) args.push(`--model=${profile.model}`);
    if (profile.effort) {
      if (definition.id === "codex") args.push("-c", `model_reasoning_effort=${JSON.stringify(profile.effort)}`);
      else args.push(`--effort=${profile.effort}`);
    }
  }
  // After the profile's rewrite, so they stay untouched and last.
  if (guard) args.push(...guard);
  return {
    executable,
    args,
    providerConversationId: forking ? null : providerConversationId(definition, context),
  };
}

function providerConversationId(definition: AgentDefinition, context: AgentLaunchContext): string | null {
  switch (definition.conversationId) {
    case "none":
      return null;
    // Claude takes the id we hand it, so the session is resumable from the moment it starts.
    case "app-generated":
      return context.resumeConversationId ?? context.newConversationId ?? context.sessionId;
    // Codex mints its own, so a fresh session has none until the transcript is correlated.
    case "provider-assigned":
      return context.resumeConversationId ?? null;
  }
}
