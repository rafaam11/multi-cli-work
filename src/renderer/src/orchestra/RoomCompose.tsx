import { COMPOSE_ORDER } from "@shared/assistant-compose";
import type { Room } from "@shared/assistant-rooms";
import { ASSISTANTS, type AssistantId } from "@shared/assistant-types";
import { useLayoutEffect } from "react";
import { ComposeActions, ComposeFields } from "./ComposeForm";
import { startRoomDraft, useCompose, type SendMail } from "./compose-store";

interface RoomComposeProps {
  room: Room;
  writable: boolean;
  send: SendMail;
  /** 글 자체와 상관없이 넣을 수 없거나 확인할 일. */
  notice?: string | null;
}

/** 이름의 소리 끝에 맞는 "은"이나 "는". */
const TOPIC: Record<AssistantId, string> = { duet: "은", dots: "는", muse: "는", pickle: "은" };

function newcomerNote(room: Room, to: readonly AssistantId[]): string | null {
  const newcomers = COMPOSE_ORDER.filter((id) => to.includes(id) && !room.assistants.includes(id));
  const last = newcomers.at(-1);
  if (last === undefined) return null;
  const names = newcomers.map((id) => ASSISTANTS[id].name).join(", ");
  return `${names}${TOPIC[last]} 이 방의 앞 대화를 모릅니다. 필요한 내용을 함께 적으세요.`;
}

/** 방에서 이어 말하는 칸. 직전에 말한 비서들이 골라져 있고, 제목은 방의 것을 쓴다. PC와 폰이 같이 쓴다. */
export function RoomCompose({ room, writable, send, notice }: RoomComposeProps) {
  const { id, lastTo, title } = room;
  useLayoutEffect(() => startRoomDraft(id, { to: lastTo, title }), [id, lastTo, title]);
  const note = newcomerNote(room, useCompose(id).draft.to);
  return (
    <div className="orchestra-room-compose">
      <ComposeFields draftKey={id} />
      {note ? <p className="orchestra-reply-note">{note}</p> : null}
      <ComposeActions draftKey={id} writable={writable} send={send} notice={notice} onSent={() => undefined} />
    </div>
  );
}
