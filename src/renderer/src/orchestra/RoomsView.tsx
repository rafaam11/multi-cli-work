import { roomOfMail, roomsOf, type Room } from "@shared/assistant-rooms";
import { ASSISTANTS, type AssistantMail, type AssistantReplyLinks, type AssistantSnapshot } from "@shared/assistant-types";
import { Plus } from "lucide-react";
import { useEffect, useMemo } from "react";
import { ComposeActions, ComposeFields } from "./ComposeForm";
import { lastSentGroup, NEW_ROOM, useCompose } from "./compose-store";
import { cannotWrite, chooseMailbox, connectionOf, copyPointer, sendMail } from "./mailbox-actions";
import { noteShown, openRoom, replaceRoom, useOpenRoom, wasShown } from "./room-selection";
import { RoomCompose } from "./RoomCompose";
import { RoomList } from "./RoomList";
import { RoomThread } from "./RoomThread";
import { useNow } from "./use-assistants";
import { markMail, useAttentionQueue } from "./use-attention";

interface RoomsViewProps {
  snapshot: AssistantSnapshot;
  links: AssistantReplyLinks;
  /** 우편 상세는 비서 보기에 있다. */
  onOpenMail: (mail: AssistantMail) => void;
}

/** 새 방의 첫 우편. 비서 보기의 [우편 쓰기]와 같은 글을 쓴다. */
function NewRoom({ problem }: { problem: string | null }) {
  const enter = () => {
    const room = lastSentGroup();
    if (room !== null) replaceRoom(NEW_ROOM, room);
  };
  return (
    <>
      <header className="orchestra-room-header">
        <h2>새 방</h2>
        <p>고른 비서들과 새 일을 시작합니다.</p>
      </header>
      <div className="orchestra-room-compose">
        <ComposeFields />
        <ComposeActions writable={problem === null} send={sendMail} notice={problem} onSent={enter} />
      </div>
    </>
  );
}

/** 우편이 모두 사라졌거나 아직 읽히지 않은 방. 사라졌으면 쓰던 글만 남긴다. */
function AbsentRoom({ id }: { id: string }) {
  if (!wasShown(id)) return <p className="orchestra-empty">불러오는 중</p>;
  return (
    <>
      <p className="orchestra-empty">이 방의 우편이 더는 보이지 않습니다.</p>
      <div className="orchestra-room-compose">
        <ComposeFields draftKey={id} />
        <ComposeActions draftKey={id} writable={false} send={sendMail} onSent={() => undefined} />
      </div>
    </>
  );
}

interface OpenRoomProps extends RoomsViewProps {
  room: Room;
  now: number;
  onSeen: (mail: AssistantMail) => void;
}

function OpenRoom({ room, now, snapshot, links, onOpenMail, onSeen }: OpenRoomProps) {
  const { justSent } = useCompose(room.id);
  const problem = cannotWrite(snapshot);
  useEffect(() => noteShown(room.id), [room.id]);
  return (
    <>
      <header className="orchestra-room-header">
        <h2>{room.title}</h2>
        <p>{room.assistants.map((id) => ASSISTANTS[id].name).join(", ")}</p>
      </header>
      <RoomThread
        room={room}
        now={now}
        links={links}
        justSent={justSent}
        onCopy={copyPointer}
        onOpenMail={onOpenMail}
        onSeen={onSeen}
      />
      <RoomCompose room={room} writable={problem === null} send={sendMail} notice={problem} />
    </>
  );
}

/** 홈의 단톡방 보기. 왼쪽은 방 목록, 오른쪽은 열어 둔 방의 대화와 이어 말하는 칸. */
export function RoomsView({ snapshot, links, onOpenMail }: RoomsViewProps) {
  const now = useNow();
  const { mails } = snapshot;
  const rooms = useMemo(() => roomsOf(mails), [mails]);
  const { waiting } = useAttentionQueue(mails, now);
  const marked = useMemo(
    () => new Set(waiting.flatMap(({ mail }) => roomOfMail(mail, rooms)?.id ?? [])),
    [waiting, rooms],
  );

  const connection = connectionOf(snapshot);
  const chosen = useOpenRoom();
  const current = chosen ?? rooms[0]?.id ?? NEW_ROOM;
  // 새 답이 와서 순서가 바뀌어도 보던 방과 쓰던 양식에서 튕기지 않게, 처음 보인 것을 붙들어 둔다.
  useEffect(() => {
    if (connection === "connected" && chosen === null) openRoom(current);
  }, [connection, chosen, current]);

  if (connection !== "connected") {
    return (
      <section className="orchestra-rooms is-empty" aria-label="단톡방">
        <p className="orchestra-empty">{connection === "loading" ? "불러오는 중" : "우편함을 연결하면 보입니다."}</p>
        {connection === "missing" ? (
          <button type="button" className="orchestra-primary" onClick={chooseMailbox}>
            폴더 고르기
          </button>
        ) : null}
      </section>
    );
  }

  // 승인, 막힘, 다음 단계는 내가 처리해야 끝난다. 답이 왔다는 것만 본 것으로 끝낸다.
  const seen = (mail: AssistantMail) => {
    if (waiting.find((item) => item.mail.file === mail.file)?.kind === "answer") markMail(mail, "seen");
  };
  const room = rooms.find(({ id }) => id === current);
  return (
    <section className="orchestra-rooms" aria-label="단톡방">
      <nav className="orchestra-rooms-list" aria-label="방">
        <button
          type="button"
          className="orchestra-room-new"
          aria-current={current === NEW_ROOM ? "true" : undefined}
          onClick={() => openRoom(NEW_ROOM)}
        >
          <Plus size={15} aria-hidden="true" />새 방
        </button>
        {rooms.length === 0 ? (
          <p className="orchestra-empty">아직 방이 없습니다. 새 방에서 첫 우편을 넣으세요.</p>
        ) : (
          <RoomList rooms={rooms} current={current} now={now} marked={marked} onOpen={openRoom} />
        )}
      </nav>
      <div className="orchestra-room-panel">
        {current === NEW_ROOM ? (
          <NewRoom problem={cannotWrite(snapshot)} />
        ) : room ? (
          <OpenRoom
            key={room.id}
            room={room}
            now={now}
            snapshot={snapshot}
            links={links}
            onOpenMail={onOpenMail}
            onSeen={seen}
          />
        ) : (
          <AbsentRoom key={current} id={current} />
        )}
      </div>
    </section>
  );
}
