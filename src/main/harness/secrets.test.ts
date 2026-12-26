// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isLoopbackUrl, secretInArgs, secretInUrl } from "./secrets.js";

describe("비밀값 판정", () => {
  it.each([[["--token", "abc"]], [["--api-key=abc"]], [["-y", "pkg", "--password", "x"]], [["https://h/mcp?token=x"]]])("인자 %j는 비밀로 본다", (args) => {
    expect(secretInArgs(args)).toBe(true);
  });

  it.each([[["-y", "@scope/server@1.2.3"]], [["--token", "${TOKEN}"]], [["--token", "--verbose"]], [["serve", "--port", "8080"]]])("인자 %j는 괜찮다", (args) => {
    expect(secretInArgs(args)).toBe(false);
  });

  it.each(["https://u:p@h/mcp", "https://h/mcp?apiKey=1", "https://h/s/a1B2c3D4e5F6g7H8i9J0k1L2m3", "not a url"])("주소 %s는 비밀로 본다", (url) => {
    expect(secretInUrl(url)).toBe(true);
  });

  it("보통 주소는 괜찮고, 이 PC 주소를 가려낸다", () => {
    expect(secretInUrl("https://docs.mcp.example.com/mcp")).toBe(false);
    expect(["http://localhost:8181/mcp", "http://127.0.0.1/x", "http://[::1]:8181/mcp"].every(isLoopbackUrl)).toBe(true);
    expect(isLoopbackUrl("https://localhost.example.com/mcp")).toBe(false);
  });
});
