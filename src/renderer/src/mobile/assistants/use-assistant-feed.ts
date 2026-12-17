import { useEffect, useState } from "react";
import type { RemoteAssistantSnapshot } from "@shared/remote-assistant-types";
import type { RemoteClient } from "../remote-client";

/**
 * 비서 보기가 열려 있는 동안 호스트의 우편함 목록을 구독한다. 다시 붙으면 다시 구독하고, 닫히면 해지한다.
 * 끊겨도 마지막 목록은 남긴다. ready는 연결이 열려 있고 그 연결에서 목록을 받았다는 뜻이다.
 */
export function useAssistantFeed(
  client: RemoteClient,
  active: boolean,
): { snapshot: RemoteAssistantSnapshot | null; ready: boolean } {
  const [snapshot, setSnapshot] = useState<RemoteAssistantSnapshot | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!active) return;
    const subscribe = () => client.send({ type: "assistants-subscribe" });
    const offState = client.onState((state) => {
      setReady(false);
      if (state === "open") subscribe();
    });
    const offMessage = client.onMessage((message) => {
      if (message.type !== "assistants") return;
      setSnapshot(message.assistants);
      setReady(true);
    });
    if (client.state() === "open") subscribe();
    return () => {
      offState();
      offMessage();
      client.send({ type: "assistants-unsubscribe" });
      setReady(false);
    };
  }, [client, active]);

  return { snapshot, ready };
}
