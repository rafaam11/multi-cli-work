import type { AssistantMail, PromptState } from "@shared/assistant-types";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomePcJobs } from "./HomePcJobs";
import { mail } from "./orchestra/mail-fixture";
import { PC_JOBS_KEY, resetPcJobMarks } from "./use-pc-jobs";

const prompt = vi.fn<(file: string) => Promise<string>>();
const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  prompt.mockReset().mockResolvedValue("전문 <b>그대로</b>\n둘째 줄");
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(window, "multiCliWork", { configurable: true, value: { assistants: { prompt }, clipboard: { writeText } } });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  resetPcJobMarks();
});

const job = (topic: string, patch: Partial<AssistantMail> = {}, state: PromptState = "ready", repo: string | null = "rafaam11/multi-cli-work") =>
  mail(topic, { from: "duet", to: "mcw", job: { repo, prompt: state }, ...patch });
const section = () => screen.queryByRole("region", { name: "PC에서 할 일" });
const button = (name: string) => screen.getByRole("button", { name });
const click = async (name: string) => act(async () => void fireEvent.click(button(name)));

describe("HomePcJobs", () => {
  it("draws nothing without a job", () => {
    render(<HomePcJobs mails={[mail("남의 일"), job("끝난 일", { status: "completed" }), job("보관", { archived: true })]} />);
    expect(section()).toBeNull();
  });

  it("shows who sent each job and for which repository, urgent ones first", () => {
    render(<HomePcJobs mails={[job("보통"), job("급한 일", { priority: "high", sentAt: "2026-12-01T00:00:00.000Z" }, "ready", null)]} />);
    const rows = within(section()!).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("급함");
    expect(rows[0]).toHaveTextContent("급한 일");
    expect(rows[1]).toHaveTextContent("보통");
    expect(rows[1]).toHaveTextContent("Claude Duet");
    expect(rows[1]).toHaveTextContent("rafaam11/multi-cli-work");
    expect(rows[1]).not.toHaveTextContent("급함");
  });

  it("copies what main read from the file, says so, and keeps the job on the list", async () => {
    const one = job("일");
    const first = render(<HomePcJobs mails={[one]} />);
    await click("일 복사");
    expect(prompt).toHaveBeenCalledWith(one.file);
    expect(writeText).toHaveBeenCalledWith("전문 <b>그대로</b>\n둘째 줄");
    expect(screen.getByRole("status")).toHaveTextContent("복사했습니다");
    first.unmount();
    resetPcJobMarks();
    render(<HomePcJobs mails={[one]} />);
    expect(section()).toHaveTextContent("복사함");
  });

  it.each([
    ["the file cannot be read", () => prompt.mockRejectedValue(new Error("Error invoking remote method 'assistants:prompt': Error: 우편이 옮겨졌거나 지워졌습니다")), "우편이 옮겨졌거나 지워졌습니다"],
    ["the clipboard refuses", () => writeText.mockRejectedValue(new Error("클립보드가 잠겼습니다")), "클립보드가 잠겼습니다"],
  ])("does not claim a copy when %s", async (_case, fail, reason) => {
    fail();
    render(<HomePcJobs mails={[job("일")]} />);
    await click("일 복사");
    expect(screen.getByRole("alert")).toHaveTextContent(`복사하지 못했습니다. ${reason}`);
    expect(section()).not.toHaveTextContent("복사했습니다");
    expect(section()).not.toHaveTextContent("복사함");
    expect(localStorage.getItem(PC_JOBS_KEY)).toBeNull();
  });

  it("opens the whole prompt as plain text, and reads it again when the mail changes", async () => {
    const view = render(<HomePcJobs mails={[job("일")]} />);
    expect(prompt).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(screen.getByRole("button", { expanded: false })));
    const text = () => section()!.querySelector("pre");
    expect(text()?.textContent).toBe("전문 <b>그대로</b>\n둘째 줄");
    expect(text()?.querySelector("b")).toBeNull();
    prompt.mockResolvedValue("고친 글");
    view.rerender(<HomePcJobs mails={[job("일", { updatedAt: "2026-12-15T05:00:00.000Z" })]} />);
    await waitFor(() => expect(text()?.textContent).toBe("고친 글"));
  });

  it.each([
    ["missing", "프롬프트 블록이 없습니다"],
    ["empty", "프롬프트 블록이 비어 있습니다"],
    ["unclosed", "코드 블록이 닫히지 않았습니다"],
  ] as const)("turns copying off and says why when the block is %s", (state, reason) => {
    render(<HomePcJobs mails={[job("일", {}, state)]} />);
    expect(button("일 복사")).toBeDisabled();
    expect(section()).toHaveTextContent(reason);
    expect(button("일 끝냄")).toBeEnabled();
  });

  it("takes a finished job off this PC's list and puts it back", async () => {
    render(<HomePcJobs mails={[job("하나"), job("둘")]} />);
    await click("하나 끝냄");
    expect(screen.queryByRole("button", { name: "하나 복사" })).toBeNull();
    expect(button("둘 복사")).toBeInTheDocument();
    await click("끝냄 1개");
    await click("하나 되돌리기");
    expect(button("하나 복사")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^끝냄 \d/ })).toBeNull();
  });

  it("lets the last one be put back until the home is left, then draws nothing", async () => {
    const only = job("하나");
    const view = render(<HomePcJobs mails={[only]} />);
    await click("하나 끝냄");
    expect(button("끝냄 1개")).toBeInTheDocument();
    view.unmount();
    resetPcJobMarks();
    render(<HomePcJobs mails={[only]} />);
    expect(section()).toBeNull();
  });

  it("shows a finished job again when its mail changes", async () => {
    const view = render(<HomePcJobs mails={[job("하나")]} />);
    await click("하나 복사");
    await click("하나 끝냄");
    view.rerender(<HomePcJobs mails={[job("하나", { updatedAt: "2026-12-15T05:00:00.000Z" })]} />);
    expect(button("하나 복사")).toBeInTheDocument();
    expect(section()).not.toHaveTextContent("복사함");
  });

  it("starts over when what this PC stored is broken", () => {
    localStorage.setItem(PC_JOBS_KEY, '{"x":3,"y":null');
    render(<HomePcJobs mails={[job("하나")]} />);
    expect(button("하나 복사")).toBeInTheDocument();
  });
});
