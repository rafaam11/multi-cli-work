/**
 * Reads `OSC 7501` terminal status reports out of a session's output — the protocol Antigravity CLI
 * uses to tell a terminal what it is doing. A report is `ESC ] 7501 ; key=value:key=value… BEL`
 * (or ST), with `state` one of the values below, an optional `kind` saying what it is blocked on,
 * and `title` (the conversation's) and `msg` base64-encoded UTF-8. `7501;?` is the CLI asking whether
 * the terminal supports reports; it carries no state and is skipped.
 *
 * Verified against agy 1.6.1:
 *   7501;state=blocked:kind=auth:app=antigravity:msg=<b64 "Sign in required">
 *   7501;state=working:app=antigravity:title=<b64>
 *   7501;state=done:app=antigravity:title=<b64>:msg=<b64 last reply>
 *   7501;state=idle:app=antigravity:title=<b64>
 */

export const OSC_STATUS_STATES = ["idle", "working", "blocked", "done", "error"] as const;
export type OscStatusState = (typeof OSC_STATUS_STATES)[number];

export interface OscStatusReport {
  state: OscStatusState;
  kind: string | null;
  title: string | null;
  message: string | null;
}

export interface OscStatusScanner {
  scan(chunk: string): OscStatusReport[];
}

const PREFIX = "\u001b]7501;";
/** A title and a message ride along base64-encoded; past this, an unterminated prefix is not a report. */
const MAX_CARRY = 4_096;

export function createOscStatusScanner(): OscStatusScanner {
  let carry = "";
  return {
    scan(chunk) {
      const text = carry + chunk;
      carry = "";
      const reports: OscStatusReport[] = [];
      let index = 0;
      for (;;) {
        const start = text.indexOf(PREFIX, index);
        if (start === -1) break;
        const bodyStart = start + PREFIX.length;
        const bel = text.indexOf("\u0007", bodyStart);
        const st = text.indexOf("\u001b\\", bodyStart);
        const end = bel !== -1 && (st === -1 || bel < st) ? bel : st;
        if (end === -1) {
          const pending = text.slice(start);
          if (pending.length <= MAX_CARRY) carry = pending;
          return reports;
        }
        const body = text.slice(bodyStart, end);
        const parsed = body.includes("\u001b") ? null : parseReport(body);
        if (parsed) reports.push(parsed);
        index = end + (end === bel ? 1 : 2);
      }
      for (let length = Math.min(PREFIX.length - 1, text.length); length > 0; length -= 1) {
        if (text.endsWith(PREFIX.slice(0, length))) {
          carry = PREFIX.slice(0, length);
          break;
        }
      }
      return reports;
    },
  };
}

function parseReport(body: string): OscStatusReport | null {
  const fields = new Map<string, string>();
  for (const pair of body.split(":")) {
    const equals = pair.indexOf("=");
    if (equals > 0) fields.set(pair.slice(0, equals), pair.slice(equals + 1));
  }
  const state = fields.get("state");
  if (!state || !(OSC_STATUS_STATES as readonly string[]).includes(state)) return null;
  return {
    state: state as OscStatusState,
    kind: fields.get("kind") || null,
    title: decodeText(fields.get("title")),
    message: decodeText(fields.get("msg")),
  };
}

/** Null for anything that does not decode to printable text — a title is shown, not interpreted. */
function decodeText(value: string | undefined): string | null {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const text = Buffer.from(value, "base64").toString("utf8");
  if (!text.trim() || text.includes("\ufffd") || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) return null;
  return text.trim();
}
