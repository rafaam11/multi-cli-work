const OSC_9_9 = "\u001b]9;9;";
const OSC_7 = "\u001b]7;";
const PREFIXES = [OSC_9_9, OSC_7] as const;
/** Longest OSC CWD sequence we carry across PTY chunks; stray prefixes are dropped past this. */
const MAX_CARRY = 1024;

export interface OscCwdScanner {
  scan(chunk: string): string[];
}

/**
 * Extracts working-directory reports from a shell's PTY output:
 * - ConEmu / Windows Terminal `OSC 9;9;<path>` (BEL or ST terminated)
 * - Standard `OSC 7;file://<host>/<encoded-path>` (BEL or ST terminated)
 *
 * Bounded carry handles sequences split across arbitrary PTY chunks.
 */
export function createOscCwdScanner(): OscCwdScanner {
  let carry = "";
  return {
    scan(chunk) {
      const text = carry + chunk;
      carry = "";
      const updates: string[] = [];
      let index = 0;
      for (;;) {
        const next9 = text.indexOf(OSC_9_9, index);
        const next7 = text.indexOf(OSC_7, index);
        if (next9 === -1 && next7 === -1) break;
        const is9 = next9 !== -1 && (next7 === -1 || next9 < next7);
        const start = is9 ? next9 : next7;
        const prefix = is9 ? OSC_9_9 : OSC_7;
        const bodyStart = start + prefix.length;
        const bel = text.indexOf("\u0007", bodyStart);
        const st = text.indexOf("\u001b\\", bodyStart);
        const end = bel !== -1 && (st === -1 || bel < st) ? bel : st;
        if (end === -1) {
          const pending = text.slice(start);
          if (pending.length <= MAX_CARRY) carry = pending;
          return updates;
        }
        const body = text.slice(bodyStart, end);
        if (!body.includes("\u001b")) {
          const parsed = is9 ? parseOsc99(body) : parseOsc7(body);
          if (parsed) updates.push(parsed);
        }
        index = end + (end === bel ? 1 : 2);
      }
      // Keep any trailing partial prefix (e.g. `\u001b]9;` at the end of a chunk).
      let bestCarry = "";
      for (const prefix of PREFIXES) {
        for (let length = Math.min(prefix.length - 1, text.length); length > 0; length -= 1) {
          if (text.endsWith(prefix.slice(0, length)) && length > bestCarry.length) {
            bestCarry = prefix.slice(0, length);
            break;
          }
        }
      }
      carry = bestCarry;
      return updates;
    },
  };
}

function parseOsc99(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  return trimmed;
}

function parseOsc7(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "file:") return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (!pathname) return null;
  // Windows drive letter URI: `file:///C:/Users/name` -> `C:\Users\name`
  if (/^\/[a-zA-Z]:\//.test(pathname)) {
    return pathname.slice(1).replace(/\//g, "\\");
  }
  // UNC path: `file://server/share/dir`
  if (url.hostname && url.hostname.toLowerCase() !== "localhost" && pathname.startsWith("/")) {
    // POSIX shells often send `file://<hostname>/home/user` with the local hostname;
    // keep POSIX pathname as `/home/user`.
    return pathname;
  }
  return pathname;
}
