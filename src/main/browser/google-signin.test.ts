// @vitest-environment node

import { describe, expect, it } from "vitest";
import { isGoogleSignInPrompt } from "./google-signin";
import { classifyUrl } from "./origin-policy";

describe("isGoogleSignInPrompt", () => {
  it("is true on the pages that wait for the user's account", () => {
    for (const url of [
      "https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fconsole.cloud.google.com%2F",
      "https://accounts.google.com/v3/signin/challenge/pwd?TL=x",
      "https://accounts.google.com/signin/v2/identifier",
      "https://accounts.google.com/ServiceLogin?service=cloudconsole",
      "https://accounts.google.com/AddSession?continue=x",
      "https://accounts.google.com/AccountChooser?continue=x",
      "https://accounts.google.com/o/oauth2/v2/auth/identifier?client_id=x",
    ]) {
      expect(isGoogleSignInPrompt(url), url).toBe(true);
    }
  });

  it("is false on pages a signed-in user only passes through, and everywhere else", () => {
    for (const url of [
      "https://accounts.google.com/CheckCookie?continue=x",
      "https://accounts.google.com/SetSID",
      "https://accounts.google.com/ListAccounts",
      "https://accounts.google.com/",
      "https://myaccount.google.com/signin/x",
      "https://console.cloud.google.com/iam-admin/serviceaccounts",
      "https://accounts.google.com.evil.test/v3/signin/identifier",
      "http://localhost:3000/signin/identifier",
      "about:blank",
      "not a url",
    ]) {
      expect(isGoogleSignInPrompt(url), url).toBe(false);
    }
  });
});

describe("Google's account host", () => {
  it("is passed without asking: signed-in users go through it on the way to every Google site", () => {
    const context = { roots: [], allowedSites: [], platform: "win32" as const };
    expect(classifyUrl("https://accounts.google.com/CheckCookie?continue=x", context)).toEqual({ kind: "free" });
    expect(classifyUrl("https://accounts.google.com.evil.test/", context)).toEqual({ kind: "ask", site: "accounts.google.com.evil.test" });
    expect(classifyUrl("https://console.cloud.google.com/", context)).toEqual({ kind: "ask", site: "console.cloud.google.com" });
    expect(classifyUrl("https://user:pw@accounts.google.com/", context).kind).toBe("blocked");
  });
});
