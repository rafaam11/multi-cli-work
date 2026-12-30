// @vitest-environment node

import { describe, expect, it } from "vitest";
import { classifyUrl, normalizeUrl, siteMatches } from "./origin-policy";

const context = { roots: ["C:\\dev\\app"], allowedSites: ["github.com", "*.example.com"], platform: "win32" as const };

describe("browser url policy", () => {
  it("lets local development addresses and the blank page through", () => {
    for (const url of ["http://localhost:5173/", "https://localhost/x", "http://127.0.0.1:8080/a?b=1", "http://[::1]:3000/", "about:blank"]) {
      expect(classifyUrl(url, context)).toEqual({ kind: "free" });
    }
  });

  it("asks about a web host that is not on the allowed list, by host name", () => {
    expect(classifyUrl("https://news.ycombinator.com/item?id=1", context)).toEqual({ kind: "ask", site: "news.ycombinator.com" });
    expect(classifyUrl("https://gist.github.com/", context)).toEqual({ kind: "ask", site: "gist.github.com" });
    expect(classifyUrl("http://192.168.0.10/", context)).toEqual({ kind: "ask", site: "192.168.0.10" });
    // A look-alike host is not the allowed one.
    expect(classifyUrl("https://github.com.evil.test/", context)).toEqual({ kind: "ask", site: "github.com.evil.test" });
    expect(classifyUrl("https://notexample.com/", context)).toEqual({ kind: "ask", site: "notexample.com" });
  });

  it("frees allowed hosts, exact or by wildcard", () => {
    expect(classifyUrl("https://github.com/a/b", context)).toEqual({ kind: "free" });
    expect(classifyUrl("https://docs.example.com/", context)).toEqual({ kind: "free" });
    expect(classifyUrl("https://example.com/", context)).toEqual({ kind: "free" });
    expect(siteMatches("GitHub.com", " github.com ")).toBe(true);
    expect(siteMatches("a.b.example.com", "*.example.com")).toBe(true);
  });

  it("opens files only inside the session's folder", () => {
    expect(classifyUrl("file:///C:/dev/app/dist/index.html", context)).toEqual({ kind: "free" });
    expect(classifyUrl("file:///c:/DEV/APP/index.html", context)).toEqual({ kind: "free" });
    expect(classifyUrl("file:///C:/dev/app/../secret.html", context).kind).toBe("blocked");
    expect(classifyUrl("file:///C:/dev/app-other/index.html", context).kind).toBe("blocked");
    expect(classifyUrl("file:///C:/Users/me/.ssh/id_rsa", context).kind).toBe("blocked");
    expect(classifyUrl("file:///home/me/app/index.html", { roots: ["/home/me/app"], allowedSites: [], platform: "linux" })).toEqual({ kind: "free" });
  });

  it("refuses other schemes, credentials in the address, and nonsense", () => {
    for (const url of ["chrome://settings", "devtools://devtools/x", "javascript:alert(1)", "data:text/html,hi", "https://user:pw@localhost/", "not a url"]) {
      expect(classifyUrl(url, context).kind).toBe("blocked");
    }
  });

  it("gives a typed address a scheme", () => {
    expect(normalizeUrl("localhost:3000/a")).toBe("http://localhost:3000/a");
    expect(normalizeUrl("127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(normalizeUrl(" example.com/docs ")).toBe("https://example.com/docs");
    expect(normalizeUrl("http://example.com")).toBe("http://example.com");
    expect(normalizeUrl("file:///C:/a.html")).toBe("file:///C:/a.html");
    expect(() => normalizeUrl("  ")).toThrow();
  });
});
