import { useCallback, useEffect, useRef, useState } from "react";
import { draftInput, type SendMail, useCompose } from "../../orchestra/compose-store";
import type { RemoteClient } from "../remote-client";
import { inputKey, MailSender, NOT_SENT, noticeFor, NOTHING_LOST } from "./mail-sender";

/** 폰의 우편 넣기. run은 지금 연결에서 받은 목록의 값이고, 아직 못 받았으면 null이다. */
export function useMailSender(
  client: RemoteClient,
  run: string | null,
  onLateSent: () => void,
): { send: SendMail; notice: string | null } {
  const sender = useRef<MailSender | null>(null);
  const [state, setState] = useState(NOTHING_LOST);
  const lateSent = useRef(onLateSent);
  lateSent.current = onLateSent;

  useEffect(() => {
    const next = new MailSender(client, { onLateSent: () => lateSent.current() });
    sender.current = next;
    const off = next.subscribe(() => setState(next.getState()));
    return () => {
      sender.current = null;
      next.dispose();
      off();
    };
  }, [client]);

  useEffect(() => {
    if (sender.current) sender.current.run = run;
  }, [client, run]);

  const send = useCallback<SendMail>(
    (input) => sender.current?.send(input) ?? Promise.reject(new Error(NOT_SENT)),
    [],
  );

  // 글이 바뀌면 안내도 바뀐다.
  useCompose();
  return { send, notice: noticeFor(state, inputKey(draftInput())) };
}
