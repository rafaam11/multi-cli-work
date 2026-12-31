/**
 * Google refuses sign-in in a browser that is being driven, and a session must never type a
 * person's account details anyway. So a session's page that lands on one of these screens stops
 * there: the user signs in from the sign-in window instead.
 */

const PROMPT_PATHS = [/^\/(v\d+\/)?signin\//i, /^\/ServiceLogin/i, /^\/AddSession/i, /^\/AccountChooser/i, /^\/InteractiveLogin/i, /^\/o\/oauth2\/.*\/identifier/i];

/** True on a Google page that is waiting for the user's credentials, not one a signed-in user passes through. */
export function isGoogleSignInPrompt(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "accounts.google.com") return false;
  return PROMPT_PATHS.some((pattern) => pattern.test(parsed.pathname));
}

/**
 * Any page on Google's account host. A session may pass through it (every Google site sends a
 * signed-in user that way) but never act on it: script there runs as the signed-in account.
 */
export function isGoogleAccountHost(url: string): boolean {
  try {
    return new URL(url).hostname === "accounts.google.com";
  } catch {
    return false;
  }
}

export const GOOGLE_ACCOUNT_NOTE = "구글 계정 페이지(accounts.google.com)에서는 세션이 입력하거나 스크립트를 실행할 수 없습니다.";
export const GOOGLE_SIGN_IN_NOTE = "구글 로그인은 사용자가 로그인 창에서 해야 합니다. browser_show로 사용자를 부르고 기다리세요.";
