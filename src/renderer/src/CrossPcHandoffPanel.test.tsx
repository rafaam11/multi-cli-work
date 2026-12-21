import type { GitContext } from "@shared/handoff-types";
import type { CrossPcClaim, CrossPcReadResult, PcHandoffFile, PcSessionSummary, ResumePlan } from "@shared/cross-pc-types";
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
  resumePlan: ReturnType<typeof vi.fn>;
  chooseFolder: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
}

function install(read: Api["read"], plan: ResumePlan = { state: "not-arrived" }): Api {
  const api: Api = {
    read,
    writeText: vi.fn().mockResolvedValue(undefined),
    open: vi.fn().mockResolvedValue(undefined),
    resumePlan: vi.fn().mockResolvedValue(plan),
    chooseFolder: vi.fn().mockResolvedValue(null),
    resume: vi.fn().mockResolvedValue({ sessionId: "resumed-1", sync: { state: "up-to-date" } }),
  };
  window.multiCliWork = {
    handoff: { read: api.read, resumePlan: api.resumePlan, chooseFolder: api.chooseFolder, resume: api.resume },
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
      onResumed={vi.fn()}
      {...props}
    />,
  );
  return onClose;
}

function readyPlan(overrides: Partial<Extract<ResumePlan, { state: "ready" }>> = {}): ResumePlan {
  return {
    state: "ready",
    token: "token-1",
    here: { openPath: "D:\\dev\\mcw-wt\\feat-x", openKind: "worktree", branch: "feat/x", branchMismatch: null, changedCount: 2 },
    register: false,
    claims: [],
    agents: [
      { id: "claude", label: "Claude Code", available: true },
      { id: "codex", label: "Codex", available: false },
      { id: "opencode", label: "OpenCode", available: true },
    ],
    defaultAgent: "claude",
    ...overrides,
  };
}

function claimOf(overrides: Partial<CrossPcClaim> = {}): CrossPcClaim {
  return {
    sourceHostId: "host-1",
    sourceSessionId: "s1",
    claimedAt: new Date(2026, 11, 1, 21, 3).toISOString(),
    sourceLastActivityAt: "2026-12-01T09:00:00.000Z",
    byHostId: "home",
    byPcName: "집-데스크톱",
    ...overrides,
  };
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

  describe("resume on this PC", () => {
    it("shows this PC's state and the agent choice", async () => {
      const api = install(vi.fn().mockResolvedValue(resultOf("s1")), readyPlan());
      renderPanel();
      expect(await screen.findByText("열 위치: D:\\dev\\mcw-wt\\feat-x (worktree)")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "이 PC 상태" })).toBeInTheDocument();
      expect(screen.getByText("브랜치: feat/x")).toBeInTheDocument();
      expect(screen.getByText("이 PC의 커밋 안 한 변경: 2개")).toBeInTheDocument();
      expect(screen.queryByText(/브랜치 다름/)).not.toBeInTheDocument();
      expect(screen.queryByText("이어받으면 이 폴더를 프로젝트로 등록합니다")).not.toBeInTheDocument();
      const select = screen.getByRole("combobox", { name: "에이전트" }) as HTMLSelectElement;
      expect(select.value).toBe("claude");
      expect((screen.getByRole("option", { name: "Codex" }) as HTMLOptionElement).disabled).toBe(true);
      expect(screen.getByRole("button", { name: "이 PC에서 이어받기" })).toBeEnabled();
      expect(api.resumePlan).toHaveBeenCalledWith("host-1", "s1");
    });

    it("warns about a branch mismatch and a folder it will register", async () => {
      install(
        vi.fn().mockResolvedValue(resultOf("s1")),
        readyPlan({
          here: { openPath: "C:\\work\\mcw", openKind: "root", branch: "main", branchMismatch: { source: "feat/x", local: "main" }, changedCount: null },
          register: true,
        }),
      );
      renderPanel();
      expect(await screen.findByText("열 위치: C:\\work\\mcw (프로젝트 루트)")).toBeInTheDocument();
      expect(screen.getByText("브랜치 다름: 원래 feat/x, 이 PC main. 브랜치는 바꾸지 않았다.")).toBeInTheDocument();
      expect(screen.getByText("이 PC의 커밋 안 한 변경: 읽지 못함")).toBeInTheDocument();
      expect(screen.getByText("이어받으면 이 폴더를 프로젝트로 등록합니다")).toBeInTheDocument();
    });

    it("says when this PC's branch is unknown", async () => {
      install(
        vi.fn().mockResolvedValue(resultOf("s1")),
        readyPlan({
          here: { openPath: "C:\\work\\mcw", openKind: "root", branch: null, branchMismatch: { source: "feat/x", local: null }, changedCount: 0 },
        }),
      );
      renderPanel();
      expect(await screen.findByText("브랜치: 알 수 없음")).toBeInTheDocument();
      expect(screen.getByText("브랜치 다름: 원래 feat/x, 이 PC 알 수 없음. 브랜치는 바꾸지 않았다.")).toBeInTheDocument();
    });

    it("resumes with the chosen agent and hands the new session over", async () => {
      const api = install(vi.fn().mockResolvedValue(resultOf("s1")), readyPlan());
      let finish: (value: unknown) => void = () => undefined;
      api.resume.mockReturnValue(new Promise((done) => { finish = done; }));
      const onResumed = vi.fn();
      const onClose = renderPanel({ onResumed });
      const select = await screen.findByRole("combobox", { name: "에이전트" });
      fireEvent.change(select, { target: { value: "opencode" } });
      fireEvent.click(screen.getByRole("button", { name: "이 PC에서 이어받기" }));
      expect(api.resume).toHaveBeenCalledWith("token-1", "opencode");
      expect(screen.getByRole("button", { name: "이어받는 중…" })).toBeDisabled();
      await act(async () => finish({ sessionId: "resumed-1", sync: { state: "unknown" } }));
      expect(onResumed).toHaveBeenCalledWith("resumed-1");
      expect(onClose).not.toHaveBeenCalled();
    });

    it("keeps the window open with the error when the resume fails, and plans again", async () => {
      const api = install(vi.fn().mockResolvedValue(resultOf("s1")), readyPlan());
      api.resume.mockRejectedValue(
        new Error("Error invoking remote method 'handoff:resume': Error: 이 PC에서 실행할 수 없는 에이전트입니다: opencode"),
      );
      const onResumed = vi.fn();
      const onClose = renderPanel({ onResumed });
      fireEvent.click(await screen.findByRole("button", { name: "이 PC에서 이어받기" }));
      expect(await screen.findByText("이 PC에서 실행할 수 없는 에이전트입니다: opencode")).toBeInTheDocument();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(onResumed).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(api.resumePlan).toHaveBeenCalledTimes(2));
      expect(await screen.findByRole("button", { name: "이 PC에서 이어받기" })).toBeEnabled();
    });

    it("disables the resume for an agent this PC cannot run", async () => {
      install(vi.fn().mockResolvedValue(resultOf("s1")), readyPlan({ defaultAgent: "codex" }));
      renderPanel();
      expect(await screen.findByRole("button", { name: "이 PC에서 이어받기" })).toBeDisabled();
    });

    it("offers the clone command and a folder choice when the folder is missing", async () => {
      const api = install(
        vi.fn().mockResolvedValue(resultOf("s1", {}, null)),
        { state: "missing", cloneCommand: "git clone https://github.com/acme/mcw.git", claims: [] },
      );
      renderPanel();
      expect(await screen.findByText("git clone https://github.com/acme/mcw.git")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "이 PC에서 이어받기" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "clone 명령 복사" }));
      expect(await screen.findByText("복사했습니다")).toBeInTheDocument();
      expect(api.writeText).toHaveBeenCalledWith("git clone https://github.com/acme/mcw.git");
      expect(screen.getByRole("button", { name: "폴더 직접 고르기" })).toBeEnabled();
    });

    it("shows no clone line without a remote", async () => {
      install(vi.fn().mockResolvedValue(resultOf("s1", {}, null)), { state: "missing", cloneCommand: null, claims: [] });
      renderPanel();
      expect(await screen.findByRole("button", { name: "폴더 직접 고르기" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "clone 명령 복사" })).not.toBeInTheDocument();
    });

    it("plans again from a chosen folder, and keeps the old plan when the choice is cancelled", async () => {
      const api = install(vi.fn().mockResolvedValue(resultOf("s1", {}, null)), { state: "missing", cloneCommand: null, claims: [] });
      renderPanel();
      fireEvent.click(await screen.findByRole("button", { name: "폴더 직접 고르기" }));
      await act(async () => undefined);
      expect(api.chooseFolder).toHaveBeenCalledWith("host-1", "s1");
      expect(screen.getByRole("button", { name: "이 PC에서 이어받기" })).toBeDisabled();
      api.chooseFolder.mockResolvedValue(readyPlan());
      fireEvent.click(screen.getByRole("button", { name: "폴더 직접 고르기" }));
      expect(await screen.findByText("열 위치: D:\\dev\\mcw-wt\\feat-x (worktree)")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "이 PC에서 이어받기" })).toBeEnabled();
    });

    it("shows an earlier resume above the button without blocking another", async () => {
      install(vi.fn().mockResolvedValue(resultOf("s1")), readyPlan({ claims: [claimOf()] }));
      renderPanel();
      expect(await screen.findByText("집-데스크톱에서 12/1 21:03 이어받음 · 이후 갱신됨")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "이 PC에서 이어받기" })).toBeEnabled();
    });

    it("offers no resume before the handoff has arrived", async () => {
      const api = install(vi.fn().mockResolvedValue(null));
      renderPanel();
      expect(await screen.findByText("아직 Drive에서 받지 못했습니다. 잠시 뒤 다시 여세요.")).toBeInTheDocument();
      await vi.waitFor(() => expect(api.resumePlan).toHaveBeenCalled());
      await act(async () => undefined);
      expect(screen.queryByRole("button", { name: "이 PC에서 이어받기" })).not.toBeInTheDocument();
    });

    it("says when this PC's state could not be checked", async () => {
      const api = install(vi.fn().mockResolvedValue(resultOf("s1")));
      api.resumePlan.mockRejectedValue(new Error("ipc"));
      renderPanel();
      expect(await screen.findByText("이 PC 상태를 확인하지 못했습니다")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "이 PC에서 이어받기" })).not.toBeInTheDocument();
    });

    it("plans again for another session of the same project", async () => {
      const api = install(vi.fn((_host: string, id: string) => Promise.resolve(resultOf(id))), readyPlan());
      renderPanel();
      await screen.findByText("열 위치: D:\\dev\\mcw-wt\\feat-x (worktree)");
      fireEvent.click(screen.getByRole("button", { name: /세션-s2/ }));
      await vi.waitFor(() => expect(api.resumePlan).toHaveBeenLastCalledWith("host-1", "s2"));
    });
  });
});
