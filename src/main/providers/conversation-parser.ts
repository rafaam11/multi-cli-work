import {
  CONVERSATION_BYTES_MAX,
  CONVERSATION_ITEMS_MAX,
  CONVERSATION_TARGET_MAX,
  CONVERSATION_TEXT_MAX,
  CONVERSATION_TOOLS_MAX,
  type ConversationItem,
  type ConversationTool,
  type RemoteConversation,
} from "../../shared/remote-conversation-types";
import { clipText } from "../../shared/remote-types";

export type ConversationFormat = "claude" | "codex";

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const string = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The input fields that best say what a tool worked on, most telling first. */
const TARGET_KEYS = ["command", "cmd", "file_path", "notebook_path", "path", "pattern", "query", "url", "skill", "description", "prompt"];

export function toolTarget(input: unknown): string | null {
  let value = input;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      // Codex's free-form tools take plain text.
    }
  }
  let found = string(value);
  if (isRecord(value)) {
    for (const key of TARGET_KEYS) {
      const candidate = value[key];
      const text = Array.isArray(candidate) ? candidate.filter((part) => typeof part === "string").join(" ") : string(candidate);
      if (text?.trim()) {
        found = text;
        break;
      }
    }
  }
  const line = found?.replace(/\s+/g, " ").trim();
  return line ? clipText(line, CONVERSATION_TARGET_MAX) : null;
}

/** `mcp__server__tool` reads as "server tool". */
export function toolName(name: string): string {
  return name.startsWith("mcp__") ? name.slice(5).replace("__", " ") : name;
}

/** What the person typed, without the tags the CLI wraps around it. Null when the entry is not theirs. */
export function claudeUserText(raw: string): string | null {
  const command = /^\s*<command-name>([^<]*)<\/command-name>/.exec(raw);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw)?.[1].trim();
    return [command[1].trim(), args].filter(Boolean).join(" ") || null;
  }
  if (/^\s*<(task-notification|local-command|system-reminder|bash-stdout|bash-stderr)/.test(raw)) return null;
  if (/^\s*\[Request interrupted by user/.test(raw)) return "(중단함)";
  return raw.replace(/<\/?pasted_content\b[^>]*>/g, "").trim() || null;
}

/**
 * Without plan mode, Claude (2.1.358) writes its plan to this file and opens it in the terminal's sidebar. Plan
 * mode's own file sits right under `plans` and is left out: its approval already shows the plan.
 */
const SIDEBAR_PLAN = /[\\/]plans[\\/][^\\/]+-drafts[\\/]plan-for-review\.md$/;

/** Items kept while reading. Above what is sent, so trimming by bytes still has a choice. */
const KEEP = CONVERSATION_ITEMS_MAX * 2;

/**
 * Turns a CLI's transcript lines into the talk a person would follow: what they asked, what the agent wrote, and
 * its tool calls folded together. Lines are fed in file order; anything unknown or half-written is skipped.
 */
export class ConversationBuilder {
  private items: ConversationItem[] = [];
  private dropped = false;
  private readonly open = new Map<string, ConversationTool & { at: string }>();
  /** Claude's question and plan dialogs, shown as talk once answered (while open, the pending card shows them). */
  private readonly dialogs = new Map<string, { name: string; input: Json }>();
  private readonly planWrites = new Map<string, { path: string; text: string }>();
  /** The sidebar plan last written, and the item after which a later version of the file belongs. */
  private plan: { path: string; text: string; after: string; at: string } | null = null;
  private sequence = 0;

  constructor(private readonly format: ConversationFormat) {}

  push(line: string): void {
    if (!line.trim()) return;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(entry)) return;
    this.sequence += 1;
    if (this.format === "claude") this.claude(entry);
    else this.codex(entry);
    if (this.items.length > KEEP) {
      this.items = this.items.slice(-KEEP);
      this.dropped = true;
    }
  }

  /** The plan file whose present text `build` takes. */
  get planPath(): string | null {
    return this.plan?.path ?? null;
  }

  /**
   * `partial`: reading began in the middle of the file. `planNow`: the plan file as it is now. Claude also revises
   * it with shell commands, which leave no text here, and a person must not approve a plan that has since changed.
   */
  build(partial: boolean, planNow: string | null = null): RemoteConversation {
    const all = this.withPlan(planNow);
    const items: ConversationItem[] = [];
    let bytes = 0;
    for (let index = all.length - 1; index >= 0 && items.length < CONVERSATION_ITEMS_MAX; index -= 1) {
      const item = all[index];
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (items.length > 0 && bytes > CONVERSATION_BYTES_MAX) break;
      items.unshift(item);
    }
    return { items, running: [...this.open.values()].at(-1) ?? null, more: partial || this.dropped || items.length < all.length };
  }

  private withPlan(planNow: string | null): ConversationItem[] {
    const { plan } = this;
    const text = clipText(planNow?.replace(/\r\n/g, "\n").trim() ?? "", CONVERSATION_TEXT_MAX);
    if (!plan || !text || text === clipText(plan.text.replace(/\r\n/g, "\n").trim(), CONVERSATION_TEXT_MAX)) return this.items;
    const index = this.items.findIndex((item) => item.id === plan.after);
    if (index < 0) return this.items;
    const item: ConversationItem = {
      id: `${plan.after}-plan`, role: "assistant", text, at: plan.at,
      ...(text.length < planNow!.replace(/\r\n/g, "\n").trim().length ? { truncated: true as const } : {}),
    };
    return [...this.items.slice(0, index + 1), item, ...this.items.slice(index + 1)];
  }

  get count(): number {
    return this.items.length;
  }

  private say(role: "user" | "assistant", text: string, id: string, at: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    // A person's new message means whatever had not finished was given up.
    if (role === "user") this.open.clear();
    const clipped = clipText(trimmed, CONVERSATION_TEXT_MAX);
    this.items.push({ id, role, text: clipped, at, ...(clipped.length < trimmed.length ? { truncated: true as const } : {}) });
  }

  private startTool(id: string, name: string, input: unknown, at: string): void {
    const tool = { name: toolName(name), target: toolTarget(input) };
    this.open.set(id, { ...tool, at });
    const last = this.items.at(-1);
    if (last?.role === "tools") {
      this.items[this.items.length - 1] = { ...last, count: last.count + 1, tools: [...last.tools, tool].slice(-CONVERSATION_TOOLS_MAX) };
    } else {
      this.items.push({ id, role: "tools", count: 1, tools: [tool], at });
    }
  }

  private claude(entry: Json): void {
    if (entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true) return;
    const at = string(entry.timestamp) ?? "";
    const id = string(entry.uuid) ?? `line-${this.sequence}`;
    if (entry.type === "attachment") {
      // Something typed while the agent was working.
      const queued = entry.attachment;
      if (!isRecord(queued) || queued.type !== "queued_command" || !isRecord(queued.origin) || queued.origin.kind !== "human") return;
      const text = claudeUserText(string(queued.prompt) ?? textOf(queued.prompt));
      if (text) this.say("user", text, id, at);
      return;
    }
    if ((entry.type !== "user" && entry.type !== "assistant") || !isRecord(entry.message)) return;
    const { content } = entry.message;
    if (entry.type === "user" && isRecord(entry.origin) && entry.origin.kind !== "human") return;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    blocks.forEach((block: unknown, index) => {
      if (!isRecord(block)) return;
      const blockId = index === 0 ? id : `${id}-${index}`;
      if (block.type === "text" && typeof block.text === "string") {
        const text = entry.type === "user" ? claudeUserText(block.text) : block.text;
        if (text) this.say(entry.type as "user" | "assistant", text, blockId, at);
      } else if (block.type === "image" && entry.type === "user") {
        this.say("user", "(이미지)", blockId, at);
      } else if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        if (block.name === "AskUserQuestion" || block.name === "ExitPlanMode") {
          this.dialogs.set(block.id, { name: block.name, input: isRecord(block.input) ? block.input : {} });
        } else {
          this.startTool(block.id, block.name, block.input, at);
          this.planWrite(block.id, block.name, block.input, at);
        }
      } else if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
        this.open.delete(block.tool_use_id);
        const plan = this.planWrites.get(block.tool_use_id);
        this.planWrites.delete(block.tool_use_id);
        if (plan && block.is_error !== true) {
          this.say("assistant", plan.text, blockId, at);
          this.plan = { ...plan, after: blockId, at };
        }
        const dialog = this.dialogs.get(block.tool_use_id);
        if (!dialog) return;
        this.dialogs.delete(block.tool_use_id);
        this.dialogDone(dialog, block, entry.toolUseResult, blockId, at);
      }
    });
  }

  private planWrite(id: string, name: string, input: unknown, at: string): void {
    if (!isRecord(input)) return;
    const path = string(input.file_path);
    const text = string(input.content);
    if (name === "Write" && path && text !== null && SIDEBAR_PLAN.test(path)) this.planWrites.set(id, { path, text });
    else if (this.plan && JSON.stringify(input).includes("plan-for-review.md")) this.plan = { ...this.plan, after: this.items.at(-1)!.id, at };
  }

  private dialogDone(dialog: { name: string; input: Json }, block: Json, result: unknown, id: string, at: string): void {
    const refused = block.is_error === true;
    const detail = isRecord(result) ? result : {};
    if (dialog.name === "ExitPlanMode") {
      const plan = string(detail.plan) ?? string(dialog.input.plan);
      if (plan) this.say("assistant", plan, `${id}-ask`, at);
      this.say("user", refused ? "(계획을 승인하지 않음)" : "(계획 승인)", id, at);
      return;
    }
    const questions = (Array.isArray(dialog.input.questions) ? dialog.input.questions : []).filter(isRecord);
    const asked = questions.map((question) => string(question.question)).filter(Boolean);
    if (asked.length > 0) this.say("assistant", asked.join("\n\n"), `${id}-ask`, at);
    const answers = isRecord(detail.answers) ? Object.values(detail.answers) : [];
    const answered = answers.map((answer) => (Array.isArray(answer) ? answer.join(", ") : string(answer))).filter(Boolean);
    this.say("user", refused || answered.length === 0 ? "(답하지 않음)" : answered.join("\n"), id, at);
  }

  private codex(entry: Json): void {
    if (!isRecord(entry.payload)) return;
    const { payload } = entry;
    const at = string(entry.timestamp) ?? "";
    if (entry.type === "event_msg") {
      // The person's words. The response_item twin also carries instructions the CLI adds, so it is not read.
      const item = isRecord(payload.item) ? payload.item : null;
      const text =
        payload.type === "user_message"
          ? string(payload.message)
          : payload.type === "item_completed" && item?.type === "UserMessage"
            ? textOf(item.content)
            : null;
      if (text !== null) {
        const last = this.items.at(-1);
        // Some versions write both events for one message.
        if (last?.role === "user" && last.text === clipText(text.trim(), CONVERSATION_TEXT_MAX)) return;
        this.say("user", text, string(item?.id) ?? `line-${at}-${this.sequence}`, at);
      } else if (payload.type === "task_complete" || payload.type === "turn_aborted") this.open.clear();
      return;
    }
    if (entry.type !== "response_item") return;
    const id = string(payload.id) ?? `line-${at}-${this.sequence}`;
    if (payload.type === "message") {
      if (payload.role === "assistant") this.say("assistant", textOf(payload.content), id, at);
      return;
    }
    const callId = string(payload.call_id);
    if (!callId) return;
    if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      const input = payload.arguments ?? payload.input;
      this.startTool(callId, string(payload.name) ?? "도구", wrappedCommand(input) ?? input, at);
    } else if (payload.type === "local_shell_call") this.startTool(callId, "shell", payload.action, at);
    else if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") this.open.delete(callId);
  }
}

/** Newer Codex runs shell commands from a script (`tools.exec_command({cmd:"npm test",…})`); the command is what says what it does. */
function wrappedCommand(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const literal = /\bexec_command\(\{\s*"?cmd"?\s*:\s*("(?:[^"\\]|\\.)*")/.exec(input)?.[1];
  if (!literal) return null;
  try {
    return string(JSON.parse(literal));
  } catch {
    return null;
  }
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => (isRecord(part) && typeof part.text === "string" ? [part.text] : [])).join("\n");
}
