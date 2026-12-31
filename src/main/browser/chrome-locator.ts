import path from "node:path";

export type BrowserKind = "chrome" | "edge";

export interface LocatedBrowser {
  path: string;
  kind: BrowserKind;
}

export interface LocateBrowserOptions {
  /** settings.browser.executablePath; "" means find one. */
  override: string;
  /** MULTI_CLI_WORK_BROWSER_PATH wins over everything (tests, odd installs). */
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  exists(file: string): boolean;
}

/**
 * Only Chrome and Chromium are found automatically. Edge is left out on purpose: on Windows its
 * launcher process exits at once and another process takes over, which closes the debugging pipe.
 * A path the user writes in settings is still tried as given.
 */
function candidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === "win32") {
    const join = path.win32.join;
    return [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]
      .filter((root): root is string => Boolean(root))
      .map((root) => join(root, "Google", "Chrome", "Application", "chrome.exe"));
  }
  if (platform === "darwin") return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
}

function kindOf(file: string): BrowserKind {
  const name = file.replace(/\\/g, "/").split("/").pop()!.toLowerCase();
  return name.includes("msedge") || name.includes("microsoft-edge") || name.includes("microsoft edge") ? "edge" : "chrome";
}

export function locateBrowser(options: LocateBrowserOptions): LocatedBrowser | null {
  const chosen = options.env.MULTI_CLI_WORK_BROWSER_PATH?.trim() || options.override.trim();
  if (chosen) {
    // A missing chosen path is an error for the user to see, not a cue to pick another browser.
    return options.exists(chosen) ? { path: chosen, kind: kindOf(chosen) } : null;
  }
  const found = candidates(options.platform, options.env).find((file) => options.exists(file));
  return found ? { path: found, kind: "chrome" } : null;
}
