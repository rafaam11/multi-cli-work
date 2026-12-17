import { replyDraft } from "@shared/assistant-attention";
import { DEFAULT_REPLY_LINKS, type AssistantId, type AssistantMail, type AssistantSnapshot } from "@shared/assistant-types";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantsView } from "./AssistantsView";
import { editDraft, resetCompose, sendDraft, toggleGroup } from "./compose-store";
import { copyAndOpen } from "./copy-and-open";
import { mail, ready } from "./mail-fixture";
import { SentMail, type SentMailProps } from "./SentMail";
import { resetHandledMails } from "./use-attention";

const NOW = new Date("2026-12-16T06:35:00.000Z");
const GROUP = "20261216-153012";
const EARLIER = "20261216-090000";
const POINTER = "우편함의 이 우편을 읽고 진행해 주세요.";
const PUT_IN = "우편함 폴더에 넣었습니다. Drive 동기화 뒤 비서가 읽을 수 있습니다.";

const writeText = vi.fn<(text: string) => Promise<void>>();
const openExternal = vi.fn<(url: string) => Promise<void>>();
const onOpenMail = vi.fn<(mail: AssistantMail) => void>();

const sent = (to: AssistantId, patch: Partial<AssistantMail> = {}, group = GROUP) =>
  mail(`${group}-${to}`, {
    from: "jinmin",
    to,
    taskId: `${group}-${to}`,
    title: "논문 초안",
    sentAt: "2026-12-16T06:30:12.000Z",
    sections: [{ heading: "요청 사항", body: "서론을 봐 주세요." }],
    ...patch,
  });
const reply = (from: AssistantId, topic: string, body: string, updatedAt: string) =>
  mail(topic, { from, to: "jinmin", parentTask: `${GROUP}-${from}`, updatedAt, sections: [{ heading: "답", body }] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  writeText.mockResolvedValue(undefined);
  openExternal.mockResolvedValue(undefined);
  Object.defineProperty(window, "multiCliWork", {
    configurable: true,
    value: {
      assistants: {
        send: vi.fn(async () => ({ group: GROUP, results: [{ to: "duet", file: "a.md", error: null }] })),
        open: vi.fn(async () => undefined),
        chooseFolder: vi.fn(async () => undefined),
      },
      clipboard: { writeText },
      shell: { openExternal },
      window: {
        state: vi.fn(async () => ({ maximized: false, fullScreen: false, hidden: false })),
        onStateChange: vi.fn(() => () => undefined),
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
  resetHandledMails();
  resetCompose();
});

const LINKS = { ...DEFAULT_REPLY_LINKS, duet: "https://claude.ai/duet", pickle: null };
const show = (mails: AssistantMail[], onCopy: SentMailProps["onCopy"] = copyAndOpen, onOpenRoom?: SentMailProps["onOpenRoom"]) =>
  render(
    <SentMail
      mails={mails}
      links={LINKS}
      now={NOW.getTime()}
      empty="아직 보낸 일이 없습니다."
      onCopy={onCopy}
      onOpenMail={onOpenMail}
      onOpenRoom={onOpenRoom}
    />,
  );
const open = () => act(() => toggleGroup(GROUP));
const cell = (name: string) => screen.getByRole("group", { name });
const copy = (name: string) => within(cell(name)).queryByRole("button", { name: /^문구 복사/ });
const press = (button: HTMLElement | null) => act(async () => fireEvent.click(button!));

describe("보낸 일", () => {
  it("says so when there is nothing yet", () => {
    show([mail("between-assistants")]);
    expect(screen.getByText("아직 보낸 일이 없습니다.")).toBeInTheDocument();
  });

  it("opens the group I just sent and shows each assistant side by side", async () => {
    editDraft({ to: ["duet"], title: "논문 초안", message: "서론을 봐 주세요." });
    await act(async () => void (await sendDraft(window.multiCliWork.assistants.send)));
    show([sent("duet"), sent("dots", { status: "in_progress" }), sent("pickle", { title: "장보기", status: "blocked" }, EARLIER)]);

    expect(screen.getByRole("button", { name: /논문 초안/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["Claude Duet", "GPT DOTS"]);
    expect(cell("Claude Duet")).toHaveTextContent("대기");
    expect(cell("GPT DOTS")).toHaveTextContent("진행 중");
    expect(screen.getByText(PUT_IN)).toBeInTheDocument();

    const other = screen.getByRole("button", { name: /장보기/ });
    expect(other).toHaveAttribute("aria-expanded", "false");
    expect(other).toHaveTextContent("12월 16일 09:00");
    expect(other).toHaveTextContent("피클 막힘");

    fireEvent.click(other);
    expect(other).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual(["피클"]);
    expect(screen.queryByText(PUT_IN)).not.toBeInTheDocument();
  });

  it("copies the pointer only and opens the chat", async () => {
    const duet = sent("duet");
    show([duet]);
    open();
    expect(copy("Claude Duet")).toHaveTextContent("문구 복사하고 열기");
    await press(copy("Claude Duet"));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(replyDraft(duet, POINTER));
    expect(writeText.mock.calls[0][0]).toContain(duet.file);
    expect(writeText.mock.calls[0][0]).not.toContain("서론을 봐 주세요.");
    expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://claude.ai/duet");
    expect(within(cell("Claude Duet")).getByRole("status")).toHaveTextContent("문구를 복사했습니다");
  });

  it("only copies when I have not said where to open", async () => {
    show([sent("pickle")]);
    open();
    expect(copy("피클")).toHaveTextContent(/^문구 복사$/);
    await press(copy("피클"));
    expect(writeText).toHaveBeenCalledOnce();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("leaves copying to the caller", async () => {
    const onCopy = vi.fn<SentMailProps["onCopy"]>().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("복사 실패"));
    const pickle = sent("pickle");
    show([pickle], onCopy);
    open();
    await press(copy("피클"));
    expect(onCopy).toHaveBeenCalledExactlyOnceWith(pickle, POINTER, null);
    expect(writeText).not.toHaveBeenCalled();
    expect(localStorage).toHaveLength(0);
    expect(within(cell("피클")).getByRole("status")).toHaveTextContent("문구를 복사했습니다");
    await press(copy("피클"));
    expect(within(cell("피클")).getByRole("alert")).toHaveTextContent("복사 실패");
    expect(within(cell("피클")).queryByRole("status")).not.toBeInTheDocument();
  });

  it("tells who reads on their own", () => {
    show([sent("duet"), sent("dots"), sent("muse"), sent("pickle")]);
    open();
    expect(cell("Claude Duet")).toHaveTextContent("깨워야 읽습니다");
    for (const name of ["GPT DOTS", "Meta Muse", "피클"]) expect(cell(name)).toHaveTextContent("정해진 때 스스로 읽습니다");
  });

  it("shows every reply as plain text, newest first, without the copy button", () => {
    const early = reply("duet", "first", "<b>굵게</b>", "2026-12-16T06:31:00.000Z");
    const late = reply("duet", "second", "# 끝", "2026-12-16T06:33:00.000Z");
    show([sent("duet"), sent("dots"), early, late]);
    open();
    const duet = cell("Claude Duet");
    expect(duet).toHaveTextContent("답 옴");
    expect(duet).toHaveTextContent("<b>굵게</b>");
    expect(duet).toHaveTextContent("# 끝");
    expect(copy("Claude Duet")).toBeNull();
    expect(copy("GPT DOTS")).not.toBeNull();

    const replies = within(duet).getAllByRole("button");
    expect(replies.map((button) => button.textContent)).toEqual([expect.stringContaining("second"), expect.stringContaining("first")]);
    fireEvent.click(replies[0]);
    expect(onOpenMail).toHaveBeenCalledExactlyOnceWith(late);
  });

  it("marks what I said on in a room and leads to that room", () => {
    const onOpenRoom = vi.fn();
    show([sent("duet", { parentTask: `${EARLIER}-duet` }), sent("duet", {}, EARLIER)], copyAndOpen, onOpenRoom);
    const [followUp, first] = screen.getAllByRole("button", { name: /논문 초안/ });
    expect(followUp).toHaveTextContent("이어 말함");
    expect(first).not.toHaveTextContent("이어 말함");

    open();
    fireEvent.click(screen.getByRole("button", { name: "방에서 보기" }));
    expect(onOpenRoom).toHaveBeenLastCalledWith(EARLIER);
  });

  it("leads from the first mail to the room it opened", () => {
    const onOpenRoom = vi.fn();
    show([sent("duet")], copyAndOpen, onOpenRoom);
    open();
    fireEvent.click(screen.getByRole("button", { name: "방에서 보기" }));
    expect(onOpenRoom).toHaveBeenCalledExactlyOnceWith(GROUP);
  });

  it("has no way to a room where there is no rooms view", () => {
    show([sent("duet")]);
    open();
    expect(screen.queryByRole("button", { name: "방에서 보기" })).not.toBeInTheDocument();
  });

  describe("in the assistants view", () => {
    const view = (snapshot: AssistantSnapshot) =>
      render(
        <AssistantsView
          snapshot={snapshot}
          sessions={[]}
          links={LINKS}
          reduceMotion={false}
          toolbar={null}
          requestedFile={null}
          onRequestShown={vi.fn()}
          onOpenFlow={vi.fn()}
          onOpenRoom={vi.fn()}
        />,
      );
    const list = () => within(screen.getByRole("region", { name: "보낸 일" }));
    const answered = () => screen.queryByRole("region", { name: "답하고 기다리는 것" });

    it("takes the mail out of what waits for me once I copied the pointer", async () => {
      view(ready([sent("duet")]));
      open();
      expect(answered()).not.toBeInTheDocument();
      await press(list().getByRole("button", { name: "문구 복사하고 열기" }));
      expect(answered()).toHaveTextContent("논문 초안");
    });

    it("keeps it waiting and says why when the copy failed", async () => {
      writeText.mockRejectedValueOnce(new Error("클립보드를 쓸 수 없습니다."));
      view(ready([sent("duet")]));
      open();
      await press(list().getByRole("button", { name: "문구 복사하고 열기" }));
      expect(list().getByRole("alert")).toHaveTextContent("클립보드를 쓸 수 없습니다.");
      expect(list().queryByRole("status")).not.toBeInTheDocument();
      expect(openExternal).not.toHaveBeenCalled();
      expect(answered()).not.toBeInTheDocument();
    });

    it("opens a reply in the panel", () => {
      view(ready([sent("duet"), reply("duet", "second", "# 끝", "2026-12-16T06:33:00.000Z")]));
      open();
      fireEvent.click(list().getByRole("button", { name: /second/ }));
      expect(screen.getByRole("complementary", { name: "second" })).toBeInTheDocument();
    });

    it("says what is missing before anything is sent", () => {
      const { unmount } = view(ready([]));
      expect(list().getByText("아직 보낸 일이 없습니다.")).toBeInTheDocument();
      unmount();
      view(ready([], { state: "missing", folder: null, writable: false }));
      expect(list().getByText("우편함을 연결하면 보입니다.")).toBeInTheDocument();
    });
  });
});
