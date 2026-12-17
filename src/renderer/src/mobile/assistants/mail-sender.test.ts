import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendMailInput, SendMailOutcome } from "@shared/assistant-compose";
import type { RemoteSendResult } from "@shared/remote-assistant-types";
import { applyFailure, draftInput, editDraft, NEW_ROOM, resetCompose, sendDraft } from "../../orchestra/compose-store";
import { fakeClient } from "../core/test-fakes";
import {
  EARLIER_FAILED,
  EARLIER_OK,
  EARLIER_PART,
  inputKey,
  LOST,
  LOST_EDITED,
  MailSender,
  NOT_SENT,
  noticeFor,
  UNKNOWN,
} from "./mail-sender";

const DONE: SendMailOutcome = { group: "app-20261217-0900", results: [{ to: "duet", file: "a.md", error: null }] };
const PART: SendMailOutcome = {
  group: "app-20261217-0900",
  results: [
    { to: "duet", file: "a.md", error: null },
    { to: "dots", file: "b.md", error: "failed" },
  ],
};
const NONE: SendMailOutcome = { group: "app-20261217-0900", results: [{ to: "duet", file: "a.md", error: "failed" }] };

interface SentRequest {
  type: "assistants-send";
  requestId: string;
  run: string;
  mail: SendMailInput;
}

let sender: MailSender | null = null;

function setup() {
  const fake = fakeClient();
  const onLateSent = vi.fn();
  const made = new MailSender(fake.client, { onLateSent });
  made.run = "run-1";
  sender = made;
  const requests = () => fake.sentOf("assistants-send") as unknown as SentRequest[];
  const answer = (requestId: string, result: RemoteSendResult) => fake.deliver({ type: "assistants-sent", requestId, result });
  return { ...fake, sender: made, onLateSent, requests, answer };
}

/** 쓴 글을 넣고, 답을 받지 못한 채 연결이 끊겼다가 다시 붙은 상태. */
async function loseOne() {
  const phone = setup();
  const sending = sendDraft(phone.sender.send());
  phone.changeState("reconnecting");
  expect(await sending).toBe(false);
  phone.changeState("open");
  return phone;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetCompose();
  editDraft({ to: ["duet"], title: "초안", message: "읽어 줘" });
});

afterEach(() => {
  sender?.dispose();
  sender = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MailSender", () => {
  it("resolves with the answer to its own request", async () => {
    const { sender, requests, answer } = setup();
    const first = sender.send()(draftInput());
    expect(requests()).toEqual([{ type: "assistants-send", requestId: requests()[0].requestId, run: "run-1", mail: draftInput() }]);
    answer("another-request", { ok: true, outcome: PART });
    answer(requests()[0].requestId, { ok: true, outcome: DONE });
    await expect(first).resolves.toEqual(DONE);
    expect(sender.getState()).toEqual({ lost: null, earlier: null });
  });

  it("gives up after 20 seconds and reuses the number for the same mail", async () => {
    const { sender, requests, answer } = setup();
    const first = sender.send()(draftInput());
    const settled = vi.fn();
    first.catch(settled);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(first).rejects.toThrow(LOST);

    const second = sender.send()(draftInput());
    expect(requests()).toHaveLength(2);
    expect(requests()[1]).toEqual(requests()[0]);
    answer(requests()[1].requestId, { ok: true, outcome: DONE });
    await expect(second).resolves.toEqual(DONE);
    expect(sender.getState().lost).toBeNull();
  });

  it("gives up at once when the connection drops", async () => {
    const { sender, changeState } = setup();
    const first = sender.send()(draftInput());
    changeState("reconnecting");
    await expect(first).rejects.toThrow(LOST);
  });

  it("reuses the first run even when a new one is known", async () => {
    const { sender, requests } = await loseOne();
    sender.run = "run-2";
    void sender.send()(draftInput()).catch(() => undefined);
    expect(requests()[1]).toEqual(requests()[0]);
    expect(requests()[1].run).toBe("run-1");
  });

  it("uses a new number once the mail was edited", async () => {
    const { sender, requests } = await loseOne();
    sender.run = "run-2";
    editDraft({ message: "다시 읽어 줘" });
    void sender.send()(draftInput()).catch(() => undefined);
    expect(requests()[1].requestId).not.toBe(requests()[0].requestId);
    expect(requests()[1].run).toBe("run-2");
    expect(sender.getState()).toEqual({ lost: null, earlier: null });
  });

  it("uses a new number after a definite answer", async () => {
    const { sender, requests, answer } = setup();
    const first = sender.send()(draftInput());
    answer(requests()[0].requestId, { ok: false, message: "우편함이 연결되지 않았습니다." });
    await expect(first).rejects.toThrow("우편함이 연결되지 않았습니다.");
    void sender.send()(draftInput()).catch(() => undefined);
    expect(requests()[1].requestId).not.toBe(requests()[0].requestId);
  });

  it("keeps the warning while the mail is being edited", async () => {
    const { sender } = await loseOne();
    const sameKey = inputKey(draftInput());
    editDraft({ message: "다시 읽어 줘" });
    expect(noticeFor(sender.getState(), sameKey)).toBe(LOST);
    expect(noticeFor(sender.getState(), inputKey(draftInput()))).toBe(LOST_EDITED);
  });

  it("applies a late answer to an unchanged mail", async () => {
    const { sender, requests, answer, onLateSent } = await loseOne();
    answer(requests()[0].requestId, { ok: true, outcome: DONE });
    expect(draftInput()).toEqual({ to: [], title: "", message: "", urgent: false });
    expect(onLateSent).toHaveBeenCalledTimes(1);
    expect(noticeFor(sender.getState(), inputKey(draftInput()))).toBeNull();
  });

  it("keeps the mail when a late answer says only some got it", async () => {
    const { sender, requests, answer, onLateSent } = await loseOne();
    answer(requests()[0].requestId, { ok: true, outcome: PART });
    expect(draftInput()).toMatchObject({ to: ["dots"], message: "읽어 줘", group: PART.group });
    expect(onLateSent).not.toHaveBeenCalled();
    expect(sender.getState()).toEqual({ lost: null, earlier: null });
  });

  it.each([
    ["all", { ok: true, outcome: DONE }, EARLIER_OK],
    ["some", { ok: true, outcome: PART }, EARLIER_PART],
    ["none", { ok: true, outcome: NONE }, EARLIER_FAILED],
    ["a refusal", { ok: false, message: "우편함이 연결되지 않았습니다." }, EARLIER_FAILED],
  ] as Array<[string, RemoteSendResult, string]>)("keeps an edited mail and reports the late answer: %s", async (_name, result, notice) => {
    const { sender, requests, answer, onLateSent } = await loseOne();
    editDraft({ message: "다시 읽어 줘" });
    const written = draftInput();
    answer(requests()[0].requestId, result);
    expect(draftInput()).toEqual(written);
    expect(onLateSent).not.toHaveBeenCalled();
    expect(noticeFor(sender.getState(), inputKey(written))).toBe(notice);
  });

  it("does not call an earlier mail failed when the PC forgot it", async () => {
    const { sender, requests, answer } = await loseOne();
    sender.run = "run-2";
    editDraft({ message: "다시 읽어 줘" });
    answer(requests()[0].requestId, { ok: false, message: "PC 앱이 다시 시작됐습니다." });
    expect(sender.getState().earlier).toBe("PC 앱이 다시 시작됐습니다.");
  });

  it("says nothing was sent when the client refuses the message", async () => {
    const { sender, send } = setup();
    send.mockReturnValue(false);
    await expect(sender.send()(draftInput())).rejects.toThrow(NOT_SENT);
    expect(sender.getState().lost).toBeNull();
  });

  it("says nothing was sent before the first list arrives", async () => {
    const { sender, requests } = setup();
    sender.run = null;
    await expect(sender.send()(draftInput())).rejects.toThrow(NOT_SENT);
    expect(requests()).toHaveLength(0);
  });

  it("keeps the warning when a retry could not leave the phone", async () => {
    const { sender, send } = await loseOne();
    const { lost } = sender.getState();
    send.mockReturnValue(false);
    await expect(sender.send()(draftInput())).rejects.toThrow(NOT_SENT);
    expect(sender.getState().lost).toEqual(lost);
    editDraft({ message: "다시 읽어 줘" });
    await expect(sender.send()(draftInput())).rejects.toThrow(NOT_SENT);
    expect(sender.getState().lost).toEqual(lost);
  });

  it("frees a running send when it is disposed", async () => {
    const { sender } = setup();
    const sending = sendDraft(sender.send());
    sender.dispose();
    expect(await sending).toBe(false);
    // sending이 true로 남았으면 다음 넣기가 시작되지 않는다.
    const next = vi.fn(() => Promise.reject(new Error("다음")));
    await sendDraft(next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it.each(["unauthorized", "incompatible"] as const)("does not promise a safe retry when the connection ends for good: %s", async (state) => {
    const { sender, changeState } = setup();
    const first = sender.send()(draftInput());
    changeState(state);
    await expect(first).rejects.toThrow(UNKNOWN);
    expect(sender.getState().lost).toBeNull();
  });

  it("makes numbers without randomUUID", () => {
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) });
    const { sender, requests } = setup();
    void sender.send()(draftInput()).catch(() => undefined);
    expect(requests()[0].requestId).toMatch(/^[\w-]{8,64}$/);
  });

  it("tells its listeners when the warning changes", async () => {
    const { sender, requests, answer } = await loseOne();
    const listener = vi.fn();
    const off = sender.subscribe(listener);
    answer(requests()[0].requestId, { ok: true, outcome: DONE });
    expect(listener).toHaveBeenCalled();
    off();
  });
});

// 화면의 오류 문구는 compose-store에 있다.
describe("MailSender and the written mail", () => {
  it("does not promise a safe retry after it is disposed", async () => {
    const { sender } = await loseOne();
    const seen = await errorAfter(() => sender.dispose());
    expect(seen).toBe(UNKNOWN);
  });

  it("leaves an edited mail alone when it is disposed", async () => {
    const { sender } = await loseOne();
    editDraft({ message: "다시 읽어 줘" });
    const seen = await errorAfter(() => sender.dispose());
    expect(seen).toBeNull();
  });

  it("shows why a late answer refused an unchanged mail", async () => {
    const { requests, answer } = await loseOne();
    const seen = await errorAfter(() => answer(requests()[0].requestId, { ok: false, message: "우편함이 연결되지 않았습니다." }));
    expect(seen).toBe("우편함이 연결되지 않았습니다.");
  });
});

describe("MailSender across rooms", () => {
  const A = "20261215-090000";
  const B = "20261216-100000";
  const noticeIn = (phone: { sender: MailSender }, key: string) => noticeFor(phone.sender.getState(key), inputKey(draftInput(key)));

  /** A에서 응답을 잃고, B에서 새로 보낸 상태. */
  async function loseInA() {
    const phone = setup();
    for (const key of [A, B]) editDraft({ to: ["duet"], title: "논문", message: "이어서" }, key);
    const first = sendDraft(phone.sender.send(A), A);
    phone.changeState("reconnecting");
    expect(await first).toBe(false);
    phone.changeState("open");
    const second = sendDraft(phone.sender.send(B), B);
    return { ...phone, second };
  }

  it("reuses the lost number only in its own room", async () => {
    const phone = await loseInA();
    expect(phone.requests()[1].requestId).not.toBe(phone.requests()[0].requestId);
    phone.answer(phone.requests()[1].requestId, { ok: true, outcome: DONE });
    expect(await phone.second).toBe(true);
    void phone.sender.send(A)(draftInput(A)).catch(() => undefined);
    expect(phone.requests()[2].requestId).toBe(phone.requests()[0].requestId);
  });

  it("never takes the same words in another room for the same mail", () => {
    for (const key of [A, B]) editDraft({ to: ["duet"], title: "논문", message: "이어서" }, key);
    expect(inputKey(draftInput(A))).not.toBe(inputKey(draftInput(B)));
  });

  it("warns only in the room that lost its mail", async () => {
    const phone = await loseInA();
    expect(noticeIn(phone, A)).toBe(LOST);
    expect(noticeIn(phone, B)).toBeNull();
    expect(noticeIn(phone, NEW_ROOM)).toBeNull();
  });

  it("keeps another room's send running when a late answer arrives", async () => {
    const phone = await loseInA();
    phone.answer(phone.requests()[0].requestId, { ok: true, outcome: DONE });
    expect(phone.onLateSent).toHaveBeenCalledExactlyOnceWith(A);
    expect(draftInput(A).message).toBe("");
    expect(draftInput(B).message).toBe("이어서");
    expect(await sendDraft(phone.sender.send(NEW_ROOM))).toBe(false);
    expect(phone.requests()).toHaveLength(2);
    phone.answer(phone.requests()[1].requestId, { ok: true, outcome: DONE });
    expect(await phone.second).toBe(true);
  });

  it("loses the running send in its own room too", async () => {
    const phone = await loseInA();
    phone.changeState("reconnecting");
    expect(await phone.second).toBe(false);
    expect(noticeIn(phone, A)).toBe(LOST);
    expect(noticeIn(phone, B)).toBe(LOST);
  });

  it("takes back the promise in every room when it is disposed", async () => {
    const phone = await loseInA();
    expect(await errorAfter(() => phone.sender.dispose(), A)).toBe(UNKNOWN);
    expect(await phone.second).toBe(false);
    expect(noticeIn(phone, A)).toBeNull();
  });
});

async function errorAfter(action: () => void, key = NEW_ROOM): Promise<string | null> {
  const { renderHook, act } = await import("@testing-library/react");
  const { useCompose } = await import("../../orchestra/compose-store");
  const view = renderHook(() => useCompose(key));
  act(action);
  const { error } = view.result.current;
  view.unmount();
  act(() => applyFailure("", key));
  return error;
}
