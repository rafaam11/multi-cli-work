// @vitest-environment node

import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CdpClosedError, CdpPipe, type CdpEvent } from "./cdp-pipe";

function setup() {
  const toBrowser = new PassThrough();
  const fromBrowser = new PassThrough();
  const written: string[] = [];
  toBrowser.on("data", (chunk: Buffer) => written.push(chunk.toString("utf8")));
  const pipe = new CdpPipe(toBrowser, fromBrowser);
  const reply = (message: unknown) => fromBrowser.write(`${JSON.stringify(message)}\0`);
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  return { pipe, written, fromBrowser, reply, tick };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("CdpPipe", () => {
  it("writes a NUL-terminated command and resolves with the matching result", async () => {
    const { pipe, written, reply, tick } = setup();
    const result = pipe.send("Browser.getVersion");
    await tick();
    expect(written.join("")).toBe('{"id":1,"method":"Browser.getVersion","params":{}}\0');
    reply({ id: 1, result: { product: "Chrome" } });
    await expect(result).resolves.toEqual({ product: "Chrome" });
  });

  it("rejects with the browser's error message", async () => {
    const { pipe, reply } = setup();
    const result = pipe.send("Target.attachToTarget", { targetId: "x" });
    reply({ id: 1, error: { message: "No target" } });
    await expect(result).rejects.toThrow("No target");
  });

  it("joins a reply split across chunks, even inside a Korean character", async () => {
    const { pipe, fromBrowser } = setup();
    const result = pipe.send("Runtime.evaluate");
    const bytes = Buffer.from(`${JSON.stringify({ id: 1, result: { value: "안녕하세요" } })}\0`, "utf8");
    const cut = bytes.indexOf(Buffer.from("녕", "utf8")) + 1; // one byte into a three-byte character
    fromBrowser.write(bytes.subarray(0, 5));
    fromBrowser.write(bytes.subarray(5, cut));
    fromBrowser.write(bytes.subarray(cut));
    await expect(result).resolves.toEqual({ value: "안녕하세요" });
  });

  it("splits two replies that arrive in one chunk", async () => {
    const { pipe, fromBrowser } = setup();
    const first = pipe.send("A.a");
    const second = pipe.send("B.b");
    fromBrowser.write(`${JSON.stringify({ id: 2, result: { n: 2 } })}\0${JSON.stringify({ id: 1, result: { n: 1 } })}\0`);
    await expect(first).resolves.toEqual({ n: 1 });
    await expect(second).resolves.toEqual({ n: 2 });
  });

  it("addresses a session and hands events to listeners", async () => {
    const { pipe, written, reply, tick } = setup();
    const events: CdpEvent[] = [];
    const off = pipe.on((event) => events.push(event));
    void pipe.send("Page.enable", {}, "S1").catch(() => {});
    await tick();
    expect(JSON.parse(written.join("").slice(0, -1))).toEqual({ id: 1, method: "Page.enable", params: {}, sessionId: "S1" });
    reply({ method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "S1" });
    reply({ method: "Target.targetDestroyed", params: { targetId: "T" } });
    await tick();
    expect(events).toEqual([
      { method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "S1" },
      { method: "Target.targetDestroyed", params: { targetId: "T" }, sessionId: undefined },
    ]);
    off();
    reply({ method: "Page.loadEventFired", params: {} });
    await tick();
    expect(events).toHaveLength(2);
  });

  it("fails everything pending when the browser's end closes, and every later send", async () => {
    const { pipe, fromBrowser, tick } = setup();
    const pendingSend = pipe.send("Page.navigate", { url: "about:blank" });
    fromBrowser.end();
    await expect(pendingSend).rejects.toBeInstanceOf(CdpClosedError);
    await tick();
    expect(pipe.closed).toBe(true);
    await expect(pipe.send("Browser.getVersion")).rejects.toBeInstanceOf(CdpClosedError);
  });

  it("close() rejects what is pending with the given reason", async () => {
    const { pipe } = setup();
    const pendingSend = pipe.send("Page.navigate");
    pipe.close("브라우저가 닫혔습니다.");
    await expect(pendingSend).rejects.toThrow("브라우저가 닫혔습니다.");
    expect(pipe.closed).toBe(true);
  });

  it("gives up on a command after its time limit and drops the late reply", async () => {
    vi.useFakeTimers();
    const { pipe, fromBrowser } = setup();
    const result = pipe.send("Page.captureScreenshot", {}, undefined, 25_000);
    const outcome = expect(result).rejects.toThrow("25초 동안 응답하지 않았습니다(Page.captureScreenshot)");
    await vi.advanceTimersByTimeAsync(25_000);
    await outcome;
    fromBrowser.write(`${JSON.stringify({ id: 1, result: {} })}\0`);
    await vi.advanceTimersByTimeAsync(0);
    expect(pipe.closed).toBe(false);
  });
});
