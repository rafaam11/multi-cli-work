import type { RefObject } from "react";
import type { Room } from "@shared/assistant-rooms";
import { ASSISTANTS, type AssistantMail, type AssistantReplyLinks } from "@shared/assistant-types";
import { ComposeActions, ComposeFields } from "../../orchestra/ComposeForm";
import { useCompose, type SendMail } from "../../orchestra/compose-store";
import { RoomCompose } from "../../orchestra/RoomCompose";
import { RoomThread } from "../../orchestra/RoomThread";

interface MobileRoomProps {
  id: string;
  /** 지금 목록에 없으면 null. */
  room: Room | null;
  now: number;
  links: AssistantReplyLinks;
  /** 지금 넣을 수 없는 까닭. 없으면 null. */
  status: string | null;
  writable: boolean;
  send: SendMail;
  notice: string | null;
  /** 대화와 쓰는 칸을 함께 담아 스크롤하는 상자. */
  scroller: RefObject<HTMLElement>;
  onCopy(mail: AssistantMail, text: string): Promise<void>;
  onOpenMail(mail: AssistantMail): void;
}

/** 폰의 방 한 쪽. 대화 아래에 이어 말하는 칸이 붙고, 목록에서 사라진 방에도 쓰던 글은 남는다. */
export function MobileRoom({
  id,
  room,
  now,
  links,
  status,
  writable,
  send,
  notice,
  scroller,
  onCopy,
  onOpenMail,
}: MobileRoomProps) {
  const { justSent } = useCompose(id);

  if (!room) {
    return (
      <>
        <p className="ma-status">{status ?? "이 방의 우편이 더는 보이지 않습니다."}</p>
        <div className="orchestra-room-compose">
          <ComposeFields draftKey={id} />
          <ComposeActions draftKey={id} writable={false} send={send} notice={notice} onSent={() => undefined} />
        </div>
      </>
    );
  }

  return (
    <>
      <p className="ma-room-who">{room.assistants.map((assistant) => ASSISTANTS[assistant].name).join(", ")}</p>
      <RoomThread
        room={room}
        now={now}
        links={links}
        onCopy={onCopy}
        onOpenMail={onOpenMail}
        justSent={justSent}
        scroller={scroller}
      />
      {status ? <p className="ma-status">{status}</p> : null}
      <RoomCompose room={room} writable={writable} send={send} notice={notice} />
    </>
  );
}
