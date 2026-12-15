import type { GitGraphCommit, GitGraphRef, GitGraphSnapshot, GitGraphWindowApi } from "@shared/git-graph-types";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitGraphApp } from "./GitGraphApp";

// Monaco는 jsdom에서 돌지 않는다. 탭이 무엇을 받는지만 본다.
vi.mock("./DiffTab", () => ({
  DiffTab: ({ diff, onClose }: { diff: { files: { path: string }[]; index: number }; onClose(): void }) => (
    <section aria-label="diff">
      {diff.files[diff.index]!.path}
      <button type="button" className="text-button" onClick={onClose}>
        닫기
      </button>
    </section>
  ),
}));

const HEAD = "a".repeat(40);
const SIDE = "b".repeat(40);
const BASE = "c".repeat(40);

const ref = (kind: GitGraphRef["kind"], name: string): GitGraphRef => ({
  kind,
  name,
  fullName: kind === "local" ? `refs/heads/${name}` : `refs/tags/${name}`,
});
const commit = (hash: string, parents: string[], subject: string, refs: GitGraphRef[] = []): GitGraphCommit => ({
  hash,
  parents,
  subject,
  refs,
  authorName: "Jinmin Kim",
  authorEmail: "jinmin@example.com",
  authoredAt: "2026-12-15T00:15:00.000Z",
  committedAt: "2026-12-15T00:15:00.000Z",
});

const snapshot = (changeCount = 0): GitGraphSnapshot => ({
  commits: [
    commit(SIDE, [BASE], "feat: 옆 가지", [ref("local", "side")]),
    commit(HEAD, [BASE], "fix: 지금 브랜치", [ref("local", "main")]),
    commit(BASE, [], "chore: 처음", [ref("tag", "v1")]),
  ],
  hasMore: false,
  head: { hash: HEAD, branch: "main" },
  upstream: null,
  ahead: null,
  behind: null,
  branches: [
    { fullName: "refs/heads/main", name: "main", hash: HEAD },
    { fullName: "refs/heads/side", name: "side", hash: SIDE },
  ],
  remotes: [],
  changeCount,
  operation: null,
});

let api: { [K in keyof GitGraphWindowApi]: ReturnType<typeof vi.fn> };
let repositoryChanged: () => void;

beforeEach(() => {
  api = {
    context: vi.fn().mockResolvedValue({ repository: "repo", root: "C:/work/demo", label: "demo" }),
    onContextChange: vi.fn(() => () => undefined),
    appearance: vi.fn().mockResolvedValue({ theme: "dark", effects: "balanced", reduceMotion: false }),
    onAppearanceChange: vi.fn(() => () => undefined),
    load: vi.fn().mockResolvedValue(snapshot()),
    onRepositoryChange: vi.fn((listener: () => void) => {
      repositoryChanged = listener;
      return () => undefined;
    }),
    commitDetails: vi.fn().mockResolvedValue({
      hash: SIDE,
      parents: [BASE],
      subject: "feat: 옆 가지",
      message: "feat: 옆 가지\n\n본문",
      authorName: "Jinmin Kim",
      authorEmail: "jinmin@example.com",
      authoredAt: "2026-12-15T00:15:00.000Z",
      committerName: "Jinmin Kim",
      committerEmail: "jinmin@example.com",
      committedAt: "2026-12-15T00:15:00.000Z",
      files: [
        { path: "src/b.ts", status: "M", additions: 3, deletions: 1 },
        { path: "src/a.ts", status: "A", additions: 9, deletions: 0 },
      ],
    }),
    changedFiles: vi.fn().mockResolvedValue([{ path: "notes.md", status: "?", additions: null, deletions: null }]),
    fileDiff: vi.fn(),
    tagDetails: vi.fn(),
    run: vi.fn().mockResolvedValue(undefined),
    workingSessions: vi.fn().mockResolvedValue([]),
    copyText: vi.fn().mockResolvedValue(undefined),
    openExternal: vi.fn(),
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    windowState: vi.fn().mockResolvedValue({ maximized: false }),
    onWindowState: vi.fn(() => () => undefined),
  };
  Object.defineProperty(window, "gitGraph", { configurable: true, value: api });
  localStorage.clear();
});

afterEach(() => cleanup());

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
const renderApp = async () => {
  render(<GitGraphApp />);
  await settle();
};
const row = (subject: string) => screen.getByText(subject).closest<HTMLElement>(".gg-row")!;
/** 찾기는 맞은 글자를 <mark>로 나눈다. 그때는 해시로 찾는다. */
const rowOf = (hash: string) => document.querySelector<HTMLElement>(`.gg-row[data-hash="${hash}"]`)!;
const menuItem = (name: string) => within(screen.getByRole("menu")).getByRole("menuitem", { name });

describe("GitGraphApp", () => {
  it("draws the repository's commits with their labels", async () => {
    await renderApp();
    expect(screen.getByText("demo")).toBeInTheDocument();
    expect(row("fix: 지금 브랜치")).toHaveClass("gg-row-head");
    expect(within(row("fix: 지금 브랜치")).getByText("main").closest(".gg-ref")).toHaveClass("gg-ref-current");
    expect(within(row("chore: 처음")).getByText("v1")).toBeInTheDocument();
    expect(api.load).toHaveBeenCalledWith({ count: 300, branches: null, includeRemotes: true });
  });

  it("puts the uncommitted changes on top and lists them against HEAD", async () => {
    api.load.mockResolvedValue(snapshot(4));
    await renderApp();
    expect(document.querySelector(".gg-row")).toHaveClass("gg-row-changes");
    await act(async () => fireEvent.click(row("커밋하지 않은 변경 (4)")));
    await settle();
    expect(api.changedFiles).toHaveBeenCalledWith({ from: HEAD, to: "*" });
    expect(screen.getByText("notes.md")).toBeInTheDocument();
  });

  it("opens a commit's files and shows one in the diff tab, in tree order", async () => {
    await renderApp();
    await act(async () => fireEvent.click(row("feat: 옆 가지")));
    await settle();
    expect(screen.getByText("본문", { exact: false })).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByText("b.ts")));
    await settle();
    expect(screen.getByRole("region", { name: "diff" })).toHaveTextContent("src/b.ts");
    expect(screen.getByRole("tab", { name: "b.ts" })).toHaveAttribute("aria-selected", "true");

    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    expect(screen.queryByRole("region", { name: "diff" })).toBeNull();
    expect(screen.getByRole("region", { name: "커밋 상세" })).toBeInTheDocument();
  });

  it("compares two commits with Ctrl+click, older to newer", async () => {
    await renderApp();
    await act(async () => fireEvent.click(row("chore: 처음")));
    await act(async () => fireEvent.click(row("feat: 옆 가지"), { ctrlKey: true }));
    await settle();
    expect(screen.getByText("두 커밋 비교")).toBeInTheDocument();
    expect(api.changedFiles).toHaveBeenLastCalledWith({ from: BASE, to: SIDE });
  });

  it("creates a branch from the menu with the HEAD the user was looking at", async () => {
    await renderApp();
    await act(async () => fireEvent.contextMenu(row("chore: 처음")));
    await act(async () => fireEvent.click(menuItem("브랜치 만들기…")));
    await settle();
    const dialog = screen.getByRole("dialog", { name: "브랜치 만들기" });
    const create = within(dialog).getByRole("button", { name: "만들기" });
    expect(create).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "feature/new" } });
    await act(async () => fireEvent.click(create));
    await settle();
    expect(api.run).toHaveBeenCalledWith(
      { type: "create-branch", hash: BASE, name: "feature/new", checkout: true },
      { hash: HEAD, branch: "main" },
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.load).toHaveBeenCalledTimes(2);
  });

  it("keeps the dialog open with git's reason when the action fails", async () => {
    api.run.mockRejectedValue(new Error("Error invoking remote method 'graph-window:run': Error: 이미 있는 브랜치입니다"));
    await renderApp();
    await act(async () => fireEvent.contextMenu(row("chore: 처음")));
    await act(async () => fireEvent.click(menuItem("브랜치 만들기…")));
    await settle();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "main" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "만들기" })));
    await settle();
    expect(screen.getByRole("dialog")).toHaveTextContent("이미 있는 브랜치입니다");
  });

  it("checks out on a label double click, but asks first while a session works in the folder", async () => {
    await renderApp();
    await act(async () => fireEvent.doubleClick(within(row("feat: 옆 가지")).getByText("side")));
    await settle();
    expect(api.run).toHaveBeenCalledWith({ type: "checkout-branch", branch: "side" }, { hash: HEAD, branch: "main" });

    api.run.mockClear();
    api.workingSessions.mockResolvedValue(["Claude 1"]);
    await act(async () => fireEvent.doubleClick(within(row("feat: 옆 가지")).getByText("side")));
    await settle();
    expect(api.run).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent("Claude 1 세션이 작업 중입니다");
  });

  it("finds commits and steps through them", async () => {
    await renderApp();
    await act(async () => fireEvent.keyDown(window, { key: "f", ctrlKey: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "커밋 찾기" }), { target: { value: "브랜치|가지" } });
    expect(screen.getByRole("status")).toHaveTextContent("결과 없음");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "정규식" })));
    expect(screen.getByRole("status")).toHaveTextContent("1 / 2");
    expect(rowOf(SIDE)).toHaveClass("gg-row-match");
    expect(rowOf(SIDE).querySelector("mark")).toHaveTextContent("가지");
    await act(async () => fireEvent.keyDown(screen.getByRole("textbox", { name: "커밋 찾기" }), { key: "Enter" }));
    expect(screen.getByRole("status")).toHaveTextContent("2 / 2");
    expect(rowOf(HEAD)).toHaveClass("gg-row-match");
  });

  it("reads the repository again when it changes outside the window", async () => {
    await renderApp();
    api.load.mockResolvedValue({ ...snapshot(), commits: [commit("d".repeat(40), [HEAD], "feat: 새 커밋"), ...snapshot().commits] });
    await act(async () => repositoryChanged());
    await settle();
    expect(row("feat: 새 커밋")).toHaveClass("gg-row-fresh");
  });
});
