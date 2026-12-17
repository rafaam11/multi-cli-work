import { useCallback, useEffect, useRef, useState } from "react";
import { draftInput, NEW_ROOM, type DraftKey, type SendMail, useCompose } from "../../orchestra/compose-store";
import type { RemoteClient } from "../remote-client";
import { inputKey, MailSender, NOT_SENT, noticeFor, NOTHING_LOST, type MailSenderStates } from "./mail-sender";

const NO_STATES: MailSenderStates = {};

/** 폰의 우편 넣기. run은 지금 연결에서 받은 목록의 값이고, 아직 못 받았으면 null이다. */
export function useMailSender(
  client: RemoteClient,
  run: string | null,
  onLateSent: (key: DraftKey) => void,
): { send(key?: DraftKey): SendMail; noticeOf(key: DraftKey): string | null } {
  const sender = useRef<MailSender | null>(null);
  const [states, setStates] = useState(NO_STATES);
  const lateSent = useRef(onLateSent);
  lateSent.current = onLateSent;

  useEffect(() => {
    const next = new MailSender(client, { onLateSent: (key) => lateSent.current(key) });
    sender.current = next;
    const off = next.subscribe(() => setStates(next.getStates()));
    return () => {
      sender.current = null;
      next.dispose();
      off();
    };
  }, [client]);

  useEffect(() => {
    if (sender.current) sender.current.run = run;
  }, [client, run]);

  const send = useCallback(
    (key: DraftKey = NEW_ROOM): SendMail =>
      (input) =>
        sender.current?.send(key)(input) ?? Promise.reject(new Error(NOT_SENT)),
    [],
  );

  // 글이 바뀌면 안내도 바뀐다. 어느 방의 글이 바뀌어도 다시 그린다.
  useCompose();
  return { send, noticeOf: (key) => noticeFor(states[key] ?? NOTHING_LOST, inputKey(draftInput(key))) };
}
