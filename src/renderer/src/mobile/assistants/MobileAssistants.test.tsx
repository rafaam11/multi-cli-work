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

const handlers = { send: vi.fn(), onCompose: vi.fn(), onOpenMail: vi.fn(), onBack: vi.fn() };

function props(patch: Partial<Props> = {}): Props {
  return { snapshot: snapshot([SENT]), ready: true, reconnecting: false, now: NOW, page: "list", notice: null, ...handlers, ...patch };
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
    handlers.send.mockResolvedValue({ group: "20261216-160000", results: [{ to: "duet", file: "a.md", error: null }] });
    editDraft({ to: ["duet"], title: "제목", message: "할 말" });
    render(<MobileAssistants {...props({ page: "compose" })} />);
    const title = screen.getByRole("textbox", { name: "제목" });
    fireEvent.keyDown(title, { key: "Enter" });
    fireEvent.keyPress(title, { key: "Enter", charCode: 13 });
    fireEvent.keyUp(title, { key: "Enter" });
    expect(title.closest("form")).toBeNull();
    expect(handlers.send).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(button("우편 넣기")));
    expect(handlers.send).toHaveBeenCalledTimes(1);
    // 들어간 뒤에는 방금 보낸 일이 있는 목록으로 돌아간다.
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
  });

  it("does not move a reader who left the letter before it went in", async () => {
    let arrive!: (outcome: SendMailOutcome) => void;
    handlers.send.mockReturnValue(new Promise<SendMailOutcome>((resolve) => (arrive = resolve)));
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
