import { DEFAULT_REPLY_LINKS, EMPTY_ASSISTANT_SNAPSHOT, type AssistantSnapshot } from "@shared/assistant-types";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantsView } from "./AssistantsView";
import { resetCompose } from "./compose-store";
import { mail, ready } from "./mail-fixture";
import { resetHandledMails } from "./use-attention";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const api = {
  snapshot: vi.fn(),
  refresh: vi.fn(async () => undefined),
  open: vi.fn(async (_file: string) => undefined),
  send: vi.fn(),
  chooseFolder: vi.fn(async () => undefined),
  clearFolder: vi.fn(async () => undefined),
  onChanged: vi.fn(() => () => undefined),
};
const writeText = vi.fn(async (_text: string) => undefined);
const openExternal = vi.fn(async (_url: string) => undefined);
const updateSettings = vi.fn(async () => undefined);
let onWindowState: ((state: { maximized: boolean; fullScreen: boolean; hidden?: boolean }) => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  onWindowState = null;
  Object.defineProperty(window, "multiCliWork", {
    configurable: true,
    value: {
      assistants: api,
      clipboard: { writeText },
      shell: { openExternal },
      settings: { update: updateSettings },
      window: {
        state: vi.fn(async () => ({ maximized: false, fullScreen: false, hidden: false })),
        onStateChange: vi.fn((listener: typeof onWindowState) => {
          onWindowState = listener;
          return () => undefined;
        }),
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  localStorage.clear();
  resetHandledMails();
  resetCompose();
});

function show(snapshot: AssistantSnapshot, props: Partial<Parameters<typeof AssistantsView>[0]> = {}) {
  const element = (next: AssistantSnapshot) => (
    <AssistantsView
      snapshot={next}
      sessions={[]}
      links={DEFAULT_REPLY_LINKS}
      reduceMotion={false}
      toolbar={null}
      requestedFile={null}
      onRequestShown={vi.fn()}
      onOpenFlow={vi.fn()}
      onOpenRoom={vi.fn()}
      {...props}
    />
  );
  const view = render(element(snapshot));
  return { ...view, update: (next: AssistantSnapshot) => view.rerender(element(next)) };
}
const stage = () => screen.getByRole("region", { name: "비서 무대" });
const queue = () => screen.getByRole("complementary", { name: "내가 볼 것" });
const titles = (within_: HTMLElement) => [...within_.querySelectorAll(".orchestra-row-title")].map((title) => title.textContent);
const openFromQueue = (title: string) => {
  fireEvent.click(within(queue()).getByRole("button", { name: new RegExp(title) }));
  return screen.getByRole("complementary", { name: title });
};
const mails = [
  mail("unread", { sentAt: ago(2) }),
  mail("working", { from: "pickle", to: "dots", status: "in_progress", sentAt: ago(4) }),
  mail("stuck", { status: "blocked", sentAt: ago(20) }),
  mail("ask", { from: "duet", to: "pickle", status: "review", sentAt: ago(3), sections: [{ heading: "요청 사항", body: "1. 하나\n2. **둘** <b>셋</b>" }] }),
  mail("done", { from: "dots", to: "muse", status: "completed", sentAt: ago(30), updatedAt: ago(1) }),
];

describe("AssistantsView", () => {
  it("shows the four services by their name, what each holds, and how much waits for me", () => {
    show(ready(mails));
    expect(within(stage()).getByRole("button", { name: "피클, 맡은 일 없음" })).toHaveTextContent("메타몽, 일상활동");
    expect(within(stage()).getByRole("button", { name: "Claude Duet, 깨워야 함 1, 막힘 1" })).toBeInTheDocument();
    expect(within(stage()).getByRole("button", { name: "GPT DOTS, 진행 1" })).toBeInTheDocument();
    expect(within(stage()).getByRole("button", { name: "내가 볼 것 3개" })).toHaveAttribute("aria-expanded", "true");
  });

  it("puts a letter on the stage for work, blocks and approvals only", () => {
    show(ready(mails));
    const letters = within(stage()).getAllByRole("button", { name: /에게, / });
    expect(letters.map((letter) => letter.getAttribute("aria-label"))).toEqual([
      "피클에서 GPT DOTS에게, working, 진행 중",
      "Meta Muse에서 Claude Duet에게, stuck, 막힘",
      "Claude Duet에서 피클에게, ask, 승인 필요",
    ]);
  });

  it("opens with what needs me, why, and the most urgent first", () => {
    show(ready(mails));
    expect(titles(queue())).toEqual(["stuck", "ask", "unread"]);
    expect(queue()).toHaveTextContent("Claude Duet, 막혀서 멈췄습니다");
    expect(queue()).toHaveTextContent("피클, 승인을 기다립니다");
    expect(queue()).toHaveTextContent("Claude Duet, 깨워야 시작합니다");
    expect(titles(screen.getByRole("region", { name: "오간 일감" }))).toEqual(["done", "unread", "ask", "working", "stuck"]);
  });

  it("leaves the whole stage alone when nothing needs me, and opens the queue from the middle", () => {
    show(ready([mail("working", { from: "pickle", to: "dots", status: "in_progress", sentAt: ago(4) })]));
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    const me = within(stage()).getByRole("button", { name: "내가 볼 것 없음" });
    fireEvent.click(me);
    expect(queue()).toHaveTextContent("지금은 내가 나설 일이 없습니다.");
    fireEvent.click(me);
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("copies my answer, opens that assistant, and waits for its move", async () => {
    show(ready(mails));
    const detail = openFromQueue("unread");
    expect(within(detail).getByRole("textbox", { name: "보낼 답" })).toHaveValue("우편함의 이 인계를 읽고 시작해 주세요.");
    await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "복사하고 Claude Duet 열기" })));
    expect(writeText).toHaveBeenCalledWith(`@고라파덕\n우편함의 이 인계를 읽고 시작해 주세요.\n\n인계 파일: ${mails[0].file}`);
    expect(openExternal).toHaveBeenCalledWith("https://claude.ai/duet");
    expect(within(detail).getByRole("status")).toHaveTextContent("답을 복사했습니다");

    fireEvent.click(within(detail).getByRole("button", { name: "목록으로" }));
    expect(titles(within(queue()).getByRole("region", { name: "답하고 기다리는 것" }))).toEqual(["unread"]);
    expect(within(stage()).getByRole("button", { name: "내가 볼 것 2개" })).toBeInTheDocument();
  });

  it("never writes an approval for me: I pick it, and can change the words", async () => {
    show(ready(mails));
    const detail = openFromQueue("ask");
    const answer = within(detail).getByRole("textbox", { name: "보낼 답" });
    expect(answer).toHaveValue("");
    // 피클은 여는 주소를 정하지 않았다.
    expect(within(detail).getByRole("button", { name: "답 복사" })).toBeDisabled();
    fireEvent.click(within(detail).getByRole("button", { name: "승인" }));
    fireEvent.change(answer, { target: { value: "1번만 승인합니다." } });
    await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "답 복사" })));
    expect(writeText.mock.calls[0][0]).toContain("@메타몽\n1번만 승인합니다.");
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("keeps a mail in the queue when the answer could not be copied", async () => {
    writeText.mockRejectedValueOnce(new Error("클립보드를 쓸 수 없습니다"));
    show(ready(mails));
    const detail = openFromQueue("unread");
    await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "복사하고 Claude Duet 열기" })));
    expect(within(detail).getByRole("alert")).toHaveTextContent("클립보드를 쓸 수 없습니다");
    expect(openExternal).not.toHaveBeenCalled();
    expect(within(stage()).getByRole("button", { name: "내가 볼 것 3개" })).toBeInTheDocument();
  });

  describe("an answer to my mail", () => {
    const sent = mail("sent", { from: "jinmin", taskId: "20261215-100000-duet", sentAt: ago(5) });
    const reply = mail("reply", { from: "duet", to: "jinmin", status: "completed", parentTask: "20261215-100000-duet", sentAt: ago(1) });

    it("comes up with who answered me, and asks nothing on its own", () => {
      show(ready([sent, reply]));
      expect(titles(queue())).toEqual(["reply"]);
      const detail = openFromQueue("reply");
      expect(detail).toHaveTextContent("Claude Duet에서 나에게");
      expect(detail).toHaveTextContent("답이 왔습니다");
      expect([...document.querySelectorAll(".orchestra-lists .orchestra-logo-other")].map((logo) => logo.textContent)).toEqual(["나", "나"]);
      expect(within(within(detail).getByRole("group", { name: "답 고르기" })).getAllByRole("button").map((button) => button.textContent)).toEqual(["이어서", "여기까지"]);
      expect(within(detail).getByRole("textbox", { name: "보낼 답" })).toHaveValue("");
    });

    it("is finished once I copied what to say, because the assistant never edits that file", async () => {
      show(ready([sent, reply]));
      const detail = openFromQueue("reply");
      fireEvent.click(within(detail).getByRole("button", { name: "여기까지" }));
      await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "복사하고 Claude Duet 열기" })));
      expect(writeText).toHaveBeenCalledWith(`@고라파덕\n답을 확인했습니다. 여기서 마무리해 주세요.\n\n인계 파일: ${reply.file}`);
      expect(within(detail).getByRole("status")).toHaveTextContent("답을 복사했습니다");
      expect(detail).not.toHaveTextContent("하루가 지나도 그대로면");

      fireEvent.click(within(detail).getByRole("button", { name: "상세 닫기" }));
      expect(within(stage()).queryByRole("button", { name: /내가 볼 것 \d+개/ })).not.toBeInTheDocument();
    });

    it("can be put back right after copying", async () => {
      show(ready([sent, reply]));
      const detail = openFromQueue("reply");
      fireEvent.click(within(detail).getByRole("button", { name: "여기까지" }));
      await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "복사하고 Claude Duet 열기" })));
      fireEvent.click(within(detail).getByRole("button", { name: "다시 올리기" }));
      expect(within(detail).getByRole("group", { name: "답 고르기" })).toBeInTheDocument();
      expect(within(stage()).getByRole("button", { name: "내가 볼 것 1개" })).toBeInTheDocument();
    });

    it("goes on to the next one after copying", async () => {
      show(ready([reply, mail("stuck", { status: "blocked" })]));
      const detail = openFromQueue("reply");
      fireEvent.click(within(detail).getByRole("button", { name: "여기까지" }));
      await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "복사하고 Claude Duet 열기" })));
      fireEvent.click(within(detail).getByRole("button", { name: "다음 것 보기" }));
      expect(screen.getByRole("complementary", { name: "stuck" })).toBeInTheDocument();
    });
  });

  it("goes on to the next mail when I only mark one as seen", () => {
    show(ready(mails));
    fireEvent.click(within(openFromQueue("stuck")).getByRole("button", { name: "확인함" }));
    expect(screen.getByRole("complementary", { name: "ask" })).toBeInTheDocument();
    expect(within(stage()).getByRole("button", { name: "내가 볼 것 2개" })).toBeInTheDocument();
  });

  it("saves the address it opens for an assistant, https only", async () => {
    show(ready(mails));
    const detail = openFromQueue("ask");
    fireEvent.click(within(detail).getByRole("button", { name: "열 주소 정하기" }));
    const address = within(detail).getByRole("textbox", { name: "피클 대화창 주소" });
    fireEvent.change(address, { target: { value: "http://example.com" } });
    await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "저장" })));
    expect(within(detail).getByRole("alert")).toHaveTextContent("https로 시작하는 주소");
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: "https://example.com/room" } });
    await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "저장" })));
    expect(updateSettings).toHaveBeenCalledWith({
      general: { assistantReplyLinks: { ...DEFAULT_REPLY_LINKS, pickle: "https://example.com/room" } },
    });
  });

  it("opens the mail a notification asked for", () => {
    const onRequestShown = vi.fn();
    show(ready(mails), { requestedFile: mails[2].file, onRequestShown });
    expect(screen.getByRole("complementary", { name: "stuck" })).toBeInTheDocument();
    expect(onRequestShown).toHaveBeenCalledTimes(1);
  });

  it("shows a mail's own text as plain text and opens its file by name", async () => {
    show(ready(mails));
    fireEvent.click(within(stage()).getByRole("button", { name: /ask, 승인 필요/ }));
    const detail = screen.getByRole("complementary", { name: "ask" });
    expect(within(detail).getByText("요청 사항")).toBeInTheDocument();
    expect(detail.querySelector("dd")?.textContent).toBe("1. 하나\n2. **둘** <b>셋</b>");
    await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "파일 열기" })));
    expect(api.open).toHaveBeenCalledWith(mails[3].file);

    api.open.mockRejectedValueOnce(new Error("연결된 앱이 없습니다"));
    await act(async () => fireEvent.click(within(detail).getByRole("button", { name: "파일 열기" })));
    expect(within(detail).getByRole("alert")).toHaveTextContent("연결된 앱이 없습니다");

    // Esc는 한 단계씩 돌아간다. 우편, 목록, 닫힘.
    fireEvent.keyDown(detail, { key: "Escape" });
    fireEvent.keyDown(queue(), { key: "Escape" });
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("keeps the keyboard in the panel when the button I pressed goes away", async () => {
    show(ready(mails));
    const detail = openFromQueue("unread");
    const send = within(detail).getByRole("button", { name: "복사하고 Claude Duet 열기" });
    send.focus();
    await act(async () => fireEvent.click(send));
    expect(send).not.toBeInTheDocument();
    expect(document.activeElement).toContainElement(detail);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(queue()).toBeInTheDocument();
  });

  it("puts the paragraph I decide on first", () => {
    const sections = [
      { heading: "작업 목적", body: "목적" },
      { heading: "사용자 승인 필요 여부", body: "구현은 승인 뒤" },
    ];
    show(ready([mail("plan", { status: "review", sections })]));
    const detail = openFromQueue("plan");
    expect([...detail.querySelectorAll("dt")].map((heading) => heading.textContent)).toEqual(["사용자 승인 필요 여부", "작업 목적"]);
  });

  it("narrows the list to the chosen assistant", () => {
    show(ready(mails));
    const dots = within(stage()).getByRole("button", { name: /^GPT DOTS/ });
    fireEvent.click(dots);
    expect(dots).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByRole("region", { name: "GPT DOTS 일감" })).getAllByRole("button")).toHaveLength(2);
    expect(screen.getByRole("complementary", { name: "GPT DOTS" })).toHaveTextContent("받은 일감 1건");
    fireEvent.click(dots);
    expect(queue()).toBeInTheDocument();
  });

  it("keeps my archived mail of the past weeks to the sent list", () => {
    const old = mail("20261125-100000-duet", {
      file: "2026-11-25-jinmin-to-duet-old.md",
      from: "jinmin",
      to: "duet",
      taskId: "20261125-100000-duet",
      title: "지난달 부탁",
      sentAt: ago(20 * 24),
    });
    const { container, update } = show(ready([old]));
    act(() => update(ready([{ ...old, archived: true, status: "completed" }])));
    expect(within(screen.getByRole("region", { name: "보낸 일" })).getByText("지난달 부탁")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "오간 일감" })).queryByText("지난달 부탁")).toBeNull();
    expect(container.querySelector(".orchestra-flight")).toBeNull();
  });

  it("flies a letter for new mail, not for the list it started with", () => {
    const { container, update } = show(ready(mails));
    expect(container.querySelector(".orchestra-flight")).toBeNull();
    act(() => update(ready([...mails, mail("fresh", { from: "pickle", to: "muse" })])));
    expect(container.querySelectorAll(".orchestra-flight")).toHaveLength(1);
    act(() => vi.advanceTimersByTime(3000));
    expect(container.querySelector(".orchestra-flight")).toBeNull();
  });

  it("stands still when motion is off in any way", () => {
    const { container, unmount } = show(ready(mails));
    expect(stage()).not.toHaveClass("still");
    fireEvent.click(screen.getByRole("button", { name: "움직임" }));
    expect(stage()).toHaveClass("still");
    expect(screen.getByRole("button", { name: "지난 24시간 다시 보기" })).toBeDisabled();
    expect(container.querySelector(".orchestra-flight")).toBeNull();
    unmount();
    localStorage.clear();
    show(ready(mails), { reduceMotion: true });
    expect(stage()).toHaveClass("still");
  });

  it("pauses while the window is hidden", () => {
    show(ready(mails));
    act(() => onWindowState?.({ maximized: false, fullScreen: false, hidden: true }));
    expect(stage()).toHaveClass("paused");
    act(() => onWindowState?.({ maximized: false, fullScreen: false, hidden: false }));
    expect(stage()).not.toHaveClass("paused");
  });

  it("replays the last day and then returns to now", () => {
    const { container } = show(ready(mails));
    const button = screen.getByRole("button", { name: "지난 24시간 다시 보기" });
    fireEvent.click(button);
    expect(stage()).toHaveClass("replaying");
    expect(button).toHaveTextContent("다시 보는 중");
    // 24시간 안에 보낸 것 4건과 끝난 것 1건.
    expect(container.querySelectorAll(".orchestra-tick")).toHaveLength(5);
    act(() => vi.advanceTimersByTime(17_000));
    expect(stage()).not.toHaveClass("replaying");
  });

  it("offers no replay of a day without mail", () => {
    show(ready([mail("old", { sentAt: ago(60) })]));
    expect(screen.getByRole("button", { name: "지난 24시간 다시 보기" })).toBeDisabled();
  });

  it("says how to connect the mailbox and lets me pick the folder", () => {
    show({ ...EMPTY_ASSISTANT_SNAPSHOT, state: "missing", checkedAt: NOW.toISOString() });
    expect(within(stage()).getByText("연결 안 됨")).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(within(stage()).getByRole("button", { name: "피클, 알 수 없음" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "폴더 고르기" }));
    expect(api.chooseFolder).toHaveBeenCalled();
  });

  it("leads from a mail to the room it belongs to, and only then", () => {
    const onOpenRoom = vi.fn();
    const room = "20261215-090000";
    const asked = mail("발표 준비", { from: "jinmin", to: "duet", taskId: `${room}-duet`, sentAt: ago(3) });
    const answer = mail("발표 답", { from: "duet", to: "jinmin", parentTask: `${room}-duet`, sentAt: ago(1) });
    show(ready([asked, answer, mail("stuck", { status: "blocked", sentAt: ago(20) })]), { onOpenRoom });

    const opened = openFromQueue("발표 답");
    fireEvent.click(within(opened).getByRole("button", { name: "방에서 보기" }));
    expect(onOpenRoom).toHaveBeenCalledExactlyOnceWith(room);

    fireEvent.click(within(opened).getByRole("button", { name: "목록으로" }));
    expect(within(openFromQueue("stuck")).queryByRole("button", { name: "방에서 보기" })).not.toBeInTheDocument();
  });

  it("says how many files it could not read", () => {
    show(ready(mails, { broken: 2 }));
    expect(screen.getByText("읽지 못한 파일 2개")).toBeInTheDocument();
  });
});
