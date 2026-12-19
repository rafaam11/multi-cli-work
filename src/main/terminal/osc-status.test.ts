// @vitest-environment node

import { describe, expect, it } from "vitest";
import { createOscStatusScanner } from "./osc-status";

const BEL = "\u0007";
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const report = (fields: string, end = BEL) => `\u001b]7501;${fields}${end}`;

describe("OSC 7501 status scanner", () => {
  it("reads the state, kind and base64 title and message of each report", () => {
    const scanner = createOscStatusScanner();
    const title = "보고서 정리 Pong";
    expect(
      scanner.scan(
        `${report(`state=blocked:kind=auth:app=antigravity:msg=${b64("Sign in required")}`)}text` +
          report(`state=done:app=antigravity:title=${b64(title)}:msg=${b64("pong")}`, "\u001b\\"),
      ),
    ).toEqual([
      { state: "blocked", kind: "auth", title: null, message: "Sign in required" },
      { state: "done", kind: null, title, message: "pong" },
    ]);
  });

  it("carries a report cut across chunks", () => {
    const scanner = createOscStatusScanner();
    const whole = report(`state=working:app=antigravity:title=${b64("Fix the build")}`);
    expect(scanner.scan(`before${whole.slice(0, 5)}`)).toEqual([]);
    expect(scanner.scan(whole.slice(5, 30))).toEqual([]);
    expect(scanner.scan(`${whole.slice(30)}after`)).toEqual([
      { state: "working", kind: null, title: "Fix the build", message: null },
    ]);
  });

  it("ignores the support query, unknown states and other OSC sequences", () => {
    const scanner = createOscStatusScanner();
    expect(
      scanner.scan(
        `\u001b]7501;?${BEL}${report("state=dancing:app=antigravity")}\u001b]0;title${BEL}\u001b]9;4;3;${BEL}` +
          report("app=antigravity"),
      ),
    ).toEqual([]);
  });

  it("drops a title that is not valid base64 text instead of showing garbage", () => {
    const scanner = createOscStatusScanner();
    expect(scanner.scan(report("state=idle:app=antigravity:title=%%%"))).toEqual([
      { state: "idle", kind: null, title: null, message: null },
    ]);
  });

  it("does not hold on to output after an unterminated prefix grows too long", () => {
    const scanner = createOscStatusScanner();
    expect(scanner.scan(`\u001b]7501;state=working${"x".repeat(5_000)}`)).toEqual([]);
    expect(scanner.scan(report("state=idle:app=antigravity"))).toEqual([
      { state: "idle", kind: null, title: null, message: null },
    ]);
  });
});
