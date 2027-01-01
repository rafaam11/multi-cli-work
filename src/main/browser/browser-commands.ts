/**
 * The browser tools as control commands. A session only ever drives its own browser: the page is
 * picked by who is calling, never by an argument, so one session cannot read or steer another's.
 */

export interface BrowserCommandTarget {
  open(sessionId: string, url: string): Promise<unknown>;
  snapshot(sessionId: string, selector: string | null, options: { main: boolean; from: number }): Promise<unknown>;
  click(sessionId: string, ref: number): Promise<unknown>;
  type(sessionId: string, ref: number, text: string, submit: boolean, clear: boolean): Promise<unknown>;
  key(sessionId: string, combo: string): Promise<unknown>;
  evaluate(sessionId: string, expression: string): Promise<unknown>;
  logs(sessionId: string, clear: boolean): unknown;
  screenshot(sessionId: string, fullPage: boolean): Promise<unknown>;
  requestShow(sessionId: string, reason: string): unknown;
  close(sessionId: string): unknown;
  downloads(sessionId: string): unknown;
  upload(sessionId: string, ref: number, filePath: string): Promise<unknown>;
}

export const BROWSER_COMMAND_PREFIX = "browser-";

const MAX_URL_LENGTH = 4_096;
const MAX_TEXT_LENGTH = 100_000;

function text(value: unknown, label: string, limit: number, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && value.trim().length === 0)) throw new Error(`${label}이(가) 필요합니다.`);
  if (value.length > limit) throw new Error(`${label}이(가) 너무 깁니다(${limit}자까지).`);
  return value;
}

function flag(value: unknown, label: string, fallback = false): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(`${label}은(는) true 또는 false입니다.`);
  return value;
}

function ref(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100_000) {
    throw new Error("ref는 browser_snapshot이 보여 준 [번호]입니다.");
  }
  return value;
}

function lineNumber(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10_000_000) throw new Error("from은 0 이상의 줄 번호입니다.");
  return value;
}

export async function handleBrowserCommand(
  command: string,
  args: Record<string, unknown>,
  callerSessionId: string | null,
  browser: BrowserCommandTarget | undefined,
): Promise<unknown> {
  if (!browser) throw new Error("이 앱에는 세션 브라우저가 없습니다.");
  if (!callerSessionId) throw new Error("브라우저 도구는 멀티 터미널 작업기가 띄운 세션 안에서만 쓸 수 있습니다.");
  switch (command) {
    case "browser-open":
      return browser.open(callerSessionId, text(args.url, "url", MAX_URL_LENGTH));
    case "browser-snapshot":
      return browser.snapshot(callerSessionId, args.selector === undefined ? null : text(args.selector, "selector", 1_000), {
        main: flag(args.main, "main"),
        from: lineNumber(args.from),
      });
    case "browser-click":
      return browser.click(callerSessionId, ref(args.ref));
    case "browser-type":
      return browser.type(
        callerSessionId,
        ref(args.ref),
        text(args.text, "text", MAX_TEXT_LENGTH, true),
        flag(args.submit, "submit"),
        flag(args.clear, "clear", true),
      );
    case "browser-key":
      return browser.key(callerSessionId, text(args.key, "key", 64));
    case "browser-eval":
      return browser.evaluate(callerSessionId, text(args.expression, "expression", MAX_TEXT_LENGTH));
    case "browser-logs":
      return browser.logs(callerSessionId, flag(args.clear, "clear"));
    case "browser-screenshot":
      return browser.screenshot(callerSessionId, flag(args.fullPage, "fullPage"));
    case "browser-show":
      return browser.requestShow(callerSessionId, text(args.reason, "reason", 200));
    case "browser-close":
      return browser.close(callerSessionId);
    case "browser-downloads":
      return browser.downloads(callerSessionId);
    case "browser-upload":
      return browser.upload(callerSessionId, ref(args.ref), text(args.path, "path", MAX_URL_LENGTH));
    default:
      throw new Error(`알 수 없는 명령: ${command}`);
  }
}
