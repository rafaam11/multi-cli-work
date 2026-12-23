import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTROL_REFUSED, isControlRefusal, type SessionController } from "../../shared/session-control";
import { SessionControl } from "./session-control";

const local = { kind: "local" } as const;
const phone = { kind: "remote", deviceId: "phone" } as const;

let control: SessionControl;
let changes: Array<[string, SessionController | null]>;

beforeEach(() => {
  vi.useFakeTimers();
  control = new SessionControl();
  changes = [];
  control.onChange((sessionId, holder) => changes.push([sessionId, holder]));
});

afterEach(() => {
  control.dispose();
  vi.useRealTimers();
});

describe("사람의 제어권", () => {
  it("먼저 입력한 사람이 갖고 다른 사람의 입력은 막는다", () => {
    expect(control.input("s", phone)).toBe(true);
    expect(control.input("s", local)).toBe(false);
    expect(control.holder("s")).toEqual(phone);
  });

  it("다른 원격 기기도 서로 다른 사람으로 본다", () => {
    control.input("s", phone);
    expect(control.input("s", { kind: "remote", deviceId: "laptop" })).toBe(false);
  });

  it("동시에 가져오면 마지막 한 명만 갖는다", () => {
    control.claim("s", local);
    control.claim("s", phone);
    expect(control.input("s", local)).toBe(false);
    expect(control.input("s", phone)).toBe(true);
  });

  it("마지막 입력에서 5분 뒤에 풀린다", () => {
    control.input("s", phone);
    vi.advanceTimersByTime(299_999);
    control.input("s", phone);
    vi.advanceTimersByTime(299_999);
    expect(control.holder("s")).toEqual(phone);
    vi.advanceTimersByTime(1);
    expect(control.holder("s")).toBeNull();
    expect(changes.at(-1)).toEqual(["s", null]);
  });

  it("가져온 사람의 시간은 가져온 때부터 새로 센다", () => {
    control.input("s", phone);
    vi.advanceTimersByTime(200_000);
    control.claim("s", local);
    vi.advanceTimersByTime(299_999);
    expect(control.holder("s")).toEqual(local);
  });

  it("중지 권한 확인은 제어권을 얻지 않는다", () => {
    expect(control.allows("s", local)).toBe(true);
    expect(control.holder("s")).toBeNull();
    control.claim("s", phone);
    expect(control.allows("s", local)).toBe(false);
    expect(control.allows("s", phone)).toBe(true);
  });

  it("같은 사람이 계속 입력해도 알림은 한 번이다", () => {
    control.input("s", local);
    control.input("s", local);
    control.claim("s", local);
    expect(changes).toEqual([["s", local]]);
  });

  it("기기 해제는 그 기기의 세션만 푼다", () => {
    control.claim("a", phone);
    control.claim("b", local);
    control.releaseDevice("phone");
    expect(control.entries()).toEqual([["b", local]]);
  });

  it("구독을 끊으면 더 알리지 않는다", () => {
    const listener = vi.fn();
    control.onChange(listener)();
    control.claim("s", local);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("비서의 제어권", () => {
  it("사람이 가져간 뒤에는 5분이 지나도 비서가 다시 들어오지 못한다", () => {
    expect(control.assign("s", "job")).toBe(true);
    expect(control.input("s", local)).toBe(false);
    control.claim("s", local);
    vi.advanceTimersByTime(300_000);
    expect(control.holder("s")).toBeNull();
    expect(control.assistantMayWrite("s", "job")).toBe(false);
    expect(control.assign("s", "job")).toBe(false);
    expect(control.handBack("s", local)).toBe(true);
    expect(control.assistantMayWrite("s", "job")).toBe(true);
  });

  it("5분이 지나도 유지된다", () => {
    control.assign("s", "job");
    vi.advanceTimersByTime(600_000);
    expect(control.assistantMayWrite("s", "job")).toBe(true);
    expect(control.assistantMayWrite("s", "other")).toBe(false);
  });

  it("사람이나 다른 작업이 제어 중이면 맡지 못한다", () => {
    control.claim("s", local);
    expect(control.assign("s", "job")).toBe(false);
    control.assign("t", "job");
    expect(control.assign("t", "other")).toBe(false);
  });

  it("다른 사람이 제어 중이면 돌려줄 수 없다", () => {
    control.assign("s", "job");
    control.claim("s", phone);
    expect(control.handBack("s", local)).toBe(false);
    expect(control.holder("s")).toEqual(phone);
  });

  it("가져온 적이 없으면 돌려줄 것이 없다", () => {
    control.claim("s", local);
    expect(control.handBack("s", local)).toBe(false);
    expect(control.holder("s")).toEqual(local);
  });

  it("돌려준 뒤에는 사람의 옛 타이머가 비서를 풀지 않는다", () => {
    control.assign("s", "job");
    control.claim("s", local);
    control.handBack("s", local);
    vi.advanceTimersByTime(300_000);
    expect(control.assistantMayWrite("s", "job")).toBe(true);
  });
});

it("끝난 세션은 사람의 제어권을 풀고, 지운 세션은 비서 기록까지 지운다", () => {
  control.assign("s", "job");
  control.claim("s", local);
  control.exited("s");
  expect(control.holder("s")).toBeNull();
  expect(control.assign("s", "job")).toBe(false);
  control.forget("s");
  expect(control.assign("s", "job2")).toBe(true);
});

it("끝난 세션이라도 비서가 갖고 있으면 그대로 둔다", () => {
  control.assign("s", "job");
  control.exited("s");
  expect(control.holder("s")).toEqual({ kind: "assistant", jobId: "job" });
});

it("Electron이 앞에 붙인 문구가 있어도 제어권 거절을 알아본다", () => {
  expect(isControlRefusal(new Error(`Error invoking remote method 'terminals:write': Error: ${CONTROL_REFUSED}`))).toBe(true);
  expect(isControlRefusal(CONTROL_REFUSED)).toBe(true);
  expect(isControlRefusal(new Error("세션을 찾을 수 없습니다"))).toBe(false);
});
