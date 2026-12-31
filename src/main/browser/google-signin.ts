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

export const GOOGLE_SIGN_IN_NOTE = "구글 로그인은 사용자가 로그인 창에서 해야 합니다. browser_show로 사용자를 부르고 기다리세요.";
