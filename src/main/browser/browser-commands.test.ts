// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { handleBrowserCommand, type BrowserCommandTarget } from "./browser-commands";

function target(): BrowserCommandTarget {
  return {
    open: vi.fn(async () => ({ url: "http://localhost/" })),
    snapshot: vi.fn(async () => ({ outline: "" })),
    click: vi.fn(async () => ({ clicked: "button" })),
    type: vi.fn(async () => ({ typed: 2 })),
    key: vi.fn(async () => ({ pressed: "Enter" })),
    evaluate: vi.fn(async () => ({ result: "1" })),
    logs: vi.fn(() => ({ entries: [] })),
    screenshot: vi.fn(async () => ({ path: "shot.png" })),
    requestShow: vi.fn(() => ({ shown: false })),
    close: vi.fn(() => ({ closed: true })),
    downloads: vi.fn(() => ({ folder: "d", files: [] })),
    upload: vi.fn(async () => ({ uploaded: "a.csv", size: 1 })),
  };
}

describe("browser commands", () => {
  it("drives the caller's own browser, with the defaults filled in", async () => {
    const browser = target();
    await handleBrowserCommand("browser-open", { url: "localhost:3000" }, "s1", browser);
    await handleBrowserCommand("browser-snapshot", {}, "s1", browser);
    await handleBrowserCommand("browser-snapshot", { selector: "main" }, "s1", browser);
    await handleBrowserCommand("browser-snapshot", { main: true, from: 40 }, "s1", browser);
    await handleBrowserCommand("browser-click", { ref: 3 }, "s1", browser);
    await handleBrowserCommand("browser-type", { ref: 0, text: "" }, "s1", browser);
    await handleBrowserCommand("browser-type", { ref: 1, text: "hi", submit: true, clear: false }, "s1", browser);
    await handleBrowserCommand("browser-logs", {}, "s1", browser);
    await handleBrowserCommand("browser-screenshot", { fullPage: true }, "s1", browser);
    await handleBrowserCommand("browser-show", { reason: "로그인 필요" }, "s1", browser);
    await handleBrowserCommand("browser-close", {}, "s1", browser);
    expect(await handleBrowserCommand("browser-downloads", {}, "s1", browser)).toEqual({ folder: "d", files: [] });
    expect(browser.downloads).toHaveBeenCalledWith("s1");
    expect(await handleBrowserCommand("browser-upload", { ref: 4, path: "out/a.csv" }, "s1", browser)).toEqual({ uploaded: "a.csv", size: 1 });
    expect(browser.upload).toHaveBeenCalledWith("s1", 4, "out/a.csv");
    await expect(handleBrowserCommand("browser-upload", { ref: 4 }, "s1", browser)).rejects.toThrow("path이(가) 필요합니다.");
    expect(browser.open).toHaveBeenCalledWith("s1", "localhost:3000");
    expect(browser.snapshot).toHaveBeenNthCalledWith(1, "s1", null, { main: false, from: 0 });
    expect(browser.snapshot).toHaveBeenNthCalledWith(2, "s1", "main", { main: false, from: 0 });
    expect(browser.snapshot).toHaveBeenNthCalledWith(3, "s1", null, { main: true, from: 40 });
    await expect(handleBrowserCommand("browser-snapshot", { from: -1 }, "s1", browser)).rejects.toThrow("from은 0 이상의 줄 번호입니다.");
    expect(browser.click).toHaveBeenCalledWith("s1", 3);
    expect(browser.type).toHaveBeenNthCalledWith(1, "s1", 0, "", false, true);
    expect(browser.type).toHaveBeenNthCalledWith(2, "s1", 1, "hi", true, false);
    expect(browser.logs).toHaveBeenCalledWith("s1", false);
    expect(browser.screenshot).toHaveBeenCalledWith("s1", true);
    expect(browser.requestShow).toHaveBeenCalledWith("s1", "로그인 필요");
    expect(browser.close).toHaveBeenCalledWith("s1");
  });

  it("refuses a call that names no session, and an app without a browser", async () => {
    await expect(handleBrowserCommand("browser-open", { url: "localhost" }, null, target())).rejects.toThrow("세션 안에서만");
    await expect(handleBrowserCommand("browser-open", { url: "localhost" }, "s1", undefined)).rejects.toThrow("세션 브라우저가 없습니다");
  });

  it("refuses malformed arguments before touching the browser", async () => {
    const browser = target();
    await expect(handleBrowserCommand("browser-open", {}, "s1", browser)).rejects.toThrow("url");
    await expect(handleBrowserCommand("browser-open", { url: "  " }, "s1", browser)).rejects.toThrow("url");
    await expect(handleBrowserCommand("browser-click", { ref: "3" }, "s1", browser)).rejects.toThrow("ref");
    await expect(handleBrowserCommand("browser-click", { ref: -1 }, "s1", browser)).rejects.toThrow("ref");
    await expect(handleBrowserCommand("browser-type", { ref: 1 }, "s1", browser)).rejects.toThrow("text");
    await expect(handleBrowserCommand("browser-type", { ref: 1, text: "a", submit: "yes" }, "s1", browser)).rejects.toThrow("submit");
    await expect(handleBrowserCommand("browser-nope", {}, "s1", browser)).rejects.toThrow("알 수 없는 명령");
    expect(browser.open).not.toHaveBeenCalled();
    expect(browser.click).not.toHaveBeenCalled();
    expect(browser.type).not.toHaveBeenCalled();
  });
});
