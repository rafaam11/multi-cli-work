import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaneGitGraphButton } from "./PaneGitGraphButton";
import { resetToasts, Toaster } from "./toast";

const available = vi.fn<(target: unknown) => Promise<boolean>>();
const open = vi.fn<(target: unknown) => Promise<void>>();

beforeEach(() => {
  available.mockReset().mockResolvedValue(true);
  open.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window, "multiCliWork", { configurable: true, value: { gitGraph: { available, open } } });
});

afterEach(() => {
  cleanup();
  resetToasts();
});

const renderButton = (id = "project-bolt") =>
  act(async () => void render(<><PaneGitGraphButton target={{ kind: "project", id }} /><Toaster /></>));
const button = () => screen.queryByRole("button", { name: "Git Graph 열기" });

describe("PaneGitGraphButton", () => {
  it("opens the window of the repository this pane works in", async () => {
    await renderButton();
    await act(async () => fireEvent.click(button()!));
    expect(open).toHaveBeenCalledWith({ kind: "project", id: "project-bolt" });
  });

  it("is not there outside a repository, and appears once there is one", async () => {
    available.mockResolvedValue(false);
    await renderButton();
    expect(button()).toBeNull();
    available.mockResolvedValue(true);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(button()).not.toBeNull();
  });

  it("says why when the window cannot open", async () => {
    open.mockRejectedValue(new Error("Git 저장소가 아닌 폴더입니다"));
    await renderButton();
    await act(async () => fireEvent.click(button()!));
    expect(screen.getByText("Git 저장소가 아닌 폴더입니다")).toBeInTheDocument();
  });
});
