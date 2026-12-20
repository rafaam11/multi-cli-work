import type { SendMailInput, SendMailOutcome, SendMailResult } from "@shared/assistant-compose";
import { DEFAULT_REPLY_LINKS, EMPTY_ASSISTANT_SNAPSHOT, type AssistantId, type AssistantSnapshot } from "@shared/assistant-types";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AssistantsView } from "./AssistantsView";
import { ComposeActions, ComposeFields, SHARED_COMPOSE_NOTE } from "./ComposeForm";
import {
  applyFailure,
  applyOutcome,
  draftInput,
  editDraft,
  lastSentGroup,
  NEW_ROOM,
  resetCompose,
  sendDraft,
  startRoomDraft,
  toggleGroup,
  useCompose,
  type SendMail,
} from "./compose-store";
import { mail, ready } from "./mail-fixture";
import { resetHandledMails } from "./use-attention";

const NOW = new Date("2026-12-16T06:30:12.000Z");
const GROUP = "20261216-153012";

const send = vi.fn<(input: SendMailInput) => Promise<SendMailOutcome>>();
const put = (to: AssistantId): SendMailResult => ({ to, file: `2026-12-16-jinmin-to-${to}-논문-초안.md`, error: null });
const failed = (to: AssistantId): SendMailResult => ({ to, file: null, error: "failed" });
const answer = (...results: SendMailResult[]) => send.mockResolvedValueOnce({ group: GROUP, results });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  Object.defineProperty(window, "multiCliWork", {
    configurable: true,
    value: {
      assistants: { send, open: vi.fn(async () => undefined), chooseFolder: vi.fn(async () => undefined) },
      clipboard: { writeText: vi.fn(async () => undefined) },
      shell: { openExternal: vi.fn(async () => undefined) },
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

const show = (snapshot: AssistantSnapshot = ready([])) =>
  render(
    <AssistantsView
      snapshot={snapshot}
      sessions={[]}
      links={DEFAULT_REPLY_LINKS}
      reduceMotion={false}
      toolbar={null}
      requestedFile={null}
      onRequestShown={vi.fn()}
      onOpenFlow={vi.fn()}
      onOpenRoom={vi.fn()}
    />,
  );

const tool = () => screen.getByRole("button", { name: "우편 쓰기" });
const panel = () => screen.getByRole("complementary", { name: "우편 쓰기" });
const noPanel = () => expect(screen.queryByRole("complementary", { name: "우편 쓰기" })).not.toBeInTheDocument();
const open = () => {
  fireEvent.click(tool());
  return panel();
};
const person = (name: string) => within(panel()).getByRole("checkbox", { name: new RegExp(name) });
const title = () => within(panel()).getByRole("textbox", { name: "제목" });
const message = () => within(panel()).getByRole("textbox", { name: "할 말" });
const urgent = () => within(panel()).getByRole("checkbox", { name: "급함" });
const submit = () => within(panel()).getByRole("button", { name: "우편 넣기" });
const checked = () =>
  within(within(panel()).getByRole("group", { name: "받는 비서" }))
    .getAllByRole<HTMLInputElement>("checkbox")
    .filter((box) => box.checked)
    .map((box) => box.closest("label")?.querySelector("b")?.textContent);

const write = (...people: string[]) => {
  for (const name of people) fireEvent.click(person(name));
  fireEvent.change(title(), { target: { value: "논문 초안" } });
  fireEvent.change(message(), { target: { value: "서론을 봐 주세요." } });
};
const press = () => act(async () => fireEvent.click(submit()));

describe("우편 쓰기", () => {
  it("turns the button on only with a receiver, a title and a message", () => {
    show();
    const list = within(within(open()).getByRole("group", { name: "받는 비서" })).getAllByRole("checkbox");
    expect(list.map((box) => box.closest("label")?.textContent)).toEqual([
      "Claude Duet코딩활동",
      "GPT DOTS연구활동",
      "Meta Muse생산활동",
      "피클일상활동",
    ]);
    expect(checked()).toEqual([]);
    expect(panel()).toHaveTextContent("결제, 예약 확정, 외부 발송 승인은 대화창에서 직접 하세요.");
    expect(title()).toHaveAttribute("maxlength", "80");
    expect(message()).toHaveAttribute("maxlength", "8000");
    expect(submit()).toBeDisabled();

    write("Claude Duet");
    expect(submit()).toBeEnabled();

    fireEvent.click(person("Claude Duet"));
    expect(submit()).toBeDisabled();
    fireEvent.click(person("Claude Duet"));
    fireEvent.change(title(), { target: { value: "   " } });
    expect(submit()).toBeDisabled();
    fireEvent.change(title(), { target: { value: "논문 초안" } });
    fireEvent.change(message(), { target: { value: " \n " } });
    expect(submit()).toBeDisabled();
  });

  it("keeps what I was writing when the panel closes or a mail opens", () => {
    const view = show(ready([mail("review", { status: "review" })]));
    open();
    write("Claude Duet", "피클");
    fireEvent.click(urgent());
    const kept = () => {
      expect(checked()).toEqual(["Claude Duet", "피클"]);
      expect(title()).toHaveValue("논문 초안");
      expect(message()).toHaveValue("서론을 봐 주세요.");
      expect(urgent()).toBeChecked();
    };

    fireEvent.click(within(panel()).getByRole("button", { name: "상세 닫기" }));
    noPanel();
    open();
    kept();

    fireEvent.click(within(screen.getByRole("region", { name: "오간 일감" })).getByRole("button", { name: /review/ }));
    expect(screen.getByRole("complementary", { name: "review" })).toBeInTheDocument();
    noPanel();
    open();
    expect(screen.queryByRole("complementary", { name: "review" })).not.toBeInTheDocument();
    kept();

    view.unmount();
    show();
    open();
    kept();
  });

  it("opens from the tools and closes the same way, taking the place of the queue", () => {
    show(ready([mail("review", { status: "review" })]));
    expect(tool()).toHaveAttribute("aria-pressed", "false");
    open();
    expect(tool()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("complementary")).toEqual([panel()]);

    fireEvent.click(screen.getByRole("button", { name: "내가 볼 것 1개" }));
    noPanel();
    expect(screen.getByRole("complementary", { name: "내가 볼 것" })).toBeInTheDocument();

    open();
    fireEvent.click(tool());
    noPanel();
  });

  it("does not close on Esc while I am typing", () => {
    show();
    open();
    fireEvent.keyDown(message(), { key: "Escape" });
    fireEvent.keyDown(title(), { key: "Escape" });
    expect(panel()).toBeInTheDocument();
    fireEvent.keyDown(panel(), { key: "Escape" });
    noPanel();
  });

  it("sends only from the button, not from Enter in a field", () => {
    show();
    open();
    write("Claude Duet", "GPT DOTS");
    // 브라우저는 폼 안의 칸에서 Enter를 누르면 폼을 제출한다.
    for (const field of [title(), person("Claude Duet"), urgent()] as HTMLInputElement[]) {
      if (field.form) fireEvent.submit(field.form);
    }
    expect(send).not.toHaveBeenCalled();
    expect(title()).toBeEnabled();
  });

  it("clears and closes when everything went in, without opening 내가 볼 것", async () => {
    show(ready([mail("review", { status: "review" })]));
    open();
    write("GPT DOTS", "Claude Duet");
    answer(put("duet"), put("dots"));
    await press();
    expect(send).toHaveBeenCalledExactlyOnceWith({ to: ["duet", "dots"], title: "논문 초안", message: "서론을 봐 주세요.", urgent: false });
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();

    open();
    expect(checked()).toEqual([]);
    expect(title()).toHaveValue("");
    expect(message()).toHaveValue("");
    expect(submit()).toBeDisabled();
  });

  it("keeps only the failed assistant checked and sends it again as the same group", async () => {
    show();
    open();
    write("Claude Duet", "GPT DOTS");
    answer(put("duet"), failed("dots"));
    await press();
    expect(checked()).toEqual(["GPT DOTS"]);
    expect(person("Claude Duet")).toBeDisabled();
    expect(person("Claude Duet").closest("label")).toHaveTextContent("넣음");
    expect(person("Meta Muse")).toBeEnabled();
    expect(within(panel()).getByRole("alert")).toHaveTextContent("GPT DOTS에게 넣지 못했습니다");
    expect(title()).toHaveValue("논문 초안");
    expect(message()).toHaveValue("서론을 봐 주세요.");

    answer(put("dots"));
    await press();
    expect(send).toHaveBeenLastCalledWith({ to: ["dots"], title: "논문 초안", message: "서론을 봐 주세요.", urgent: false, group: GROUP });
    noPanel();
  });

  it("keeps everyone who already has it locked while I send the rest again", async () => {
    show();
    open();
    write("Claude Duet", "GPT DOTS", "Meta Muse");
    answer(put("duet"), failed("dots"), failed("muse"));
    await press();
    answer(put("dots"), failed("muse"));
    await press();
    expect(person("Claude Duet")).toBeDisabled();
    expect(person("GPT DOTS")).toBeDisabled();
    expect(checked()).toEqual(["Meta Muse"]);
  });

  it("stops me from sending when the mailbox goes away under the open panel", () => {
    const view = show();
    open();
    write("Claude Duet");
    view.rerender(
      <AssistantsView
        snapshot={ready([], { writable: false })}
        sessions={[]}
        links={DEFAULT_REPLY_LINKS}
        reduceMotion={false}
        toolbar={null}
        requestedFile={null}
        onRequestShown={vi.fn()}
        onOpenFlow={vi.fn()}
        onOpenRoom={vi.fn()}
      />,
    );
    expect(submit()).toBeDisabled();
    expect(title()).toHaveValue("논문 초안");
  });

  it.each([
    ["title",() => fireEvent.change(title(), { target: { value: "논문 2차" } })],
    ["message", () => fireEvent.change(message(), { target: { value: "결론을 봐 주세요." } })],
    ["urgent", () => fireEvent.click(urgent())],
    ["to", () => fireEvent.click(person("Meta Muse"))],
  ])("starts a new group once I change %s", async (_field, change) => {
    show();
    open();
    write("Claude Duet", "GPT DOTS");
    answer(put("duet"), failed("dots"));
    await press();
    change();
    expect(person("Claude Duet")).toBeEnabled();
    expect(person("Claude Duet")).not.toBeChecked();
    expect(within(panel()).queryByRole("alert")).not.toBeInTheDocument();

    answer(put("dots"));
    await press();
    expect(send.mock.lastCall?.[0]).not.toHaveProperty("group");
    expect(send.mock.lastCall?.[0].to).not.toContain("duet");
  });

  it("names the file it would not touch", async () => {
    show();
    open();
    write("Claude Duet");
    answer({ to: "duet", file: "2026-12-16-jinmin-to-duet-논문-초안.md", error: "conflict" });
    await press();
    expect(within(panel()).getByRole("alert")).toHaveTextContent(
      "쓰다가 끊긴 파일이 있어 넣지 않았습니다: 2026-12-16-jinmin-to-duet-논문-초안.md",
    );
  });

  describe("while it is going in", () => {
    let finish: (outcome: SendMailOutcome) => Promise<void>;
    beforeEach(() => {
      send.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = (outcome) => act(async () => resolve(outcome));
          }),
      );
    });

    it("sends once even if pressed twice, and keeps the result when the panel was closed meanwhile", async () => {
      show();
      open();
      write("Claude Duet", "GPT DOTS");
      const button = submit();
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      void sendDraft(send);
      expect(send).toHaveBeenCalledOnce();
      for (const field of [person("Claude Duet"), person("피클"), title(), message(), urgent()]) expect(field).toBeDisabled();

      fireEvent.click(within(panel()).getByRole("button", { name: "상세 닫기" }));
      await finish({ group: GROUP, results: [put("duet"), failed("dots")] });
      noPanel();
      open();
      expect(checked()).toEqual(["GPT DOTS"]);
      expect(within(panel()).getByRole("alert")).toHaveTextContent("GPT DOTS에게 넣지 못했습니다");
      expect(title()).toBeEnabled();
    });

    it("brings 보낸 일 into view, unless I opened something else meanwhile", async () => {
      // 쓰기 칸이 닫히면 페이지가 짧아진다. 그 전에 움직이면 다른 곳에 멈추므로, 부른 순간의 화면도 적는다.
      const panelOpen: boolean[] = [];
      const scrollIntoView = vi.fn(() => void panelOpen.push(screen.queryByRole("complementary", { name: "우편 쓰기" }) !== null));
      const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
      Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
      onTestFinished(() => {
        if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
        else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      });
      show(ready([mail("review", { status: "review" })]));
      open();
      write("Claude Duet");
      fireEvent.click(submit());
      expect(scrollIntoView).not.toHaveBeenCalled();
      await finish({ group: GROUP, results: [put("duet")] });
      expect(scrollIntoView.mock.contexts).toEqual([screen.getByRole("region", { name: "보낸 일" })]);
      expect(panelOpen).toEqual([false]);

      send.mockImplementationOnce(() => new Promise((resolve) => (finish = (outcome) => act(async () => resolve(outcome)))));
      open();
      write("Claude Duet");
      fireEvent.click(submit());
      fireEvent.click(screen.getByRole("button", { name: "내가 볼 것 1개" }));
      await finish({ group: "20261216-153013", results: [put("duet")] });
      expect(scrollIntoView).toHaveBeenCalledOnce();
    });

    it("closes the panel I opened again, and leaves alone what I opened instead", async () => {
      show(ready([mail("review", { status: "review" })]));
      open();
      write("Claude Duet");
      fireEvent.click(submit());
      fireEvent.click(within(panel()).getByRole("button", { name: "상세 닫기" }));
      open();
      await finish({ group: GROUP, results: [put("duet")] });
      noPanel();

      send.mockImplementationOnce(() => new Promise((resolve) => (finish = (outcome) => act(async () => resolve(outcome)))));
      open();
      write("Claude Duet");
      fireEvent.click(submit());
      fireEvent.click(screen.getByRole("button", { name: "내가 볼 것 1개" }));
      await finish({ group: "20261216-153013", results: [put("duet")] });
      expect(screen.getByRole("complementary", { name: "내가 볼 것" })).toBeInTheDocument();
    });
  });

  it("turns 우편 쓰기 off and says why", () => {
    const view = show(EMPTY_ASSISTANT_SNAPSHOT);
    expect(tool()).toBeDisabled();
    expect(tool()).toHaveAttribute("title", "우편함을 연결하면 쓸 수 있습니다");
    view.unmount();
    show(ready([], { writable: false }));
    expect(tool()).toBeDisabled();
    expect(tool()).toHaveAttribute("title", "비서들의 우편함이 아닌 것 같습니다");
  });

  it("shows the request's own error and keeps the text", async () => {
    show();
    open();
    write("Claude Duet", "GPT DOTS");
    send.mockRejectedValueOnce(new Error("Error invoking remote method 'assistants:send': Error: 우편함이 연결되지 않았습니다."));
    await press();
    expect(within(panel()).getByRole("alert")).toHaveTextContent(/^우편함이 연결되지 않았습니다\.$/);
    expect(checked()).toEqual(["Claude Duet", "GPT DOTS"]);
    expect(title()).toHaveValue("논문 초안");

    // 일부만 들어간 뒤 요청이 통째로 안 되어도 같은 묶음으로 이어 간다.
    answer(put("duet"), failed("dots"));
    await press();
    send.mockRejectedValueOnce(new Error("우편함 폴더를 열 수 없습니다."));
    await press();
    answer(put("dots"));
    await press();
    expect(send.mock.lastCall?.[0]).toMatchObject({ to: ["dots"], group: GROUP });
  });

  it("opens the mail it just put in, and forgets the notice once I fold it", async () => {
    const { result } = renderHook(() => useCompose());
    show();
    open();
    write("Claude Duet");
    answer(put("duet"));
    await press();
    expect(result.current).toMatchObject({ openGroup: GROUP, justSent: GROUP });
    act(() => toggleGroup(GROUP));
    expect(result.current).toMatchObject({ openGroup: null, justSent: null });
    act(() => toggleGroup("20261215-090000"));
    expect(result.current.openGroup).toBe("20261215-090000");
  });
});

describe("우편 넣는 길", () => {
  const draft = { to: ["duet" as const], title: "제목", message: "할 말" };

  it("sends through the function it is given", async () => {
    const other = vi.fn<SendMail>().mockResolvedValue({ group: GROUP, results: [put("duet")] });
    editDraft(draft);
    expect(await sendDraft(other)).toBe(true);
    expect(other).toHaveBeenCalledExactlyOnceWith({ ...draft, urgent: false });
    expect(send).not.toHaveBeenCalled();
  });

  it("shows the notice instead of the last error", () => {
    applyFailure(new Error("앞 이유"));
    const { rerender } = render(<ComposeActions writable send={send} onSent={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/^앞 이유$/);
    rerender(<ComposeActions writable send={send} notice="알림" onSent={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/^알림$/);
  });

  it("says nothing old while a mail is going in", async () => {
    const onSent = vi.fn();
    const other = vi.fn<SendMail>().mockReturnValue(new Promise(() => undefined));
    editDraft(draft);
    render(<ComposeActions writable send={other} notice="알림" onSent={onSent} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "우편 넣기" })));
    expect(screen.getByRole("button", { name: "넣는 중" })).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onSent).not.toHaveBeenCalled();
  });
});

describe("방마다 쓰던 글", () => {
  const A = "20261215-090000";
  const B = "20261216-100000";
  const at = (key?: string) => renderHook(() => useCompose(key)).result;
  const write = (key: string, message: string) =>
    editDraft({ to: ["duet", "dots"], title: "논문", message, urgent: true }, key);

  it("keeps each room's draft to itself", () => {
    write(A, "A에 쓴 글");
    expect(at(A).current.draft.message).toBe("A에 쓴 글");
    expect(at(B).current.draft).toEqual({ to: [], title: "", message: "", urgent: false, shared: false });
    expect(at().current.draft.message).toBe("");
    act(() => editDraft({ message: "새 방에 쓴 글" }));
    act(() => editDraft({ message: "B에 쓴 글" }, B));
    expect(at(A).current.draft).toEqual({ to: ["duet", "dots"], title: "논문", message: "A에 쓴 글", urgent: true, shared: false });
    expect(at().current.draft.message).toBe("새 방에 쓴 글");
    expect(at(NEW_ROOM).current.draft.message).toBe("새 방에 쓴 글");
  });

  it("sends one mail at a time across rooms", async () => {
    write(A, "A");
    write(B, "B");
    let finish!: (outcome: SendMailOutcome) => void;
    const slow = vi.fn<SendMail>().mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const sending = sendDraft(slow, A);
    expect(at(A).current.sending).toBe(true);
    expect(at(B).current.sending).toBe(true);
    expect(await sendDraft(send, B)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    editDraft({ message: "고침" });
    editDraft({ message: "고침" }, B);
    expect(at().current.draft.message).toBe("");
    expect(at(B).current.draft.message).toBe("B");
    await act(async () => {
      finish({ group: GROUP, results: [put("duet"), put("dots")] });
      expect(await sending).toBe(true);
    });
    expect(at(B).current.sending).toBe(false);
  });

  it("keeps a partial failure in the room it happened in", async () => {
    write(A, "A");
    write(B, "B");
    answer(put("duet"), failed("dots"));
    expect(await sendDraft(send, A)).toBe(false);
    expect(at(A).current).toMatchObject({
      draft: { to: ["dots"], message: "A" },
      retry: { group: GROUP, done: ["duet"], failed: [failed("dots")] },
    });
    expect(at(B).current).toMatchObject({ retry: null, error: null, draft: { to: ["duet", "dots"] } });
    expect(at().current).toMatchObject({ retry: null, error: null });
    expect(draftInput(A).group).toBe(GROUP);
    expect(draftInput(B)).not.toHaveProperty("group");
  });

  it("keeps a refusal in the room it happened in", async () => {
    write(A, "A");
    send.mockRejectedValueOnce(new Error("우편함이 연결되지 않았습니다."));
    expect(await sendDraft(send, A)).toBe(false);
    expect(at(A).current.error).toBe("우편함이 연결되지 않았습니다.");
    expect(at(B).current.error).toBeNull();
    expect(at().current.error).toBeNull();
  });

  it("clears only the message and the urgent mark in a room", async () => {
    write(A, "A");
    answer(put("duet"), put("dots"));
    expect(await sendDraft(send, A)).toBe(true);
    expect(at(A).current.draft).toEqual({ to: ["duet", "dots"], title: "논문", message: "", urgent: false, shared: false });
    expect(at(A).current).toMatchObject({ openGroup: GROUP, justSent: GROUP });
    write(NEW_ROOM, "새 방");
    answer(put("duet"), put("dots"));
    expect(await sendDraft(send)).toBe(true);
    expect(at().current.draft).toEqual({ to: [], title: "", message: "", urgent: false, shared: false });
  });

  it("picks everyone who got the mail again after a retry", async () => {
    write(A, "A");
    answer(failed("duet"), put("dots"));
    await sendDraft(send, A);
    answer(put("duet"));
    expect(await sendDraft(send, A)).toBe(true);
    expect(at(A).current.draft.to).toEqual(["duet", "dots"]);
  });

  it("does not end another room's send with a late answer", () => {
    write(A, "A");
    write(B, "B");
    void sendDraft(() => new Promise(() => undefined), B);
    applyOutcome({ group: GROUP, results: [put("duet"), put("dots")] }, A);
    expect(at(A).current.draft.message).toBe("");
    expect(at(B).current.sending).toBe(true);
    applyFailure(new Error("늦은 이유"), A);
    expect(at(B).current).toMatchObject({ sending: true, error: null });
    expect(at(A).current.error).toBe("늦은 이유");
  });

  it("starts a room's draft once", () => {
    startRoomDraft(A, { to: ["muse"], title: "논문 초안" });
    expect(at(A).current.draft).toEqual({ to: ["muse"], title: "논문 초안", message: "", urgent: false, shared: false });
    editDraft({ to: ["duet"], message: "이어서" }, A);
    startRoomDraft(A, { to: ["muse"], title: "다른 제목" });
    expect(at(A).current.draft).toEqual({ to: ["duet"], title: "논문 초안", message: "이어서", urgent: false, shared: false });
    expect(at().current.draft.title).toBe("");
  });

  it("asks for a shared mail only in a room where sharing is on, and keeps it on there", async () => {
    write(A, "A");
    expect(draftInput(A)).not.toHaveProperty("shared");
    editDraft({ shared: true }, A);
    expect(draftInput(A)).toMatchObject({ room: A, shared: true });
    editDraft({ shared: true }, NEW_ROOM);
    expect(draftInput()).not.toHaveProperty("shared");
    answer(put("duet"), put("dots"));
    expect(await sendDraft(send, A)).toBe(true);
    expect(at(A).current.draft.shared).toBe(true);
    expect(at(B).current.draft.shared).toBe(false);
  });

  it("shows the sharing box only in a room, with its warning when it is on", () => {
    startRoomDraft(A, { to: ["duet"], title: "논문" });
    const { unmount } = render(<ComposeFields draftKey={A} />);
    const box = screen.getByRole("checkbox", { name: "공유 회의록" });
    expect(box).not.toBeChecked();
    expect(screen.queryByText(SHARED_COMPOSE_NOTE)).not.toBeInTheDocument();
    fireEvent.click(box);
    expect(screen.getByRole("checkbox", { name: "공유 회의록" })).toBeChecked();
    expect(screen.getByText(SHARED_COMPOSE_NOTE)).toBeInTheDocument();
    unmount();
    render(<ComposeFields />);
    expect(screen.queryByRole("checkbox", { name: "공유 회의록" })).not.toBeInTheDocument();
  });

  it("writes and sends from the fields of its own room", async () => {
    const onSent = vi.fn();
    startRoomDraft(A, { to: ["duet"], title: "논문" });
    render(
      <>
        <ComposeFields draftKey={A} />
        <ComposeActions draftKey={A} writable send={send} onSent={onSent} />
      </>,
    );
    fireEvent.change(screen.getByLabelText("할 말"), { target: { value: "이어서 할 말" } });
    expect(at(A).current.draft.message).toBe("이어서 할 말");
    expect(at().current.draft.message).toBe("");
    answer(put("duet"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "우편 넣기" })));
    expect(send).toHaveBeenCalledExactlyOnceWith({ room: A, to: ["duet"], title: "논문", message: "이어서 할 말", urgent: false });
    expect(onSent).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("할 말")).toHaveValue("");
  });

  it("carries the room number only in a room's mail", () => {
    write(A, "A");
    write(NEW_ROOM, "새 방");
    expect(draftInput(A).room).toBe(A);
    expect(draftInput()).not.toHaveProperty("room");
    expect(draftInput(NEW_ROOM)).not.toHaveProperty("room");
  });

  it("asks for a title only in a new room", () => {
    const { rerender } = render(<ComposeFields draftKey={NEW_ROOM} />);
    expect(screen.getByLabelText("제목")).toBeVisible();
    rerender(<ComposeFields draftKey={A} />);
    expect(screen.queryByLabelText("제목")).toBeNull();
    expect(screen.getByLabelText("할 말")).toBeVisible();
  });

  it("tells which room was just made", async () => {
    expect(lastSentGroup()).toBeNull();
    write(NEW_ROOM, "새 방");
    answer(put("duet"), put("dots"));
    await sendDraft(send);
    expect(lastSentGroup()).toBe(GROUP);
  });
});
