import { useEffect, useRef, useState } from "react";
import type { RemoteFlowSignal, RemoteFlowSnapshot } from "@shared/remote-flow-types";
import type { RemoteClient } from "../remote-client";

/**
 * 흐름 보기가 열려 있는 동안 호스트의 흐름을 구독한다. 다시 붙으면(호스트가 구독을 잊었다) 다시 구독하고,
 * 닫히면 해지한다 — 보기를 닫아 둔 동안 호스트는 흐름을 만들지 않는다.
 */
export function useRemoteFlow(client: RemoteClient, onSignal: (signal: RemoteFlowSignal) => void): RemoteFlowSnapshot | null {
  const [flow, setFlow] = useState<RemoteFlowSnapshot | null>(null);
  const signalRef = useRef(onSignal);
  signalRef.current = onSignal;

  useEffect(() => {
    const subscribe = () => client.send({ type: "flow-subscribe" });
    const offState = client.onState((state) => {
      if (state === "open") subscribe();
    });
    const offMessage = client.onMessage((message) => {
      if (message.type === "flow") setFlow(message.flow);
      else if (message.type === "flow-signal") for (const signal of message.signals) signalRef.current(signal);
    });
    if (client.state() === "open") subscribe();
    return () => {
      offState();
      offMessage();
      client.send({ type: "flow-unsubscribe" });
    };
  }, [client]);

  return flow;
}
