// @vitest-environment node

// Drives a real Chrome on a throwaway profile against local pages. Opt-in, because it opens a
// browser: MCW_REAL_CHROME=1 npx vitest run src/main/browser/real-chrome.test.ts --pool=threads

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentBrowserState } from "../../shared/agent-browser-types";
import { AgentBrowser } from "./agent-browser";
import { ChromeHost } from "./chrome-host";
import { locateBrowser } from "./chrome-locator";
import { SessionDownloads } from "./session-downloads";

const located = locateBrowser({ override: "", env: process.env, platform: process.platform, exists: fs.existsSync });
const enabled = process.env.MCW_REAL_CHROME === "1" && located !== null;

const html = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;

describe.skipIf(!enabled)("a session's browser on a real Chrome", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcw-real-chrome-"));
  const sites: string[] = [];
  const states: AgentBrowserState[] = [];
  const hits: string[] = [];
  const chips: string[] = [];
  const notices: string[] = [];
  let server: http.Server;
  let port = 0;
  let host: ChromeHost;
  let browser: AgentBrowser;
  let downloads: SessionDownloads;
  let ids = 0;

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      const url = request.url ?? "/";
      hits.push(`${request.headers.host}${url}`);
      if (url === "/key.json") {
        response.writeHead(200, { "content-type": "application/json", "content-disposition": 'attachment; filename="service-key.json"' });
        response.end('{"private_key":"do-not-echo"}');
        return;
      }
      if (url === "/redirect") {
        response.writeHead(302, { location: `http://127.0.0.2:${port}/outside` });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (url === "/console") {
        const menu = Array.from({ length: 40 }, (_, index) => `<a href="/menu-${index}">메뉴 ${index}</a>`).join("");
        const rows = Array.from({ length: 700 }, (_, index) => `<p>행 ${index} — 이 줄은 개요가 잘릴 만큼 길어야 해서 글자를 채운다</p>`).join("");
        response.end(html("Console", `<nav>${menu}</nav><main><h1>서비스 계정</h1>${rows}<button onclick="document.title='pressed'">끝 버튼</button></main>`));
        return;
      }
      if (url === "/") {
        response.end(
          html(
            "Dev page",
            `<h1>Orders</h1><button id="go">눌러 보기</button><input id="name" placeholder="이름"><p id="out"></p>
             <a href="/second" target="_blank">새 창 링크</a>
             <a href="/key.json">키 만들기</a>
             <label>첨부 <input type="file" id="attach" onchange="document.getElementById('out').textContent = 'picked:' + this.files[0].name + ':' + this.files[0].size"></label>
             <button id="gsi" onclick="window.open('https://accounts.google.com/o/oauth2/v2/auth?client_id=test', 'gsi', 'width=480,height=640')">구글로 로그인</button>
             <script>
               document.getElementById("go").addEventListener("click", (e) => { document.getElementById("out").textContent = "trusted:" + e.isTrusted; console.error("clicked"); });
               document.getElementById("name").addEventListener("keydown", (e) => { if (e.key === "Enter") document.getElementById("out").textContent = "entered:" + e.target.value; });
             </script>`,
          ),
        );
      } else response.end(html(url.slice(1) || "page", `<h1>${url}</h1>`));
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    port = (server.address() as { port: number }).port;
    host = new ChromeHost({
      locate: () => located,
      profileRoot: path.join(root, "profile"),
      spawn,
      onModeChanged: () => browser.modeChanged(),
      onDrivingLost: () => browser.drivingLost(),
    });
    downloads = new SessionDownloads(path.join(root, "downloads"));
    await downloads.prepare();
    browser = new AgentBrowser({
      chrome: host,
      downloads,
      browserKind: () => located!.kind,
      cwdOf: () => root,
      enabled: () => true,
      allowedSites: () => sites,
      allowSite: async (site) => void sites.push(site),
      screenshotDir: path.join(root, "shots"),
      setChip: (sessionId, chip) => void chips.push(`${sessionId}:${chip.key}:set`),
      clearChip: (sessionId, key) => void chips.push(`${sessionId}:${key}:cleared`),
      publish: (state) => void states.push(state),
      notify: (sessionId, text) => void notices.push(`${sessionId}: ${text}`),
      canNotify: () => true,
      idFactory: () => `approval-${++ids}`,
    });
  });

  afterAll(async () => {
    await browser.dispose();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  const refOf = (outline: string, text: string) => Number(/\[(\d+)\]/.exec(outline.split("\n").find((line) => line.includes(text)) ?? "")?.[1] ?? -1);
  const waitFor = async (check: () => boolean, ms = 8_000) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(check()).toBe(true);
  };

  it("opens, reads, clicks, types, logs and captures a page in a window nobody sees", async () => {
    const opened = await browser.open("s1", `127.0.0.1:${port}`);
    expect(opened).toMatchObject({ url: `http://127.0.0.1:${port}/`, title: "Dev page", status: 200 });
    expect(browser.state().pages[0]).toMatchObject({ visible: false, needsGoogleSignIn: false });

    const snapshot = (await browser.snapshot("s1", null)) as { outline: string };
    expect(snapshot.outline).toContain("Orders");
    await browser.click("s1", refOf(snapshot.outline, "눌러 보기"));
    expect(await browser.evaluate("s1", "document.getElementById('out').textContent")).toEqual({ result: '"trusted:true"' });
    expect(browser.logs("s1", false).entries).toContainEqual({ kind: "console", level: "error", text: "clicked" });

    await browser.type("s1", refOf(snapshot.outline, "이름"), "홍길동", true, true);
    expect(await browser.evaluate("s1", "document.getElementById('out').textContent")).toEqual({ result: '"entered:홍길동"' });

    expect(await browser.evaluate("s1", "({ w: innerWidth, h: innerHeight, focus: document.hasFocus() })")).toEqual({
      result: JSON.stringify({ w: 1280, h: 800, focus: true }, null, 2),
    });
    const shot = await browser.screenshot("s1", false);
    expect(fs.statSync(shot.path).size).toBeGreaterThan(3_000);
  }, 60_000);

  it("holds a redirect to another host until the user answers, and stays put when they refuse", async () => {
    hits.length = 0;
    const refused = browser.open("s1", `http://127.0.0.1:${port}/redirect`);
    await waitFor(() => browser.state().approvals.length === 1);
    expect(browser.state().approvals[0]).toMatchObject({ sessionId: "s1", site: "127.0.0.2" });
    expect(hits.some((hit) => hit.includes("/outside"))).toBe(false);
    browser.answerApproval(browser.state().approvals[0].id, "deny");
    expect(await refused).toMatchObject({ url: `http://127.0.0.1:${port}/`, loadError: expect.stringContaining("허용하지 않았습니다") });
    expect(hits.some((hit) => hit.includes("/outside"))).toBe(false);

    const allowed = browser.open("s1", `http://127.0.0.1:${port}/redirect`);
    await waitFor(() => browser.state().approvals.length === 1);
    browser.answerApproval(browser.state().approvals[0].id, "allow");
    expect(await allowed).toMatchObject({ url: `http://127.0.0.2:${port}/outside`, status: 200 });
    expect(sites).toEqual(["127.0.0.2"]);
  }, 60_000);

  it("refuses a file outside the session's folder and opens one inside it", async () => {
    fs.writeFileSync(path.join(root, "inside.html"), html("Inside", "<h1>inside</h1>"));
    await expect(browser.open("s1", "file:///C:/Windows/win.ini")).rejects.toThrow("세션 폴더 밖의 파일은 열 수 없습니다.");
    const opened = await browser.open("s1", `file:///${path.join(root, "inside.html").replace(/\\/g, "/")}`);
    expect(opened).toMatchObject({ title: "Inside" });
  }, 60_000);

  it("opens what a page sends to a new tab in the session's own tab", async () => {
    await browser.open("s1", `http://127.0.0.1:${port}/`);
    const snapshot = (await browser.snapshot("s1", null)) as { outline: string };
    await browser.click("s1", refOf(snapshot.outline, "새 창 링크"));
    await waitFor(() => browser.state().pages[0].url.endsWith("/second"));
    expect(browser.state().pages).toHaveLength(1);
  }, 60_000);

  it("leaves a Google sign-in popup open for the user, and closes it with the session's window", async () => {
    await browser.open("s1", `http://127.0.0.1:${port}/`);
    const snapshot = (await browser.snapshot("s1", null)) as { outline: string };
    chips.length = 0;
    await browser.click("s1", refOf(snapshot.outline, "구글로 로그인"));
    await waitFor(() => chips.includes("s1:browser-popup:set"));
    // The opener stayed where it was: the popup was not folded into the session's tab.
    expect(browser.state().pages[0].url).toBe(`http://127.0.0.1:${port}/`);
    expect(await browser.evaluate("s1", "document.title")).toEqual({ result: '"Dev page"' });
    browser.close("s1");
    expect(chips).toContain("s1:browser-popup:cleared");
  }, 60_000);

  it("saves what the page downloads in the session's folder and hands back the path, not the file", async () => {
    await browser.open("s1", `http://127.0.0.1:${port}/`);
    const snapshot = (await browser.snapshot("s1", null)) as { outline: string };
    const clicked = (await browser.click("s1", refOf(snapshot.outline, "키 만들기"))) as { downloads?: Array<{ path: string }> };
    await waitFor(() => downloads.list("s1").some((file) => file.state === "done"));
    const listed = await browser.downloads("s1");
    expect(listed.folder).toBe(downloads.dirOf("s1"));
    expect(listed.files).toEqual([{ name: "service-key.json", path: path.join(downloads.dirOf("s1"), "service-key.json"), size: 29, state: "done" }]);
    expect(fs.readFileSync(listed.files[0].path!, "utf8")).toBe('{"private_key":"do-not-echo"}');
    expect(JSON.stringify([clicked, listed])).not.toContain("do-not-echo");
    // The page the link was on is still there.
    expect(browser.state().pages[0].url).toBe(`http://127.0.0.1:${port}/`);

    // Opening the address directly is a download too, not a page that failed to load.
    const opened = (await browser.open("s1", `http://127.0.0.1:${port}/key.json`)) as { loadError?: string; downloads?: Array<{ name: string }> };
    expect(opened.loadError).toBeUndefined();
    expect(opened.downloads?.map((file) => file.name)).toEqual(["service-key (2).json"]);
  }, 60_000);

  it("chooses a file from the session's folder in a file input, and refuses one from elsewhere", async () => {
    fs.writeFileSync(path.join(root, "보고서.csv"), "a,b\n1,2\n");
    await browser.open("s1", `http://127.0.0.1:${port}/`);
    const snapshot = (await browser.snapshot("s1", null)) as { outline: string };
    const input = refOf(snapshot.outline, "input(file)");
    expect(await browser.upload("s1", input, "보고서.csv")).toEqual({ uploaded: "보고서.csv", size: 8 });
    expect(await browser.evaluate("s1", "document.getElementById('out').textContent")).toEqual({ result: '"picked:보고서.csv:8"' });
    await expect(browser.upload("s1", input, "C:/Windows/win.ini")).rejects.toThrow("세션 폴더 밖의 파일은 올릴 수 없습니다.");
    await expect(browser.upload("s1", refOf(snapshot.outline, "눌러 보기"), "보고서.csv")).rejects.toThrow("파일을 고르는 입력이 아닙니다");
  }, 60_000);

  it("reads only the main region, and continues an outline that was cut, with the same element numbers", async () => {
    await browser.open("s1", `http://127.0.0.1:${port}/console`);
    const whole = (await browser.snapshot("s1", null)) as { outline: string; truncated: boolean; next?: number };
    expect(whole.outline).toContain("메뉴 0");

    const main = (await browser.snapshot("s1", null, { main: true, from: 0 })) as { outline: string; truncated: boolean; next?: number; elements: number };
    expect(main.outline.startsWith("# 서비스 계정")).toBe(true);
    expect(main.outline).not.toContain("메뉴 0");
    expect(main.truncated).toBe(true);
    expect(main.next).toBeGreaterThan(100);
    expect(main.outline).not.toContain("끝 버튼");
    // Every element is numbered even when its line was cut off: the button is the only one in main.
    expect(main.elements).toBe(1);

    const rest = (await browser.snapshot("s1", null, { main: true, from: main.next! })) as { outline: string; truncated: boolean; next?: number };
    const lastShown = Number(/행 (\d+)/.exec(main.outline.trimEnd().split("\n").at(-1)!)![1]);
    expect(rest.outline.startsWith(`행 ${lastShown + 1} `)).toBe(true);
    const tail = rest.truncated ? ((await browser.snapshot("s1", null, { main: true, from: rest.next! })) as { outline: string }) : rest;
    expect(tail.outline).toContain('[0] button "끝 버튼"');
    await browser.click("s1", 0);
    expect(browser.state().pages[0].title).toBe("pressed");

    // A page with no main region is given whole, and says so.
    await browser.open("s1", `http://127.0.0.1:${port}/plain`);
    expect(await browser.snapshot("s1", null, { main: true, from: 0 })).toMatchObject({ note: expect.stringContaining("본문 영역") });
  }, 60_000);

  it("dismisses an alert in the hidden window so the page keeps running", async () => {
    await browser.open("s1", `http://127.0.0.1:${port}/`);
    await browser.evaluate("s1", "setTimeout(() => { alert('확인'); window.__after = true; }, 0)");
    await waitFor(() => browser.logs("s1", false).entries.some((entry) => entry.text.includes("대화상자를 자동으로 닫았습니다: 확인")));
    expect(await browser.evaluate("s1", "window.__after")).toEqual({ result: "true" });
  }, 60_000);

  it("brings the window out and sends it back, per session", async () => {
    await browser.open("s2", `http://127.0.0.1:${port}/other`);
    await browser.toggleWindow("s2");
    expect(browser.state().pages.map((page) => [page.sessionId, page.visible])).toEqual([
      ["s1", false],
      ["s2", true],
    ]);
    await browser.toggleWindow("s2");
    expect(browser.state().pages[1].visible).toBe(false);
    expect((await browser.evaluate("s2", "innerWidth")).result).toBe("1280");
    expect(browser.close("s2")).toEqual({ closed: true });
  }, 60_000);

  it.skipIf(process.platform !== "win32")("hands the profile to a sign-in window with no debugger, and takes it back when that closes", async () => {
    await browser.open("s1", `http://127.0.0.1:${port}/`);
    // Through the host, to point the window at a local page; the app itself opens Google's.
    await host.openLogin(`http://127.0.0.1:${port}/login-window`);
    expect(host.mode).toBe("login");
    expect(browser.state()).toMatchObject({ pages: [], loginOpen: true });
    await expect(browser.open("s1", `http://127.0.0.1:${port}/`)).rejects.toThrow("사용자가 로그인 창을 쓰는 중입니다");
    await expect(browser.snapshot("s1", null)).rejects.toThrow("사용자가 로그인 창을 쓰는 중입니다");
    await expect(browser.clearData()).rejects.toThrow("Chrome 창이 열려 있습니다");
    await waitFor(() => hits.some((hit) => hit.endsWith("/login-window")), 15_000);

    // The user closes the window. Found by the profile folder in its command line.
    const marker = path.join(root, "profile").replace(/'/g, "''");
    execFileSync("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -like '*${marker}*' } | ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() } }`,
    ]);
    await waitFor(() => host.mode === "stopped", 20_000);
    expect(browser.state().loginOpen).toBe(false);
    expect(await browser.open("s1", `http://127.0.0.1:${port}/after-login`)).toMatchObject({ title: "after-login" });
  }, 90_000);

  it("closes Chrome on dispose and starts nothing after it", async () => {
    await browser.dispose();
    expect(host.mode).toBe("stopped");
    expect(browser.state().pages).toEqual([]);
    await expect(browser.open("s1", `http://127.0.0.1:${port}/again`)).rejects.toThrow("앱을 끝내는 중입니다");
    expect(host.mode).toBe("stopped");
  }, 60_000);
});
