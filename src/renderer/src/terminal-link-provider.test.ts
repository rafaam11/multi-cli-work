import type { ILink, Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { createFileLinkProvider, createWebLinkProvider, findWebUrls } from "./terminal-link-provider";

/** A buffer of plain one-cell characters, each entry one row; `wrapped` marks rows continuing the previous. */
function fakeTerminal(rows: Array<{ text: string; wrapped?: boolean }>): Terminal {
  const element = document.createElement("div");
  return {
    element,
    buffer: {
      active: {
        getLine(index: number) {
          const row = rows[index];
          if (!row) return undefined;
          return {
            isWrapped: Boolean(row.wrapped),
            length: row.text.length,
            getCell(x: number) {
              const char = row.text[x];
              return char === undefined ? undefined : { getChars: () => char, getWidth: () => 1 };
            },
          };
        },
      },
    },
  } as unknown as Terminal;
}

function provide(terminal: Terminal, provider: ReturnType<typeof createFileLinkProvider>, y: number) {
  return new Promise<ILink[] | undefined>((resolve) => provider.provideLinks(y, resolve));
}

const target = { kind: "project" as const, id: "p1" };
const entry = (raw: string) => ({ raw, kind: "file" as const, workspace: { target, relativePath: raw } });

describe("createFileLinkProvider", () => {
  it("links only the candidates main confirms, and opens them on Ctrl+click at their line", async () => {
    const terminal = fakeTerminal([{ text: "edit src/a.ts:12:3 and e.g. b.md" }]);
    const resolve = vi.fn(async (raw: string) => (raw === "src/a.ts" ? entry(raw) : null));
    const open = vi.fn();
    const links = await provide(terminal, createFileLinkProvider(terminal, { resolve, open }), 1);

    expect(links?.map((link) => link.text)).toEqual(["src/a.ts:12:3"]);
    expect(links?.[0].range).toEqual({ start: { x: 6, y: 1 }, end: { x: 18, y: 1 } });

    links![0].activate(new MouseEvent("click"), links![0].text);
    expect(open).not.toHaveBeenCalled();
    links![0].activate(new MouseEvent("click", { ctrlKey: true }), links![0].text);
    expect(open).toHaveBeenCalledWith(entry("src/a.ts"), { line: 12, column: 3 });
  });

  it("asks main once per path while the answer is fresh", async () => {
    const terminal = fakeTerminal([{ text: "a.ts" }, { text: "a.ts again" }]);
    const resolve = vi.fn(async (raw: string) => entry(raw));
    let time = 0;
    const provider = createFileLinkProvider(terminal, { resolve, open: vi.fn(), now: () => time });
    await provide(terminal, provider, 1);
    await provide(terminal, provider, 2);
    expect(resolve).toHaveBeenCalledTimes(1);
    time = 31_000;
    await provide(terminal, provider, 1);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("finds a path wrapped across rows from either row, and reports nothing when there is none", async () => {
    const terminal = fakeTerminal([{ text: "open src/ve" }, { text: "ry/long.ts now", wrapped: true }, { text: "plain" }]);
    const resolve = vi.fn(async (raw: string) => raw === "src/very/long.ts" ? entry(raw) : null);
    const provider = createFileLinkProvider(terminal, { resolve, open: vi.fn() });
    expect((await provide(terminal, provider, 2))?.[0].range).toEqual({ start: { x: 6, y: 1 }, end: { x: 10, y: 2 } });
    expect((await provide(terminal, provider, 1))?.[0].text).toBe("src/very/long.ts");
    expect(await provide(terminal, provider, 3)).toBeUndefined();
  });

  it("names the gesture on hover", async () => {
    const terminal = fakeTerminal([{ text: "a.ts" }]);
    const provider = createFileLinkProvider(terminal, { resolve: async (raw) => entry(raw), open: vi.fn() });
    const [link] = (await provide(terminal, provider, 1))!;
    link.hover?.(new MouseEvent("mousemove"), link.text);
    expect(terminal.element!.title).toBe("Ctrl+클릭으로 열기");
    link.leave?.(new MouseEvent("mouseleave"), link.text);
    expect(terminal.element!.title).toBe("");
  });

  it("uses the longest existing path when a printed path contains spaces", async () => {
    const raw = String.raw`C:\work\my reports\result file.pdf`;
    const terminal = fakeTerminal([{ text: `saved ${raw} successfully` }]);
    const resolve = vi.fn(async (candidate: string) => candidate === raw ? entry(candidate) : null);
    const links = await provide(terminal, createFileLinkProvider(terminal, { resolve, open: vi.fn() }), 1);
    expect(links?.map((link) => link.text)).toEqual([raw]);
  });
});

describe("findWebUrls & createWebLinkProvider", () => {
  it("finds GitHub and web URLs while trimming trailing punctuation and keeping balanced parens", () => {
    const line =
      "See (https://github.com/stablyai/orca/pull/123), https://en.wikipedia.org/wiki/Shell_(computing).";
    expect(findWebUrls(line).map((m) => m.url)).toEqual([
      "https://github.com/stablyai/orca/pull/123",
      "https://en.wikipedia.org/wiki/Shell_(computing)",
    ]);
  });

  it("opens a web URL on Ctrl+click and ignores plain clicks", async () => {
    const url = "https://github.com/stablyai/orca/issues/42";
    const terminal = fakeTerminal([{ text: `open ${url} now` }]);
    const open = vi.fn();
    const links = await provide(terminal, createWebLinkProvider(terminal, { open }), 1);
    expect(links).toHaveLength(1);
    const [link] = links!;
    expect(link.text).toBe(url);

    link.activate(new MouseEvent("click"), link.text);
    expect(open).not.toHaveBeenCalled();

    link.activate(new MouseEvent("click", { ctrlKey: true }), link.text);
    expect(open).toHaveBeenCalledWith(url);

    link.hover?.(new MouseEvent("mouseenter"), link.text);
    expect(terminal.element!.title).toBe(`Ctrl+클릭으로 열기: ${url}`);
    link.leave?.(new MouseEvent("mouseleave"), link.text);
    expect(terminal.element!.title).toBe("");
  });
});
