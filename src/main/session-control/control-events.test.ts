// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import { viewOfControl, watchControl } from "./control-events";
import { SessionControl } from "./session-control";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const phone = { kind: "remote", deviceId: "phone" } as const;

describe("viewOfControl", () => {
  it("names the device and leaves the other holders as they are", async () => {
    const deviceName = async (id: string) => (id === "phone" ? "내 폰" : null);
    expect(await viewOfControl("s", phone, deviceName)).toEqual({
      sessionId: "s",
      holder: { kind: "remote", deviceId: "phone", name: "내 폰" },
    });
    expect(await viewOfControl("s", { kind: "local" }, deviceName)).toEqual({ sessionId: "s", holder: { kind: "local" } });
    expect(await viewOfControl("s", { kind: "assistant", jobId: "j" }, deviceName)).toEqual({
      sessionId: "s",
      holder: { kind: "assistant", jobId: "j" },
    });
    expect(await viewOfControl("s", null, deviceName)).toEqual({ sessionId: "s", holder: null });
  });

  it("names a device it cannot find generically", async () => {
    const holder = { kind: "remote", deviceId: "phone", name: "다른 기기" };
    expect(await viewOfControl("s", phone, async () => null)).toEqual({ sessionId: "s", holder });
    expect(await viewOfControl("s", phone, async () => Promise.reject(new Error("read failed")))).toEqual({ sessionId: "s", holder });
  });
});

describe("watchControl", () => {
  let control: SessionControl;
  afterEach(() => control.dispose());

  it("sends each change and stops when unsubscribed", async () => {
    control = new SessionControl();
    const send = vi.fn();
    const stop = watchControl({ control, deviceName: async () => "내 폰", send });
    control.input("s", phone);
    await flush();
    control.forget("s");
    await flush();
    expect(send.mock.calls).toEqual([
      [{ sessionId: "s", holder: { kind: "remote", deviceId: "phone", name: "내 폰" } }],
      [{ sessionId: "s", holder: null }],
    ]);
    stop();
    control.input("s", { kind: "local" });
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("drops a device's news when control moved on while its name was being looked up", async () => {
    control = new SessionControl();
    const send = vi.fn();
    let resolveName!: (name: string) => void;
    watchControl({ control, deviceName: () => new Promise((resolve) => { resolveName = resolve; }), send });
    control.input("s", phone);
    control.claim("s", { kind: "local" });
    await flush();
    resolveName("내 폰");
    await flush();
    expect(send.mock.calls).toEqual([[{ sessionId: "s", holder: { kind: "local" } }]]);
  });
});
