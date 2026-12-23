import { sameController, type SessionControlView, type SessionController } from "../../shared/session-control";
import { UNKNOWN_DEVICE_NAME } from "../remote/size-owner-events";
import type { SessionControl } from "./session-control";

type DeviceName = (deviceId: string) => Promise<string | null>;

/** 제어권자를 화면용으로. 기기에는 이름을 붙인다. */
export async function viewOfControl(
  sessionId: string,
  holder: SessionController | null,
  deviceName: DeviceName,
): Promise<SessionControlView> {
  if (holder?.kind !== "remote") return { sessionId, holder };
  const name = (await deviceName(holder.deviceId).catch(() => null)) ?? UNKNOWN_DEVICE_NAME;
  return { sessionId, holder: { ...holder, name } };
}

/** 제어권이 바뀔 때마다 화면에 알린다. 이름을 찾는 사이 또 바뀌었으면 늦은 소식은 버린다. */
export function watchControl(options: {
  control: Pick<SessionControl, "holder" | "onChange">;
  deviceName: DeviceName;
  send(view: SessionControlView): void;
}): () => void {
  return options.control.onChange((sessionId, holder) => {
    void viewOfControl(sessionId, holder, options.deviceName).then((view) => {
      if (sameController(options.control.holder(sessionId), holder)) options.send(view);
    });
  });
}
