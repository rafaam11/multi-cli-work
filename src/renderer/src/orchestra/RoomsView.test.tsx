// @vitest-environment jsdom
import type { SendMailInput, SendMailOutcome } from "@shared/assistant-compose";
import {
  EMPTY_ASSISTANT_SNAPSHOT,
  type AssistantId,
  type AssistantMail,
  type AssistantReplyLinks,
  type AssistantSnapshot,
} from "@shared/assistant-types";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editDraft, resetCompose } from "./compose-store";
import { mail, ready } from "./mail-fixture";
import { openRoom, resetOpenRoom } from "./room-selection";
import { RoomsView } from "./RoomsView";
import { HANDLED_KEY, resetHandledMails } from "./use-attention";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const G1 = "20261215-090000";
const G2 = "20261215-100000";
const G3 = "20261215-113000";
const LINKS: AssistantReplyLinks = { pickle: null, muse: null, duet: null, dots: null };

const send = vi.fn<(input: SendMailInput) => Promise<SendMailOutcome>>();
const chooseFolder = vi.fn<() => Promise<unknown>>();
const onOpenMail = vi.fn<(mail: AssistantMail) => void>();

class FakeObserver {
  static all: FakeObserver[] = [];
  readonly targets = new Set<Element>();
  readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeObserver.all.push(this);
  }

  observe(target: Element): void {
    this.targets.add(target);
  }

  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  disconnect(): void {
    this.targets.clear();
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

function mine(
  group: string,
  to: AssistantId,
  message: string,
  first: string | null = null,
  patch: Partial<AssistantMail> = {},
): AssistantMail {
  return mail(`${group}-${to}`, {
    from: "jinmin",
    to,
    taskId: `${group}-${to}`,
    parentTask: first === null ? null : `${first}-${to}`,
    title: "학회 발표 준비",
    sentAt: `2026-12-15T${group.slice(9, 11)}:${group.slice(11, 13)}:00.000Z`,
    sections: [
      { heading: "업무 목적", body: "학회 발표 준비" },
      { heading: "요청 사항", body: message },
    ],
    ...patch,
  });
}

function answer(
  from: AssistantId,
  parentTask: string,
  hour: number,
  patch: Partial<AssistantMail> = {},
): AssistantMail {
  return mail(`답-${from}-${hour}`, {
    from,
    to: "jinmin",
    parentTask,
    status: "completed",
    sentAt: `2026-12-15T${String(hour).padStart(2, "0")}:00:00.000Z`,
    sections: [{ heading: "현재까지 확인한 내용", body: `${from}의 답` }],
    ...patch,
  });
}

const view = (snapshot: AssistantSnapshot) => (
  <RoomsView snapshot={snapshot} links={LINKS} onOpenMail={onOpenMail} />
);

const list = () => within(screen.getByRole("navigation", { name: "방" }));
const words = () => screen.getByRole("textbox", { name: "할 말" });

const press = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

/** Tells the bubble's own observer how much of it is on the screen. */
function show(name: RegExp, ratio = 1, height = 100): void {
  const target = screen.getByRole("article", { name });
  const entry = {
    target,
    isIntersecting: ratio > 0,
    intersectionRatio: ratio,
    intersectionRect: { height },
  } as unknown as IntersectionObserverEntry;
  act(() => {
    for (const observer of FakeObserver.all) {
      if (observer.targets.has(target)) {
        observer.callback([entry], observer as unknown as IntersectionObserver);
      }
    }
  });
}

const focus = (value: boolean) => vi.spyOn(document, "hasFocus").mockReturnValue(value);

/** Two rooms: the talk (an answer is in, one is still out) and the older quote for equipment. */
const TALK = [
  mine(G2, "duet", "발표 흐름을 잡아 줘"),
  mine(G2, "dots", "발표 흐름을 잡아 줘"),
  answer("duet", `${G2}-duet`, 11),
];
const QUOTE = [mine(G1, "dots", "견적을 모아 줘", null, { title: "장비 견적", status: "completed" })];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  Object.defineProperty(window, "multiCliWork", {
    configurable: true,
    value: {
      assistants: { send, open: vi.fn(async () => undefined), chooseFolder },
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
  FakeObserver.all = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  localStorage.clear();
  resetHandledMails();
  resetCompose();
  resetOpenRoom();
});

describe("the list of rooms", () => {
  it("shows how many answers are in and when the room last moved", () => {
    render(view(ready([...QUOTE, ...TALK])));

    const rows = list().getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("학회 발표 준비");
    expect(rows[0]).toHaveTextContent("답 1/2");
    expect(rows[0]).toHaveTextContent("1시간 전");
    expect(rows[1]).toHaveTextContent("장비 견적");
    expect(rows[1]).toHaveTextContent("답 0/1");
  });

  it("marks only the rooms that have something for me to look at", () => {
    render(
      view(
        ready([
          ...QUOTE,
          mine(G2, "dots", "발표 흐름을 잡아 줘", null, { status: "completed" }),
          answer("dots", `${G2}-dots`, 11),
        ]),
      ),
    );

    const [talk, quote] = list().getAllByRole("listitem");
    expect(within(talk!).getByRole("img", { name: "볼 것이 있음" })).toBeInTheDocument();
    expect(within(quote!).queryByRole("img", { name: "볼 것이 있음" })).toBeNull();
  });

  it("opens the latest room first and the one I press after that", async () => {
    render(view(ready([...QUOTE, ...TALK])));
    expect(screen.getByRole("log", { name: "학회 발표 준비 대화" })).toBeInTheDocument();

    await press(/장비 견적/);

    expect(screen.getByRole("log", { name: "장비 견적 대화" })).toBeInTheDocument();
    expect(list().getByRole("button", { name: /장비 견적/ })).toHaveAttribute("aria-current", "true");
  });

  it("keeps the room I am reading when an answer lifts another one above it", () => {
    const { rerender } = render(view(ready([...QUOTE, ...TALK])));

    rerender(view(ready([...QUOTE, ...TALK, answer("dots", `${G1}-dots`, 12)])));

    expect(list().getAllByRole("listitem")[0]).toHaveTextContent("장비 견적");
    expect(screen.getByRole("log", { name: "학회 발표 준비 대화" })).toBeInTheDocument();
  });

  it("offers the new room form when there is no room yet", () => {
    render(view(ready([])));

    expect(list().getByText("아직 방이 없습니다. 새 방에서 첫 우편을 넣으세요.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "제목" })).toBeInTheDocument();
    expect(words()).toBeInTheDocument();
  });
});

describe("going on in a room", () => {
  it("picks the assistants of my last words and asks for no title", () => {
    render(
      view(
        ready([
          ...TALK,
          mine(G3, "duet", "첫 장만 다시", G2),
        ]),
      ),
    );

    expect(screen.getByRole("checkbox", { name: /Claude Duet/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /GPT DOTS/ })).not.toBeChecked();
    expect(screen.queryByRole("textbox", { name: "제목" })).toBeNull();
  });

  it("says that a newcomer does not know the talk so far", () => {
    render(view(ready(TALK)));
    expect(screen.queryByText(/앞 대화를 모릅니다/)).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: /Meta Muse/ }));

    expect(
      screen.getByText("Meta Muse는 이 방의 앞 대화를 모릅니다. 필요한 내용을 함께 적으세요."),
    ).toBeInTheDocument();
  });

  it("names every newcomer in one sentence", () => {
    render(view(ready(TALK)));

    fireEvent.click(screen.getByRole("checkbox", { name: /Meta Muse/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /피클/ }));

    expect(screen.getByText(/^Meta Muse, 피클은 이 방의 앞 대화를 모릅니다/)).toBeInTheDocument();
  });

  it("sends my words with the number and the title of the room", async () => {
    send.mockResolvedValueOnce({
      group: G3,
      results: [
        { to: "duet", file: "a.md", error: null },
        { to: "dots", file: "b.md", error: null },
      ],
    });
    render(view(ready(TALK)));

    fireEvent.change(words(), { target: { value: "첫 장만 다시" } });
    await press("우편 넣기");

    expect(send).toHaveBeenCalledTimes(1);
    const input = send.mock.calls[0]![0];
    expect(input).toMatchObject({ room: G2, title: "학회 발표 준비", message: "첫 장만 다시", urgent: false });
    expect([...input.to].sort()).toEqual(["dots", "duet"]);
    expect(words()).toHaveValue("");
    expect(screen.getByRole("log", { name: "학회 발표 준비 대화" })).toBeInTheDocument();
  });

  it("keeps what I was writing in each room", async () => {
    render(view(ready([...QUOTE, ...TALK])));
    fireEvent.change(words(), { target: { value: "첫 장만 다시" } });

    await press(/장비 견적/);
    expect(words()).toHaveValue("");
    await press(/학회 발표 준비/);

    expect(words()).toHaveValue("첫 장만 다시");
  });

  it("does not write to a mailbox without the relay rules", () => {
    render(view(ready(TALK, { writable: false })));

    expect(screen.getByRole("log", { name: "학회 발표 준비 대화" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "우편 넣기" })).toBeDisabled();
    expect(screen.getByText(/비서들의 우편함이 아닌 것 같습니다/)).toBeInTheDocument();
  });

  it("keeps my words when every mail of the room is gone", () => {
    const { rerender } = render(view(ready([...QUOTE, ...TALK])));
    fireEvent.change(words(), { target: { value: "첫 장만 다시" } });

    rerender(view(ready(QUOTE)));

    expect(screen.getByText("이 방의 우편이 더는 보이지 않습니다.")).toBeInTheDocument();
    expect(words()).toHaveValue("첫 장만 다시");
    expect(screen.getByRole("button", { name: "우편 넣기" })).toBeDisabled();
  });
});

describe("starting a new room", () => {
  const draft = { to: ["duet" as const], title: "장비 견적", message: "견적을 모아 줘" };

  it("shares what I was writing in the assistants view", async () => {
    act(() => editDraft({ message: "쓰던 글" }));
    render(view(ready(TALK)));

    await press("새 방");

    expect(words()).toHaveValue("쓰던 글");
    expect(screen.getByRole("textbox", { name: "제목" })).toBeInTheDocument();
  });

  it("opens the room once every mail is in, and waits for the list to catch up", async () => {
    send.mockResolvedValueOnce({ group: G3, results: [{ to: "duet", file: "a.md", error: null }] });
    const { rerender } = render(view(ready(TALK)));
    await press("새 방");
    act(() => editDraft(draft));

    await press("우편 넣기");
    expect(screen.getByText("불러오는 중")).toBeInTheDocument();

    rerender(view(ready([...TALK, mine(G3, "duet", "견적을 모아 줘", null, { title: "장비 견적" })])));
    expect(screen.getByRole("log", { name: "장비 견적 대화" })).toBeInTheDocument();
  });

  it("stays on the form when some mails did not go in", async () => {
    send.mockResolvedValueOnce({
      group: G3,
      results: [
        { to: "duet", file: "a.md", error: null },
        { to: "dots", file: null, error: "failed" },
      ],
    });
    render(view(ready(TALK)));
    await press("새 방");
    act(() => editDraft({ ...draft, to: ["duet", "dots"] }));

    await press("우편 넣기");

    expect(screen.getByRole("textbox", { name: "제목" })).toHaveValue("장비 견적");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /GPT DOTS/ })).toBeChecked();
  });

  it("does not pull me out of the room I moved to while it was sending", async () => {
    let finish: (outcome: SendMailOutcome) => void = () => undefined;
    send.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(view(ready(TALK)));
    await press("새 방");
    act(() => editDraft(draft));
    await press("우편 넣기");
    await press(/학회 발표 준비/);

    await act(async () => finish({ group: G3, results: [{ to: "duet", file: "a.md", error: null }] }));

    expect(screen.getByRole("log", { name: "학회 발표 준비 대화" })).toBeInTheDocument();
  });

  it("says it is loading when another view opens a room that is not in the list yet", () => {
    openRoom(G3);
    render(view(ready(TALK)));

    expect(screen.getByText("불러오는 중")).toBeInTheDocument();
    expect(screen.queryByText("이 방의 우편이 더는 보이지 않습니다.")).toBeNull();
  });
});

describe("what I have seen", () => {
  const answered = [
    mine(G2, "dots", "발표 흐름을 잡아 줘", null, { status: "completed" }),
    answer("dots", `${G2}-dots`, 11),
  ];
  const dot = () => list().queryByRole("img", { name: "볼 것이 있음" });

  it("takes an answer off my list once its bubble is on the screen", () => {
    focus(true);
    render(view(ready(answered)));
    expect(dot()).toBeInTheDocument();

    show(/GPT DOTS의 답/);

    expect(dot()).toBeNull();
    expect(localStorage.getItem(HANDLED_KEY)).toContain("seen");
  });

  it("waits until the window comes to the front", () => {
    const front = focus(false);
    render(view(ready(answered)));
    show(/GPT DOTS의 답/);
    expect(dot()).toBeInTheDocument();

    front.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(dot()).toBeNull();
  });

  it("leaves an answer that is outside the screen", () => {
    focus(true);
    render(view(ready(answered)));

    show(/GPT DOTS의 답/, 0, 0);

    expect(dot()).toBeInTheDocument();
  });

  it("leaves an answer that says the work is blocked", () => {
    focus(true);
    render(view(ready([answered[0]!, answer("dots", `${G2}-dots`, 11, { status: "blocked" })])));

    show(/GPT DOTS의 답/);

    expect(dot()).toBeInTheDocument();
    expect(localStorage.getItem(HANDLED_KEY) ?? "").not.toContain("seen");
  });

  it("opens the mail itself from the bubble", async () => {
    render(view(ready(answered)));

    const bubble = screen.getByRole("article", { name: /GPT DOTS의 답/ });
    fireEvent.click(within(bubble).getByRole("button", { name: "우편 열기" }));

    expect(onOpenMail).toHaveBeenCalledWith(answered[1]);
  });
});

describe("without a mailbox", () => {
  it("waits for the first reading", () => {
    render(view(EMPTY_ASSISTANT_SNAPSHOT));

    expect(screen.getByText("불러오는 중")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("offers to choose the folder", async () => {
    chooseFolder.mockResolvedValueOnce(null);
    render(view({ ...EMPTY_ASSISTANT_SNAPSHOT, checkedAt: NOW.toISOString() }));

    expect(screen.getByText("우편함을 연결하면 보입니다.")).toBeInTheDocument();
    await press("폴더 고르기");

    expect(chooseFolder).toHaveBeenCalledTimes(1);
  });
});
