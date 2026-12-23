import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { replyDraft } from "@shared/assistant-attention";
import type { SendMailOutcome } from "@shared/assistant-compose";
import type { AssistantMail } from "@shared/assistant-types";
import type { RemoteAssistantSnapshot } from "@shared/remote-assistant-types";
import { editDraft, resetCompose } from "../../orchestra/compose-store";
import { mail } from "../../orchestra/mail-fixture";
import { copyText } from "../copy-text";
import { MobileAssistants } from "./MobileAssistants";

vi.mock("../copy-text", () => ({ copyText: vi.fn(() => true) }));

const NOW = Date.parse("2026-12-16T07:00:00.000Z");
const TASK = "20261216-153012-duet";
const SENT = mail(TASK, {
  from: "jinmin",
  to: "duet",
  taskId: TASK,
  title: "논문 초안",
  sentAt: "2026-12-16T06:30:12.000Z",
  updatedAt: "2026-12-16T06:30:12.000Z",
  sections: [{ heading: "요청 사항", body: "서론을 봐 주세요." }],
});

function snapshot(mails: AssistantMail[], patch: Partial<RemoteAssistantSnapshot> = {}): RemoteAssistantSnapshot {
  return { state: "ready", writable: true, checkedAt: "2026-12-16T07:00:00.000Z", mails, broken: 0, run: "r1", ...patch };
}

type Props = ComponentProps<typeof MobileAssistants>;

/** SENT가 연 방과, 그 우편에 온 답. */
const ROOM = "20261216-153012";
const ANSWER = mail("답", {
  from: "duet",
  to: "jinmin",
  taskId: "20261216-154500-duet",
  parentTask: TASK,
  title: "논문 초안 답",
  status: "completed",
  sentAt: "2026-12-16T06:45:00.000Z",
  updatedAt: "2026-12-16T06:45:00.000Z",
  sections: [{ heading: "본문", body: "서론을 고쳤습니다." }],
});

const handlers = { onCompose: vi.fn(), onOpenRoom: vi.fn(), onOpenMail: vi.fn(), onBack: vi.fn() };
const send = vi.fn();

function props(patch: Partial<Props> = {}): Props {
  return {
    snapshot: snapshot([SENT]),
    ready: true,
    reconnecting: false,
    now: NOW,
    page: "list",
    room: null,
    send: () => send,
    noticeOf: () => null,
    ...handlers,
    ...patch,
  };
}

const button = (name: string) => screen.getByRole("button", { name });
const region = (name: string) => screen.getByRole("region", { name });

beforeEach(() => {
  resetCompose();
  vi.mocked(copyText).mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe("MobileAssistants", () => {
  it("says what is wrong instead of an empty list", () => {
    const view = render(<MobileAssistants {...props({ snapshot: null, ready: false })} />);
    expect(screen.getByRole("dialog", { name: "비서" })).toBeInTheDocument();
    expect(screen.getByText("불러오는 중")).toBeInTheDocument();
    expect(button("우편 쓰기")).toBeDisabled();

    for (const [state, reason] of [
      ["off", "PC 설정에서 비서 우편함이 꺼져 있습니다."],
      ["missing", "우편함을 연결하면 보입니다."],
    ] as const) {
      view.rerender(<MobileAssistants {...props({ snapshot: snapshot([], { state, writable: false }) })} />);
      expect(screen.getByText(reason)).toBeInTheDocument();
      expect(screen.queryByText("아직 보낸 일이 없습니다.")).toBeNull();
      expect(button("우편 쓰기")).toBeDisabled();
    }

    view.rerender(<MobileAssistants {...props({ snapshot: snapshot([SENT], { writable: false, broken: 2 }) })} />);
    expect(screen.getByText("비서들의 우편함이 아닌 것 같습니다")).toBeInTheDocument();
    expect(screen.getByText("읽지 못한 파일 2개")).toBeInTheDocument();
    expect(within(region("보낸 일")).getByText("논문 초안")).toBeInTheDocument();
    expect(button("우편 쓰기")).toBeDisabled();

    // The last list stays while the PC is away, and a letter can still be drafted.
    view.rerender(<MobileAssistants {...props({ ready: false, reconnecting: true })} />);
    expect(screen.getByText("PC와 다시 연결하는 중")).toBeInTheDocument();
    expect(within(region("보낸 일")).getByText("논문 초안")).toBeInTheDocument();
    expect(button("우편 쓰기")).toBeEnabled();
  });

  it("holds the send button until this connection has brought a writable list", () => {
    editDraft({ to: ["duet"], title: "제목", message: "할 말" });
    const view = render(<MobileAssistants {...props({ page: "compose" })} />);
    expect(button("우편 넣기")).toBeEnabled();

    for (const blocked of [
      { reconnecting: true, ready: false },
      { ready: false },
      { snapshot: null, ready: false },
      { snapshot: snapshot([], { state: "off", writable: false }) },
      { snapshot: snapshot([], { state: "missing", writable: false }) },
      { snapshot: snapshot([SENT], { writable: false }) },
    ] satisfies Partial<Props>[]) {
      view.rerender(<MobileAssistants {...props({ page: "compose", ...blocked })} />);
      expect(button("우편 넣기")).toBeDisabled();
      expect(screen.getByRole("textbox", { name: "할 말" })).toHaveValue("할 말");
    }
    expect(screen.getByText("비서들의 우편함이 아닌 것 같습니다")).toBeInTheDocument();
  });

  it("shows the latest eight mails of everyone", () => {
    const mails = Array.from({ length: 10 }, (_, index) =>
      mail(`topic-${index}`, {
        title: `일감 ${index}`,
        from: index % 2 ? "muse" : "pickle",
        to: index % 2 ? "duet" : "dots",
        updatedAt: `2026-12-15T0${index}:00:00.000Z`,
      }),
    );
    render(<MobileAssistants {...props({ snapshot: snapshot(mails) })} />);
    const rows = within(region("오간 일감")).getAllByRole("button");
    expect(rows.map((row) => /일감 \d/.exec(row.textContent ?? "")?.[0])).toEqual(
      [9, 8, 7, 6, 5, 4, 3, 2].map((index) => `일감 ${index}`),
    );
    expect(within(region("보낸 일")).getByText("아직 보낸 일이 없습니다.")).toBeInTheDocument();
  });

  it("keeps my archived mail of the past weeks to the sent list", () => {
    const old = {
      ...SENT,
      file: "2026-11-26-jinmin-to-duet-old.md",
      taskId: "20261126-100000-duet",
      title: "지난달 부탁",
      archived: true,
      status: "completed" as const,
    };
    render(<MobileAssistants {...props({ snapshot: snapshot([old]) })} />);
    expect(within(region("보낸 일")).getByText("지난달 부탁")).toBeInTheDocument();
    expect(within(region("오간 일감")).getByText("아직 오간 일감이 없습니다.")).toBeInTheDocument();
  });

  it("copies the note without marking the mail", async () => {
    render(<MobileAssistants {...props()} />);
    fireEvent.click(within(region("보낸 일")).getByRole("button", { name: /논문 초안/ }));
    expect(screen.getByText("깨워야 읽습니다")).toBeInTheDocument();
    await act(async () => fireEvent.click(button("문구 복사")));
    expect(copyText).toHaveBeenCalledWith(replyDraft(SENT, "우편함의 이 우편을 읽고 진행해 주세요."));
    expect(screen.getByText("문구를 복사했습니다. 대화창에 붙여 넣어 보내면 됩니다.")).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
  });

  it("says so when the note could not be copied", async () => {
    vi.mocked(copyText).mockReturnValue(false);
    render(<MobileAssistants {...props()} />);
    fireEvent.click(within(region("보낸 일")).getByRole("button", { name: /논문 초안/ }));
    await act(async () => fireEvent.click(button("문구 복사")));
    expect(screen.getByRole("alert")).toHaveTextContent("문구를 복사하지 못했습니다.");
    expect(screen.queryByText(/문구를 복사했습니다/)).toBeNull();
  });

  function openFirstMail(view: ReturnType<typeof render>, patch: Partial<Props> = {}) {
    fireEvent.click(within(region("오간 일감")).getAllByRole("button")[0]!);
    expect(handlers.onOpenMail).toHaveBeenCalledTimes(1);
    view.rerender(<MobileAssistants {...props({ ...patch, page: "mail" })} />);
  }

  it("reads a mail without approval or reply controls", () => {
    const view = render(<MobileAssistants {...props()} />);
    openFirstMail(view);
    expect(screen.getByText("논문 초안")).toBeInTheDocument();
    expect(screen.getByText("서론을 봐 주세요.")).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((item) => item.getAttribute("aria-label"))).toEqual(["뒤로"]);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(button("뒤로"));
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps the mail being read when it leaves the list", () => {
    const view = render(<MobileAssistants {...props()} />);
    openFirstMail(view);

    // 비서가 고친 우편은 새 내용으로 바뀐다.
    const edited = { ...SENT, sections: [{ heading: "요청 사항", body: "본론도 봐 주세요." }] };
    view.rerender(<MobileAssistants {...props({ page: "mail", snapshot: snapshot([edited]) })} />);
    expect(screen.getByText("본론도 봐 주세요.")).toBeInTheDocument();

    for (const gone of [snapshot([]), snapshot([], { state: "off", writable: false })]) {
      view.rerender(<MobileAssistants {...props({ page: "mail", snapshot: gone })} />);
      expect(screen.getByText("논문 초안")).toBeInTheDocument();
      expect(screen.getByText("본론도 봐 주세요.")).toBeInTheDocument();
    }
  });

  it("moves focus to the back button on every page", () => {
    const view = render(<MobileAssistants {...props()} />);
    expect(button("뒤로")).toHaveFocus();
    button("우편 쓰기").focus();
    view.rerender(<MobileAssistants {...props({ page: "compose" })} />);
    expect(button("뒤로")).toHaveFocus();
    screen.getByRole("textbox", { name: "제목" }).focus();
    view.rerender(<MobileAssistants {...props()} />);
    expect(button("뒤로")).toHaveFocus();
  });

  it("puts nothing in without a tap on the button", async () => {
    send.mockResolvedValue({ group: "20261216-160000", results: [{ to: "duet", file: "a.md", error: null }] });
    editDraft({ to: ["duet"], title: "제목", message: "할 말" });
    render(<MobileAssistants {...props({ page: "compose" })} />);
    const title = screen.getByRole("textbox", { name: "제목" });
    fireEvent.keyDown(title, { key: "Enter" });
    fireEvent.keyPress(title, { key: "Enter", charCode: 13 });
    fireEvent.keyUp(title, { key: "Enter" });
    expect(title.closest("form")).toBeNull();
    expect(send).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(button("우편 넣기")));
    expect(send).toHaveBeenCalledTimes(1);
    // 들어간 뒤에는 방금 보낸 일이 있는 목록으로 돌아간다.
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
  });

  it("does not move a reader who left the letter before it went in", async () => {
    let arrive!: (outcome: SendMailOutcome) => void;
    send.mockReturnValue(new Promise<SendMailOutcome>((resolve) => (arrive = resolve)));
    editDraft({ to: ["duet"], title: "제목", message: "할 말" });
    const view = render(<MobileAssistants {...props({ page: "compose" })} />);
    fireEvent.click(button("우편 넣기"));
    view.rerender(<MobileAssistants {...props()} />);
    await act(async () => arrive({ group: "20261216-160000", results: [{ to: "duet", file: "a.md", error: null }] }));
    expect(handlers.onBack).not.toHaveBeenCalled();
  });

  it("returns to the same place in the list after reading", () => {
    const view = render(<MobileAssistants {...props()} />);
    const body = region("보낸 일").parentElement!;
    body.scrollTop = 300;
    openFirstMail(view);
    expect(body.scrollTop).toBe(0);
    view.rerender(<MobileAssistants {...props()} />);
    expect(body.scrollTop).toBe(300);
    // 우편을 쓰고 돌아오면 방금 보낸 일이 있는 맨 위를 보인다.
    view.rerender(<MobileAssistants {...props({ page: "compose" })} />);
    view.rerender(<MobileAssistants {...props()} />);
    expect(body.scrollTop).toBe(0);
  });
});

describe("MobileAssistants rooms", () => {
  const thread = () => screen.getByRole("log", { name: "논문 초안 대화" });
  const inRoom = (patch: Partial<Props> = {}) => props({ snapshot: snapshot([SENT, ANSWER]), page: "room", room: ROOM, ...patch });
  /** jsdom은 높이를 모르므로 스크롤 상자의 크기를 정해 준다. */
  function sized(body: Element, scrollHeight: number): HTMLElement {
    Object.defineProperty(body, "scrollHeight", { configurable: true, value: scrollHeight });
    Object.defineProperty(body, "clientHeight", { configurable: true, value: 400 });
    return body as HTMLElement;
  }

  it("lists the rooms above what I sent and what went around", () => {
    render(<MobileAssistants {...props()} />);
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["단톡방", "보낸 일", "오간 일감"]);
    fireEvent.click(within(region("단톡방")).getByRole("button", { name: /논문 초안/ }));
    expect(handlers.onOpenRoom).toHaveBeenCalledExactlyOnceWith(ROOM);
  });

  it("shows eight rooms first and never a dot", () => {
    const mails = Array.from({ length: 9 }, (_, index) => {
      const taskId = `20261216-15000${index}-duet`;
      return mail(taskId, { from: "jinmin", to: "duet", taskId, title: `방 ${index}`, sentAt: `2026-12-16T06:00:0${index}.000Z` });
    });
    const view = render(<MobileAssistants {...props({ snapshot: snapshot([...mails, SENT, ANSWER]) })} />);
    const rooms = () => within(region("단톡방")).getAllByRole("button", { name: /방 \d|논문 초안/ });
    expect(rooms()).toHaveLength(8);
    fireEvent.click(within(region("단톡방")).getByRole("button", { name: /더 보기/ }));
    expect(rooms()).toHaveLength(10);
    expect(view.container.querySelector(".orchestra-room-dot")).toBeNull();
  });

  it("says how a room begins when there is none", () => {
    render(<MobileAssistants {...props({ snapshot: snapshot([]) })} />);
    expect(within(region("단톡방")).getByText("아직 방이 없습니다. 우편을 쓰면 방이 생깁니다.")).toBeInTheDocument();
  });

  it("reads a room and goes on in it", async () => {
    send.mockResolvedValue({ group: "20261216-160000", results: [{ to: "duet", file: "b.md", error: null }] });
    const sendIn = vi.fn(() => send);
    render(<MobileAssistants {...inRoom({ send: sendIn })} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("논문 초안");
    expect(within(thread()).getByText("서론을 고쳤습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "제목" })).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "할 말" }), { target: { value: "2절도 봐 주세요." } });
    await act(async () => fireEvent.click(button("우편 넣기")));
    expect(sendIn).toHaveBeenCalledWith(ROOM);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ to: ["duet"], title: "논문 초안", message: "2절도 봐 주세요.", room: ROOM }),
    );
    // 보낸 뒤에도 방에 남는다.
    expect(handlers.onBack).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "할 말" })).toHaveValue("");
  });

  it("warns and holds the send button in the room too", () => {
    editDraft({ message: "2절도 봐 주세요." }, ROOM);
    const noticeOf = (key: string) => (key === ROOM ? "들어갔는지 모릅니다." : null);
    const view = render(<MobileAssistants {...inRoom({ noticeOf })} />);
    expect(screen.getByText("들어갔는지 모릅니다.")).toBeInTheDocument();
    view.rerender(<MobileAssistants {...inRoom({ ready: false, reconnecting: true })} />);
    expect(screen.getByText("PC와 다시 연결하는 중")).toBeInTheDocument();
    expect(button("우편 넣기")).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "할 말" })).toHaveValue("2절도 봐 주세요.");
  });

  it("says where to read the bodies that stayed on the PC", () => {
    const sections = [{ heading: "본문", body: "본문은 PC에서 볼 수 있습니다." }];
    render(<MobileAssistants {...inRoom({ snapshot: snapshot([{ ...SENT, sections }, { ...ANSWER, sections }]) })} />);
    const bubbles = within(thread()).getAllByRole("article");
    expect(bubbles).toHaveLength(2);
    for (const bubble of bubbles) expect(bubble).toHaveTextContent("본문은 PC에서 볼 수 있습니다.");
  });

  it("keeps the words written for a room that is gone", () => {
    editDraft({ message: "쓰던 글" }, ROOM);
    const view = render(<MobileAssistants {...inRoom({ snapshot: snapshot([]) })} />);
    expect(screen.getByText("이 방의 우편이 더는 보이지 않습니다.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "할 말" })).toHaveValue("쓰던 글");
    expect(button("우편 넣기")).toBeDisabled();
    view.rerender(<MobileAssistants {...inRoom({ snapshot: null, ready: false })} />);
    expect(screen.getByText("불러오는 중")).toBeInTheDocument();
    expect(screen.queryByText("이 방의 우편이 더는 보이지 않습니다.")).toBeNull();
  });

  it("opens a room at its end and returns to the same place on every page", () => {
    const view = render(<MobileAssistants {...props()} />);
    const body = sized(region("보낸 일").parentElement!, 900);
    body.scrollTop = 120;
    fireEvent.click(within(region("단톡방")).getByRole("button", { name: /논문 초안/ }));
    view.rerender(<MobileAssistants {...inRoom()} />);
    expect(body.scrollTop).toBe(900);

    body.scrollTop = 200;
    fireEvent.click(within(thread()).getAllByRole("button", { name: "우편 열기" })[0]!);
    expect(handlers.onOpenMail).toHaveBeenCalledTimes(1);
    view.rerender(<MobileAssistants {...inRoom({ page: "mail" })} />);
    expect(body.scrollTop).toBe(0);
    view.rerender(<MobileAssistants {...inRoom()} />);
    expect(body.scrollTop).toBe(200);
    view.rerender(<MobileAssistants {...props()} />);
    expect(body.scrollTop).toBe(120);
  });

  it("follows a new answer only from the end of the room", () => {
    const view = render(<MobileAssistants {...inRoom({ snapshot: snapshot([SENT]) })} />);
    const body = sized(view.container.querySelector(".ma-body")!, 900);
    body.scrollTop = 500;
    fireEvent.scroll(body);
    sized(body, 1100);
    view.rerender(<MobileAssistants {...inRoom()} />);
    expect(body.scrollTop).toBe(1100);

    body.scrollTop = 100;
    fireEvent.scroll(body);
    const another = { ...ANSWER, file: "답2.md", taskId: "20261216-155000-duet", sentAt: "2026-12-16T06:50:00.000Z" };
    view.rerender(<MobileAssistants {...inRoom({ snapshot: snapshot([SENT, ANSWER, another]) })} />);
    expect(body.scrollTop).toBe(100);
  });
});

describe("MobileAssistants on a view-only device", () => {
  it("reads mail but offers no way to write it", () => {
    const view = render(<MobileAssistants {...props({ readOnly: true })} />);
    expect(screen.queryByRole("button", { name: "우편 쓰기" })).toBeNull();
    expect(region("보낸 일")).toBeInTheDocument();
    // 쓰는 중에 권한이 바뀌었다.
    view.rerender(<MobileAssistants {...props({ readOnly: true, page: "compose" })} />);
    expect(screen.getByText("보기 전용 기기라 우편을 쓸 수 없습니다")).toBeInTheDocument();
  });
});
