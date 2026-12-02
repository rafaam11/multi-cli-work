import type { GitContext } from "@shared/handoff-types";
import type { CrossPcReadResult, PcHandoffFile, PcSessionSummary } from "@shared/cross-pc-types";
import { buildHandoffPrompt } from "@shared/handoff-prompt";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CrossPcHandoffPanel } from "./CrossPcHandoffPanel";

afterEach(cleanup);

function summaryOf(sessionId: string, overrides: Partial<PcSessionSummary> = {}): PcSessionSummary {
  return {
    sessionId,
    kind: "claude",
    provider: null,
    label: `세션-${sessionId}`,
    status: "idle",
    lastActivityAt: "2026-12-01T10:00:00.000Z",
    closedAt: null,
    project: { name: "multi-cli-work", path: "D:\\dev\\multi-cli-work", pathKind: "absolute" },
    workProject: "노바테크",
    git: null,
    lastPrompt: { text: `요약 요청 ${sessionId}`, at: "2026-12-01T10:00:00.000Z" },
    lastReplyAt: null,
    ...overrides,
  };
}

function gitOf(overrides: Partial<GitContext> = {}): GitContext {
  return {
    branch: "feat/x",
    head: "0123456789abcdef",
    changedFiles: [],
    changedCount: 0,
    ahead: 0,
    behind: 0,
    remote: "origin",
    ...overrides,
  };
}

function resultOf(sessionId: string, overrides: Partial<PcHandoffFile> = {}, localPath: string | null = "C:\\work\\mcw"): CrossPcReadResult {
  return {
    localPath,
    file: {
      format: "multi-cli-work-handoff",
      version: 1,
      hostId: "host-1",
      pcName: "회사-데스크톱",
      writtenAt: "2026-12-01T10:00:00.000Z",
      session: summaryOf(sessionId),
      lastPrompt: { text: `전체 요청 ${sessionId}`, at: "2026-12-01T10:00:00.000Z", turnKey: null, truncated: false },
      lastReply: { text: `전체 답변 ${sessionId}`, at: "2026-12-01T10:01:00.000Z", event: "stop", turnKey: null, truncated: false },
      replyMatchesPrompt: true,
      git: gitOf(),
      authored: null,
      ...overrides,
    },
  };
}

interface Api {
  read: ReturnType<typeof vi.fn>;
  writeText: ReturnType<typeof vi.fn>;
  open: ReturnType<typeof vi.fn>;
}

function install(read: Api["read"]): Api {
  const api: Api = { read, writeText: vi.fn().mockResolvedValue(undefined), open: vi.fn().mockResolvedValue(undefined) };
  window.multiCliWork = {
    handoff: { read: api.read },
    clipboard: { writeText: api.writeText },
    remoteHosts: { open: api.open },
  } as unknown as typeof window.multiCliWork;
  return api;
}

function renderPanel(props: Partial<Parameters<typeof CrossPcHandoffPanel>[0]> = {}) {
  const onClose = vi.fn();
  render(
    <CrossPcHandoffPanel
      hostId="host-1"
      pcName="회사-데스크톱"
      statusLabel="켜져 있음"
      remoteRegistered={false}
      summary={summaryOf("s1")}
      others={[summaryOf("s2")]}
      onClose={onClose}
      {...props}
    />,
  );
  return onClose;
}

describe("CrossPcHandoffPanel", () => {
  beforeEach(() => {
    install(vi.fn().mockResolvedValue(resultOf("s1")));
  });

  it("explains a handoff that has not arrived yet", async () => {
    install(vi.fn().mockResolvedValue(null));
    renderPanel();
    expect(await screen.findByText("아직 Drive에서 받지 못했습니다. 잠시 뒤 다시 여세요.")).toBeInTheDocument();
    expect(screen.getByText("요약 요청 s1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "인계문 복사" })).toBeDisabled();
  });

  it("treats a rejected read like a handoff that has not arrived", async () => {
    install(vi.fn().mockRejectedValue(new Error("ipc")));
    renderPanel();
    expect(await screen.findByText("아직 Drive에서 받지 못했습니다. 잠시 뒤 다시 여세요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "인계문 복사" })).toBeDisabled();
  });

  it("shows full texts with truncation, missing and mismatch notes", async () => {
    install(
      vi.fn().mockResolvedValue(
        resultOf("s1", {
          lastPrompt: { text: "긴 요청", at: "t", turnKey: null, truncated: true },
          lastReply: { text: null, at: "t", event: "stop", turnKey: null, truncated: false },
          replyMatchesPrompt: false,
        }),
      ),
    );
    renderPanel();
    expect(await screen.findByText("긴 요청")).toBeInTheDocument();
    expect(screen.getByText("(앞부분만 남음)")).toBeInTheDocument();
    expect(screen.getByText("(답변 없음)")).toBeInTheDocument();
    expect(screen.getByText("이 답변은 위 요청에 대한 것이 아닐 수 있습니다.")).toBeInTheDocument();
  });

  it("shows the full reply and marks a truncated reply", async () => {
    install(
      vi.fn().mockResolvedValue(
        resultOf("s1", { lastReply: { text: "긴 답변", at: "t", event: "stop", turnKey: null, truncated: true } }),
      ),
    );
    renderPanel();
    expect(await screen.findByText("긴 답변")).toBeInTheDocument();
    expect(screen.getByText("(앞부분만 남음)")).toBeInTheDocument();
    expect(screen.getByText("이 PC 경로: C:\\work\\mcw")).toBeInTheDocument();
  });

  it("warns about unpushed and uncommitted work and lists files", async () => {
    install(
      vi.fn().mockResolvedValue(
        resultOf("s1", {
          git: gitOf({
            ahead: 2,
            behind: 1,
            changedCount: 3,
            changedFiles: [
              { status: " M", path: "src/a.ts" },
              { status: "??", path: "src/b.ts" },
            ],
          }),
        }),
      ),
    );
    renderPanel();
    expect(await screen.findByText("원래 PC에 푸시하지 않은 커밋 2개")).toBeInTheDocument();
    expect(screen.getByText("원래 PC에 커밋하지 않은 변경 3개")).toBeInTheDocument();
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("??")).toBeInTheDocument();
    expect(screen.getByText(/feat\/x @ 0123456 · ahead 2 \/ behind 1 · origin/)).toBeInTheDocument();
  });

  it("says when changed files could not be read, and when git is missing", async () => {
    install(vi.fn().mockResolvedValue(resultOf("s1", { git: gitOf({ changedFiles: null, changedCount: null, ahead: null, behind: null }) })));
    renderPanel();
    expect(await screen.findByText("변경 파일을 읽지 못했습니다")).toBeInTheDocument();
    expect(screen.getByText(/upstream 없음/)).toBeInTheDocument();
    cleanup();
    install(vi.fn().mockResolvedValue(resultOf("s1", { git: null })));
    renderPanel();
    expect(await screen.findByText("git 정보 없음")).toBeInTheDocument();
  });

  it("shows the local path or says it is missing", async () => {
    install(vi.fn().mockResolvedValue(resultOf("s1", {}, null)));
    renderPanel();
    expect(await screen.findByText("이 PC 경로: 이 PC에 없음")).toBeInTheDocument();
    expect(screen.getByText("원래 경로: D:\\dev\\multi-cli-work")).toBeInTheDocument();
  });

  it("does not show the local path line while the read is pending", async () => {
    let resolve: (value: CrossPcReadResult | null) => void = () => undefined;
    install(vi.fn().mockReturnValue(new Promise((done) => { resolve = done; })));
    renderPanel();
    expect(screen.getByText("회사-데스크톱 · 켜져 있음")).toBeInTheDocument();
    expect(screen.queryByText(/이 PC 경로/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "인계문 복사" })).toBeDisabled();
    await act(async () => resolve(resultOf("s1")));
    expect(screen.getByText("이 PC 경로: C:\\work\\mcw")).toBeInTheDocument();
  });

  it("switches to another session of the same project and back", async () => {
    const api = install(vi.fn((_host: string, id: string) => Promise.resolve(resultOf(id))));
    renderPanel();
    expect(await screen.findByText("전체 요청 s1")).toBeInTheDocument();
    expect(api.read).toHaveBeenLastCalledWith("host-1", "s1");
    fireEvent.click(screen.getByRole("button", { name: /세션-s2/ }));
    expect(await screen.findByText("전체 요청 s2")).toBeInTheDocument();
    expect(api.read).toHaveBeenLastCalledWith("host-1", "s2");
    fireEvent.click(screen.getByRole("button", { name: /세션-s1/ }));
    expect(await screen.findByText("전체 요청 s1")).toBeInTheDocument();
    expect(api.read).toHaveBeenLastCalledWith("host-1", "s1");
  });

  it("cuts another session's prompt line without splitting a surrogate pair", async () => {
    const lastPrompt = { text: `${"가".repeat(59)}😀 뒤`, at: "2026-12-01T10:00:00.000Z" };
    renderPanel({ others: [summaryOf("s2", { lastPrompt })] });
    expect(await screen.findByText("전체 요청 s1")).toBeInTheDocument();
    const line = screen.getByRole("button", { name: /세션-s2/ }).querySelector(".cross-pc-panel-at");
    expect(line?.textContent).toBe("가".repeat(59));
  });

  it("ignores a read result for a session that is no longer selected", async () => {
    const pending = new Map<string, (value: CrossPcReadResult | null) => void>();
    install(vi.fn((_host: string, id: string) => new Promise((done) => pending.set(id, done))));
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /세션-s2/ }));
    await act(async () => pending.get("s2")?.(resultOf("s2")));
    await act(async () => pending.get("s1")?.(resultOf("s1")));
    expect(screen.getByText("전체 요청 s2")).toBeInTheDocument();
    expect(screen.queryByText("전체 요청 s1")).not.toBeInTheDocument();
  });

  it("copies the handoff prompt", async () => {
    const result = resultOf("s1");
    const api = install(vi.fn().mockResolvedValue(result));
    renderPanel();
    const button = await screen.findByRole("button", { name: "인계문 복사" });
    await vi.waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText("복사했습니다")).toBeInTheDocument();
    expect(api.writeText).toHaveBeenCalledWith(buildHandoffPrompt(result.file, { localPath: result.localPath }));
  });

  it("keeps the panel open when copying fails", async () => {
    const api = install(vi.fn().mockResolvedValue(resultOf("s1")));
    api.writeText.mockRejectedValue(new Error("denied"));
    const onClose = renderPanel();
    const button = await screen.findByRole("button", { name: "인계문 복사" });
    await vi.waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText("복사하지 못했습니다")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("resets the copy status when switching sessions", async () => {
    install(vi.fn((_host: string, id: string) => Promise.resolve(resultOf(id))));
    renderPanel();
    const button = await screen.findByRole("button", { name: "인계문 복사" });
    await vi.waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText("복사했습니다")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /세션-s2/ }));
    expect(screen.queryByText("복사했습니다")).not.toBeInTheDocument();
    await screen.findByText("전체 요청 s2");
  });

  it("offers remote open only for a registered host", async () => {
    const api = install(vi.fn().mockResolvedValue(resultOf("s1")));
    renderPanel();
    await screen.findByText("전체 요청 s1");
    expect(screen.queryByRole("button", { name: "원격으로 열기" })).not.toBeInTheDocument();
    cleanup();
    renderPanel({ remoteRegistered: true });
    fireEvent.click(screen.getByRole("button", { name: "원격으로 열기" }));
    expect(api.open).toHaveBeenCalledWith("host-1");
    await screen.findByText("전체 요청 s1");
  });

  it("closes on Escape and on the close button", async () => {
    const onClose = renderPanel();
    await screen.findByText("전체 요청 s1");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
