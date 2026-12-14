import type { BasePullResult, BasePullTarget } from "@shared/base-pull-types";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { basePullToast, PaneBasePullButton } from "./PaneBasePullButton";
import { resetToasts, Toaster } from "./toast";

const onMain: BasePullTarget = { branch: "main", base: "main", remote: "origin" };
const onFeature: BasePullTarget = { branch: "feature/x", base: "dev", remote: "origin" };
const folder = { kind: "project", id: "project-bolt" } as const;

const basePullTarget = vi.fn<(target: unknown) => Promise<BasePullTarget | null>>();
const pullBase = vi.fn<(target: unknown) => Promise<BasePullResult>>();

beforeEach(() => {
  basePullTarget.mockReset().mockResolvedValue(onMain);
  pullBase.mockReset().mockResolvedValue({ status: "updated", target: onMain, commits: 3 });
  Object.defineProperty(window, "multiCliWork", { configurable: true, value: { git: { basePullTarget, pullBase } } });
});

afterEach(() => {
  cleanup();
  resetToasts();
});

async function renderButton() {
  await act(async () => {
    render(
      <>
        <PaneBasePullButton target={folder} folder="bolt" />
        <Toaster />
      </>,
    );
  });
}

const button = () => screen.queryByRole("button", { name: "최신 dev·main 받기" });

describe("PaneBasePullButton", () => {
  it("says which branch it would bring in, and where it goes", async () => {
    await renderButton();
    expect(button()).toHaveAttribute("title", "origin/main 최신 커밋 받기");

    basePullTarget.mockResolvedValue(onFeature);
    await act(async () => fireEvent.pointerEnter(button()!));
    expect(button()).toHaveAttribute("title", "origin/dev 최신 커밋을 feature/x에 합치기");
  });

  it("is not there when the folder has nothing to pull, and appears once it does", async () => {
    basePullTarget.mockResolvedValue(null);
    await renderButton();
    expect(button()).toBeNull();

    basePullTarget.mockResolvedValue(onMain);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(button()).not.toBeNull();
  });

  it("is not there when the folder cannot be read", async () => {
    basePullTarget.mockRejectedValue(new Error("Project was not found"));
    await renderButton();
    expect(button()).toBeNull();
  });

  it("pulls this pane's folder once, reports it, and tells the Git panel and file list to re-read", async () => {
    let finish!: (result: BasePullResult) => void;
    pullBase.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const refreshed = vi.fn();
    const filesRefreshed = vi.fn();
    window.addEventListener("mcw:git-refresh", refreshed);
    window.addEventListener("mcw:files-refresh", filesRefreshed);
    await renderButton();

    await act(async () => fireEvent.click(button()!));
    expect(button()).toBeDisabled();
    fireEvent.click(button()!);
    expect(pullBase.mock.calls).toEqual([[folder]]);
    expect(refreshed).not.toHaveBeenCalled();

    await act(async () => finish({ status: "updated", target: onMain, commits: 3 }));
    expect(button()).toBeEnabled();
    expect(screen.getByText("bolt · 커밋 3개를 받았습니다")).toBeInTheDocument();
    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(filesRefreshed).toHaveBeenCalledTimes(1);
    window.removeEventListener("mcw:git-refresh", refreshed);
    window.removeEventListener("mcw:files-refresh", filesRefreshed);
  });

  it("reports a call that throws and can be pressed again", async () => {
    pullBase.mockRejectedValue(new Error("Worktree was not found"));
    await renderButton();
    await act(async () => fireEvent.click(button()!));
    expect(screen.getByText("bolt · 받지 못했습니다")).toBeInTheDocument();
    expect(screen.getByText("Worktree was not found")).toBeInTheDocument();
    expect(button()).toBeEnabled();
  });

  it("does not hand its press to the header, which drags the pane and renames on double click", async () => {
    const onMouseDown = vi.fn();
    const onDoubleClick = vi.fn();
    await act(async () => {
      render(
        <div onMouseDown={onMouseDown} onDoubleClick={onDoubleClick}>
          <PaneBasePullButton target={folder} folder="bolt" />
        </div>,
      );
    });
    fireEvent.mouseDown(button()!);
    fireEvent.doubleClick(button()!);
    expect(onMouseDown).not.toHaveBeenCalled();
    expect(onDoubleClick).not.toHaveBeenCalled();
  });
});

describe("basePullToast", () => {
  const toast = (result: BasePullResult) => basePullToast("bolt", result);

  // 알림 제목은 한 줄에서 잘린다. 결과는 짧은 제목에, 브랜치 이름처럼 길어질 수 있는 것은 설명에 둔다.
  it("tells a pull on main from a merge into a work branch", () => {
    expect(toast({ status: "updated", target: onMain, commits: 1 })).toEqual({
      tone: "success",
      title: "bolt · 커밋 1개를 받았습니다",
      detail: "이제 origin/main 최신입니다.",
    });
    for (const status of ["updated", "merged"] as const) {
      expect(toast({ status, target: onFeature, commits: 2 })).toEqual({
        tone: "success",
        title: "bolt · 커밋 2개를 받았습니다",
        detail: "feature/x에 origin/dev 최신 커밋을 합쳤습니다.",
      });
    }
  });

  it("says there was nothing new, and mentions commits that were never pushed", () => {
    expect(toast({ status: "up-to-date", target: onMain, ahead: 0, behind: 0 })).toEqual({
      tone: "success",
      title: "bolt · 이미 최신입니다",
      detail: "origin/main에 새 커밋이 없습니다.",
    });
    expect(toast({ status: "up-to-date", target: onMain, ahead: 2, behind: 0 }).detail).toBe(
      "origin/main에 새 커밋이 없습니다. 아직 push하지 않은 커밋이 2개 있습니다.",
    );
    // 작업 브랜치가 dev보다 앞선 것은 당연하다. push 이야기가 아니다.
    expect(toast({ status: "up-to-date", target: onFeature, ahead: 2, behind: 0 }).detail).toBe(
      "origin/dev에 새 커밋이 없습니다.",
    );
  });

  it("explains every refusal as a warning, with what to do about it", () => {
    const refused = (result: Partial<BasePullResult>) => toast({ status: "skipped", target: onFeature, ...result });
    expect(refused({ reason: "conflict", files: ["a.ts"] })).toEqual({
      tone: "warning",
      title: "bolt · 받지 않았습니다",
      detail: "origin/dev 커밋을 합치면 충돌합니다: a.ts. 파일은 건드리지 않았습니다.",
    });
    expect(refused({ reason: "conflict", files: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"] }).detail).toBe(
      "origin/dev 커밋을 합치면 충돌합니다: a.ts, b.ts, c.ts 외 2개. 파일은 건드리지 않았습니다.",
    );
    expect(refused({ reason: "overlap", files: ["a.ts"] }).detail).toBe(
      "커밋하지 않은 파일과 겹칩니다: a.ts. 커밋한 뒤 다시 누르세요.",
    );
    expect(refused({ reason: "dirty" }).detail).toBe("커밋하지 않은 변경이 있습니다. 먼저 커밋한 뒤 다시 누르세요.");
    expect(refused({ reason: "in-progress-op" }).detail).toBe("진행 중인 merge나 rebase를 먼저 끝내세요.");
    expect(refused({ target: onMain, reason: "diverged", ahead: 1, behind: 2 }).detail).toBe(
      "로컬과 원격이 갈라졌습니다(로컬에만 1개, 원격에만 2개). 세션에서 합친 뒤 push하세요.",
    );
    expect(refused({ target: null, reason: "no-base" })).toEqual({
      tone: "warning",
      title: "bolt · 받지 않았습니다",
      detail: "원격에 받을 dev·main 브랜치가 없습니다.",
    });
    expect(refused({ target: null, reason: "not-a-repo" }).detail).toBe("git 레포가 아닙니다.");
  });

  it("shows a failure as an error with git's own words", () => {
    expect(toast({ status: "failed", target: onMain, failKind: "auth", error: "Permission denied" })).toEqual({
      tone: "error",
      title: "bolt · 받지 못했습니다",
      detail: "인증 실패: Permission denied",
    });
  });
});
