// @vitest-environment node

import { describe, expect, it } from "vitest";
import { locateBrowser } from "./chrome-locator";

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CHROME_USER = "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const winEnv = { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };

function locate(files: string[], extra: { override?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}) {
  return locateBrowser({
    override: extra.override ?? "",
    env: { ...winEnv, ...extra.env },
    platform: extra.platform ?? "win32",
    exists: (file) => files.includes(file),
  });
}

describe("locateBrowser", () => {
  it("finds Chrome in Program Files, then in the user's own install", () => {
    expect(locate([CHROME, CHROME_USER])).toEqual({ path: CHROME, kind: "chrome" });
    expect(locate([CHROME_USER])).toEqual({ path: CHROME_USER, kind: "chrome" });
  });

  it("does not fall back to Edge on its own: its launcher hands off and the pipe dies", () => {
    expect(locate([EDGE])).toBeNull();
    expect(locate([])).toBeNull();
  });

  it("uses the path from settings, and calls an Edge binary edge", () => {
    expect(locate([CHROME, EDGE], { override: EDGE })).toEqual({ path: EDGE, kind: "edge" });
    expect(locate([CHROME, "D:\\tools\\chrome.exe"], { override: "D:\\tools\\chrome.exe" })).toEqual({ path: "D:\\tools\\chrome.exe", kind: "chrome" });
  });

  it("lets the environment variable win over the setting", () => {
    expect(locate([CHROME, EDGE, "D:\\c\\chrome.exe"], { override: EDGE, env: { MULTI_CLI_WORK_BROWSER_PATH: "D:\\c\\chrome.exe" } })).toEqual({
      path: "D:\\c\\chrome.exe",
      kind: "chrome",
    });
  });

  it("does not quietly swap in another browser when the chosen path is missing", () => {
    expect(locate([CHROME], { override: "D:\\gone\\chrome.exe" })).toBeNull();
    expect(locate([CHROME], { env: { MULTI_CLI_WORK_BROWSER_PATH: "D:\\gone\\chrome.exe" } })).toBeNull();
  });

  it("knows where Chrome and Chromium live on Linux and macOS", () => {
    expect(locate(["/usr/bin/chromium"], { platform: "linux" })).toEqual({ path: "/usr/bin/chromium", kind: "chrome" });
    expect(locate(["/usr/bin/microsoft-edge"], { platform: "linux" })).toBeNull();
    const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    expect(locate([mac], { platform: "darwin" })).toEqual({ path: mac, kind: "chrome" });
  });
});
