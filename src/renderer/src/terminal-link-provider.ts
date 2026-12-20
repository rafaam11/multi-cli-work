import type { TerminalPathEntry } from "@shared/terminal-path-types";
import type { IBufferCell, ILink, ILinkProvider, Terminal } from "@xterm/xterm";
import { cellRange, findPathCandidates, logicalLineText, type BufferCell } from "./terminal-file-links";

export type ResolvedFileLink = TerminalPathEntry;

export interface FileLinkPosition {
  line: number;
  column: number;
}

interface FileLinkProviderOptions {
  /** Main's answer for a printed path. */
  resolve(raw: string): Promise<ResolvedFileLink | null>;
  open(link: ResolvedFileLink, position: FileLinkPosition | null): void;
  /** Lets tests run without real time. */
  now?: () => number;
}

const CACHE_LIMIT = 500;
const CACHE_TTL_MS = 30_000;
/** A logical line longer than this many rows is a wall of output, not something to scan. */
const MAX_WRAPPED_ROWS = 8;
const MAX_CANDIDATES_PER_LINE = 20;
const HOVER_TITLE = "Ctrl+클릭으로 열기";

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const CLOSING_BRACKETS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

export interface WebUrlMatch {
  url: string;
  start: number;
  end: number;
}

function countChar(text: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ch) count += 1;
  }
  return count;
}

function trimUrlCandidate(raw: string): string {
  let text = raw;
  for (;;) {
    const before = text;
    text = text.replace(TRAILING_PUNCTUATION, "");
    const last = text.at(-1);
    if (last && last in CLOSING_BRACKETS) {
      const open = CLOSING_BRACKETS[last]!;
      if (countChar(text, last) > countChar(text, open)) {
        text = text.slice(0, -1);
      }
    }
    if (text === before) break;
  }
  return text;
}

/** Finds http(s) URLs in a logical terminal line, trimming trailing punctuation and unbalanced brackets. */
export function findWebUrls(text: string): WebUrlMatch[] {
  const matches: WebUrlMatch[] = [];
  URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_PATTERN.exec(text)) !== null) {
    const candidate = trimUrlCandidate(match[0]);
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      matches.push({ url: candidate, start: match.index, end: match.index + candidate.length });
    } catch {
      // Malformed URL — ignore.
    }
  }
  return matches;
}

function readLogicalLine(terminal: Terminal, y: number) {
  const buffer = terminal.buffer.active;
  let first = y - 1;
  while (first > 0 && buffer.getLine(first)?.isWrapped && y - 1 - first < MAX_WRAPPED_ROWS) first -= 1;
  const rows: BufferCell[][] = [];
  let reusable: IBufferCell | undefined;
  for (let row = first; rows.length < MAX_WRAPPED_ROWS; row += 1) {
    const line = buffer.getLine(row);
    if (!line || (row > first && !line.isWrapped)) break;
    const cells: BufferCell[] = [];
    for (let x = 0; x < line.length; x += 1) {
      const cell = line.getCell(x, reusable);
      if (!cell) break;
      reusable = cell;
      cells.push({ chars: cell.getChars(), width: cell.getWidth() });
    }
    rows.push(cells);
  }
  return logicalLineText(rows, first);
}

/**
 * Turns http(s) URLs printed in a terminal (including GitHub PR/issue/commit links) into Ctrl+click
 * links. Plain clicks still select text.
 */
export function createWebLinkProvider(
  terminal: Terminal,
  options: { open(url: string): void },
): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const logical = readLogicalLine(terminal, y);
      const links: ILink[] = findWebUrls(logical.text)
        .map((match) => ({ match, range: cellRange(logical, match.start, match.end) }))
        .filter(({ range }) => range.start.y <= y && range.end.y >= y)
        .slice(0, MAX_CANDIDATES_PER_LINE)
        .map(({ match, range }): ILink => {
          const hoverTitle = `Ctrl+클릭으로 열기: ${match.url}`;
          return {
            range,
            text: match.url,
            decorations: { underline: true, pointerCursor: true },
            activate(event) {
              if (!event.ctrlKey && !event.metaKey) return;
              options.open(match.url);
            },
            hover() {
              if (terminal.element) terminal.element.title = hoverTitle;
            },
            leave() {
              if (terminal.element?.title === hoverTitle) terminal.element.title = "";
            },
          };
        });
      callback(links.length > 0 ? links : undefined);
    },
  };
}

/**
 * Turns file paths a session prints into Ctrl+click links. Hovering asks main whether a candidate is
 * a real file under the session's own folder or worktree (cached, since the pointer passes over the
 * same lines again and again), and only those become links. A plain click still selects text.
 */
export function createFileLinkProvider(terminal: Terminal, options: FileLinkProviderOptions): ILinkProvider {
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; value: Promise<ResolvedFileLink | null> }>();
  const resolveCached = (raw: string) => {
    const hit = cache.get(raw);
    if (hit && now() - hit.at < CACHE_TTL_MS) return hit.value;
    const value = options.resolve(raw).catch(() => null);
    cache.delete(raw);
    cache.set(raw, { at: now(), value });
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    return value;
  };

  return {
    provideLinks(y, callback) {
      const logical = readLogicalLine(terminal, y);
      const candidates = findPathCandidates(logical.text)
        .map((candidate) => ({ candidate, range: cellRange(logical, candidate.start, candidate.end) }))
        .filter(({ range }) => range.start.y <= y && range.end.y >= y)
        .slice(0, MAX_CANDIDATES_PER_LINE);
      if (candidates.length === 0) {
        callback(undefined);
        return;
      }
      void Promise.all(
        candidates.map(async ({ candidate, range }): Promise<ILink | null> => {
          const resolved = await resolveCached(candidate.path);
          if (!resolved) return null;
          const position = candidate.line ? { line: candidate.line, column: candidate.column ?? 1 } : null;
          return {
            range,
            text: logical.text.slice(candidate.start, candidate.end),
            decorations: { underline: true, pointerCursor: true },
            activate(event) {
              if (!event.ctrlKey && !event.metaKey) return;
              options.open(resolved, position);
            },
            hover() {
              if (terminal.element) terminal.element.title = HOVER_TITLE;
            },
            leave() {
              if (terminal.element?.title === HOVER_TITLE) terminal.element.title = "";
            },
          };
        }),
      ).then((links) => {
        const found = links.filter((link): link is ILink => link !== null)
          .sort((a, b) => (b.range.end.y - b.range.start.y) - (a.range.end.y - a.range.start.y) || b.text.length - a.text.length)
          .filter((link, index, all) => !all.slice(0, index).some((other) =>
            other.range.start.y <= link.range.start.y && other.range.start.x <= link.range.start.x &&
            other.range.end.y >= link.range.end.y && other.range.end.x >= link.range.end.x));
        callback(found.length > 0 ? found : undefined);
      });
    },
  };
}
