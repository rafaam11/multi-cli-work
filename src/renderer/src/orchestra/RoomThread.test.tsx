// @vitest-environment jsdom
import { SHARED_NOTE } from "@shared/assistant-compose";
import { roomsOf } from "@shared/assistant-rooms";
import type { AssistantId, AssistantMail, AssistantReplyLinks } from "@shared/assistant-types";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mail } from "./mail-fixture";
import { RoomThread } from "./RoomThread";

const NOW = new Date("2026-12-15T12:00:00.000Z").getTime();
const G1 = "20261215-090000";
const G2 = "20261215-100000";
const LINKS: AssistantReplyLinks = { pickle: null, muse: "https://muse.test", duet: null, dots: null };

const onCopy = vi.fn<(mail: AssistantMail, text: string, link: string | null) => Promise<void>>();
const onOpenMail = vi.fn<(mail: AssistantMail) => void>();
const onSeen = vi.fn<(mail: AssistantMail) => void>();

/** 내가 보낸 우편. first가 있으면 그 방에서 이어 말한 것이다. */
const mine = (group: string, to: AssistantId, message: string, first?: string, patch: Partial<AssistantMail> = {}) =>
  mail(`${group}-${to}`, {
    from: "jinmin",
    to,
    taskId: `${group}-${to}`,
    parentTask: first ? `${first}-${to}` : null,
    title: "학회 발표 준비",
    sentAt: `2026-12-15T${group.slice(9, 11)}:00:00.000Z`,
    sections: [
      { heading: "업무 목적", body: "학회 발표 준비" },
      { heading: "요청 사항", body: message },
    ],
    ...patch,
  });

const answer = (from: AssistantId, parentTask: string, hour: number, patch: Partial<AssistantMail> = {}) =>
  mail(`답-${from}-${hour}`, {
    from,
    to: "jinmin",
    parentTask,
    status: "completed",
    sentAt: `2026-12-15T${String(hour).padStart(2, "0")}:00:00.000Z`,
    sections: [{ heading: "현재까지 확인한 내용", body: `${from}의 답` }],
    ...patch,
  });

function thread(mails: AssistantMail[], patch: Partial<Parameters<typeof RoomThread>[0]> = {}) {
  const props = { now: NOW, links: LINKS, onCopy, onOpenMail, onSeen, justSent: null };
  const view = (next: AssistantMail[]) => <RoomThread room={roomsOf(next)[0]} {...props} {...patch} />;
  const result = render(view(mails));
  return { ...result, update: (next: AssistantMail[]) => result.rerender(view(next)) };
}

const bubbles = () => screen.getAllByRole("article").map((one) => one.getAttribute("aria-label"));
const bubble = (name: RegExp) => within(screen.getByRole("article", { name }));

/** jsdom에는 IntersectionObserver가 없다. 보이게 한 말풍선만 보였다고 알린다. */
class FakeObserver {
  static all: FakeObserver[] = [];
  targets: Element[] = [];
  constructor(readonly report: (entries: Partial<IntersectionObserverEntry>[]) => void) {
    FakeObserver.all.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  disconnect() {
    this.targets = [];
  }
}

const show = (name: RegExp, ratio = 1, height = 100) => {
  const target = screen.getByRole("article", { name });
  act(() => {
    for (const one of FakeObserver.all.filter(({ targets }) => targets.includes(target))) {
      one.report([{ target, isIntersecting: ratio > 0, intersectionRatio: ratio, intersectionRect: { height } as DOMRectReadOnly }]);
    }
  });
};

const focus = (value: boolean) => vi.spyOn(document, "hasFocus").mockReturnValue(value);

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  onCopy.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  FakeObserver.all = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("말풍선", () => {
  it("puts an answer after what I said and quotes its first line", () => {
    thread([mine(G1, "duet", "발표 흐름을 잡아 줘\n세 쪽으로"), answer("duet", `${G1}-duet`, 11)]);

    expect(bubbles()).toEqual(["나", "Claude Duet의 답"]);
    expect(bubble(/나/).getByText(/발표 흐름을 잡아 줘/).textContent).toBe("발표 흐름을 잡아 줘\n세 쪽으로");
    expect(bubble(/Duet/).getByText("발표 흐름을 잡아 줘")).toBeTruthy();
    expect(bubble(/Duet/).getByText("duet의 답")).toBeTruthy();
  });

  it("marks what I said as a shared minutes", () => {
    const shared = { heading: "현재까지 확인한 내용", body: `${SHARED_NOTE} 다른 비서와 주고받은 우편도 아래에 있다.` };
    const later = mine(G2, "duet", "둘 다 읽고 정리해 줘", G1, {
      sections: [{ heading: "요청 사항", body: "둘 다 읽고 정리해 줘" }, shared],
    });
    thread([mine(G1, "duet", "발표 흐름을 잡아 줘"), later]);
    const [first, second] = screen.getAllByRole("article", { name: "나" });
    expect(within(first).queryByText("공유")).not.toBeInTheDocument();
    expect(within(second).getByText("공유")).toBeInTheDocument();
  });

  it("says when an answer does not tell what it answers", () => {
    thread([
      mine(G1, "duet", "발표 흐름을 잡아 줘"),
      mine(G2, "muse", "그림을 골라 줘", G1),
      answer("muse", `${G1}-muse`, 11),
    ]);

    expect(bubble(/Muse/).getByText("어느 말의 답인지 적혀 있지 않습니다.")).toBeTruthy();
  });

  it("says when the words it answers are too old to show", () => {
    thread([mine(G2, "duet", "두 번째 말", G1), answer("duet", `${G1}-duet`, 11)]);

    expect(screen.getByText("앞부분은 30일이 지나 보이지 않습니다.")).toBeTruthy();
    expect(bubble(/Duet/).getByText("지금은 보이지 않는 말의 답입니다.")).toBeTruthy();
  });

  it("shows only the day when the time is unknown", () => {
    thread([
      mine(G1, "duet", "발표 흐름을 잡아 줘"),
      answer("duet", `${G1}-duet`, 0, { sentAt: new Date(2026, 11, 15).toISOString(), sentAtExact: false }),
    ]);

    expect(bubble(/Duet/).getByText("12월 15일")).toBeTruthy();
  });

  it("draws markup in an answer as plain text", () => {
    const body = "<img src=x onerror=alert(1)> **굵게**";
    const { container } = thread([
      mine(G1, "duet", "발표 흐름을 잡아 줘"),
      answer("duet", `${G1}-duet`, 11, { sections: [{ heading: "요청 사항", body }] }),
    ]);

    expect(screen.getByText(body)).toBeTruthy();
    expect(container.querySelector("img[src=x]")).toBeNull();
  });

  it("opens the mail of an answer", () => {
    const reply = answer("duet", `${G1}-duet`, 11);
    thread([mine(G1, "duet", "발표 흐름을 잡아 줘"), reply]);

    fireEvent.click(bubble(/Duet/).getByRole("button", { name: "우편 열기" }));

    expect(onOpenMail).toHaveBeenCalledWith(reply);
  });

  it("leaves approval to the chat window and marks what is stuck", () => {
    thread([
      mine(G1, "duet", "발표 흐름을 잡아 줘"),
      mine(G1, "dots", "발표 흐름을 잡아 줘"),
      answer("duet", `${G1}-duet`, 11, { status: "review" }),
      answer("dots", `${G1}-dots`, 11, { status: "blocked" }),
    ]);

    expect(bubble(/Duet/).getByText("승인은 대화창에서")).toBeTruthy();
    expect(bubble(/DOTS/).getByText("막힘")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /승인/ })).toBeNull();
  });
});

describe("긴 답", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `${index + 1}번째 줄`).join("\n");
  const reply = (sections: AssistantMail["sections"]) =>
    thread([mine(G1, "duet", "발표 흐름을 잡아 줘"), answer("duet", `${G1}-duet`, 11, { sections })]);

  it("folds after twelve lines", () => {
    reply([{ heading: "요청 사항", body: lines(13) }]);

    expect(screen.queryByText(/13번째 줄/)).toBeNull();
    expect(screen.getByText(/12번째 줄/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "더 보기" }));

    expect(screen.getByText(/13번째 줄/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "접기" }));
    expect(screen.queryByText(/13번째 줄/)).toBeNull();
  });

  it("keeps twelve lines whole", () => {
    reply([{ heading: "요청 사항", body: lines(12) }]);

    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
  });

  it("folds one very long paragraph too", () => {
    reply([{ heading: "요청 사항", body: `${"가".repeat(3_000)}끝` }]);

    expect(screen.queryByText(/끝$/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
    expect(screen.getByText(/끝$/)).toBeTruthy();
  });

  const FORM = [
    "업무 목적",
    "요청 사항",
    "현재까지 확인한 내용",
    "완료 조건",
    "관련 자료 및 근거 링크",
    "사용자 승인 필요 여부",
    "결과 기록 위치",
  ];
  const headings = () => screen.getAllByRole("term").map((one) => one.textContent);

  it("starts with what the assistant wrote and unfolds the whole form", () => {
    reply(FORM.map((heading) => ({ heading, body: `${heading}의 글` })));

    expect(headings()).toEqual(["요청 사항", "현재까지 확인한 내용"]);
    fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
    expect(headings()).toEqual(FORM);
  });

  it("shows an answer that has only form parts from the start", () => {
    reply([
      { heading: "업무 목적", body: "목적" },
      { heading: "완료 조건", body: "조건" },
    ]);

    expect(headings()).toEqual(["업무 목적", "완료 조건"]);
    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
  });

  it("says where to read an answer without a body", () => {
    reply([]);

    expect(bubble(/Duet/).getByText("본문이 없습니다. 우편에서 확인하세요.")).toBeTruthy();
  });
});

describe("비서별 상태", () => {
  it("offers the wake-up words only on the latest mail", async () => {
    const latest = mine(G2, "muse", "그 첫 장만 다시", G1);
    thread([mine(G1, "muse", "발표 흐름을 잡아 줘"), mine(G1, "duet", "발표 흐름을 잡아 줘"), latest]);

    const [first, second] = screen.getAllByRole("article");
    expect(within(first).getByText("이어 말함")).toBeTruthy();
    expect(within(within(first).getByRole("group", { name: "Meta Muse" })).queryByRole("button")).toBeNull();
    expect(within(first).getByText("깨워야 읽습니다")).toBeTruthy();
    expect(within(first).getByRole("button", { name: "문구 복사" })).toBeTruthy();
    expect(within(second).getByText("정해진 때 스스로 읽습니다")).toBeTruthy();

    fireEvent.click(within(second).getByRole("button", { name: "문구 복사하고 열기" }));

    await waitFor(() => expect(within(second).getByRole("status").textContent).toContain("문구를 복사했습니다"));
    expect(onCopy).toHaveBeenCalledWith(latest, "우편함의 이 우편을 읽고 진행해 주세요.", "https://muse.test");
  });

  it("says that an answered mail is answered", () => {
    thread([mine(G1, "duet", "발표 흐름을 잡아 줘"), answer("duet", `${G1}-duet`, 11)]);

    expect(bubble(/나/).getByText("답 옴")).toBeTruthy();
    expect(bubble(/나/).queryByRole("button")).toBeNull();
  });

  it("tells that what I just said is in the folder", () => {
    thread([mine(G1, "duet", "발표 흐름을 잡아 줘"), mine(G2, "duet", "다시", G1)], { justSent: G2 });

    const [first, second] = screen.getAllByRole("article");
    expect(within(first).queryByRole("status")).toBeNull();
    expect(within(second).getByRole("status").textContent).toBe(
      "우편함 폴더에 넣었습니다. Drive 동기화 뒤 비서가 읽을 수 있습니다.",
    );
  });
});

describe("본 답", () => {
  const reply = answer("duet", `${G1}-duet`, 11);
  const said = mine(G1, "duet", "발표 흐름을 잡아 줘");

  it("reports an answer once when it is on screen and the window is in front", () => {
    focus(true);
    thread([said, reply]);
    expect(onSeen).not.toHaveBeenCalled();

    show(/Duet/);
    show(/Duet/);

    expect(onSeen).toHaveBeenCalledTimes(1);
    expect(onSeen).toHaveBeenCalledWith(reply);
  });

  it("waits until the window comes to the front", () => {
    const inFront = focus(false);
    thread([said, reply]);
    show(/Duet/);
    expect(onSeen).not.toHaveBeenCalled();

    inFront.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("focus")));

    expect(onSeen).toHaveBeenCalledTimes(1);
  });

  it("does not count an answer that left the screen before the window came back", () => {
    const inFront = focus(false);
    thread([said, reply]);
    show(/Duet/);
    show(/Duet/, 0, 0);
    inFront.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("focus")));

    expect(onSeen).not.toHaveBeenCalled();
  });

  it("does not count an answer that only peeks in", () => {
    focus(true);
    thread([said, reply]);
    show(/Duet/, 0.1, 12);

    expect(onSeen).not.toHaveBeenCalled();
  });

  it("reports again when the assistant rewrites the answer on screen", () => {
    focus(true);
    const view = thread([said, reply]);
    show(/Duet/);

    view.update([said, { ...reply, updatedAt: "2026-12-15T11:30:00.000Z" }]);
    show(/Duet/);

    expect(onSeen).toHaveBeenCalledTimes(2);
  });

  it("does not watch when nobody asks", () => {
    thread([said, reply], { onSeen: undefined });

    expect(FakeObserver.all).toEqual([]);
  });
});

describe("따라 내려가기", () => {
  /** jsdom은 높이를 재지 않으므로 대화 칸의 높이를 정해 준다. */
  const sizes = (scrollHeight: number) => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(scrollHeight);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
  };
  const said = mine(G1, "duet", "발표 흐름을 잡아 줘");
  const log = () => screen.getByRole("log");

  it("opens at the bottom and follows a new answer from there", () => {
    sizes(1_000);
    const view = thread([said]);
    expect(log().scrollTop).toBe(1_000);

    sizes(1_400);
    view.update([said, answer("duet", `${G1}-duet`, 11)]);
    expect(log().scrollTop).toBe(1_400);
  });

  it("stays where I was reading", () => {
    sizes(1_000);
    const view = thread([said]);
    log().scrollTop = 100;
    fireEvent.scroll(log());

    sizes(1_400);
    view.update([said, answer("duet", `${G1}-duet`, 11)]);

    expect(log().scrollTop).toBe(100);
  });
});
