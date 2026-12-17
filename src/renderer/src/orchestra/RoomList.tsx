import type { Room } from "@shared/assistant-rooms";
import { useState } from "react";
import { relativeTime } from "../session-labels";
import { AssistantLogo } from "./AssistantLogo";
import { dayAndTime } from "./sent-model";

interface RoomListProps {
  rooms: readonly Room[];
  /** 열어 둔 방. 목록만 있는 화면에서는 null. */
  current: string | null;
  now: number;
  /** 내가 볼 것이 있는 방. */
  marked: ReadonlySet<string>;
  /** 처음에 보일 개수. 없으면 모두 보인다. */
  limit?: number;
  onOpen(room: string): void;
}

/** 방 목록. 최근에 오간 방이 위에 온다. PC와 폰이 같이 쓴다. */
export function RoomList({ rooms, current, now, marked, limit, onOpen }: RoomListProps) {
  const [all, setAll] = useState(false);
  const shown = all || limit === undefined ? rooms : rooms.slice(0, limit);
  return (
    <>
      <ul className="orchestra-rows">
        {shown.map((room) => (
          <li key={room.id}>
            <button
              type="button"
              className="orchestra-row"
              aria-current={room.id === current ? "true" : undefined}
              onClick={() => onOpen(room.id)}
            >
              <span className="orchestra-pair">
                {room.assistants.map((id) => (
                  <AssistantLogo key={id} person={id} />
                ))}
              </span>
              <span className="orchestra-row-copy">
                <span className="orchestra-row-title">{room.title}</span>
                <span className="orchestra-row-route">
                  답 {room.answered}/{room.asked}, {room.lastAtExact ? relativeTime(room.lastAt, now) : dayAndTime(room.lastAt, false)}
                </span>
              </span>
              {marked.has(room.id) ? <span className="orchestra-room-dot" role="img" aria-label="볼 것이 있음" /> : null}
            </button>
          </li>
        ))}
      </ul>
      {shown.length < rooms.length ? (
        <button type="button" className="text-button" onClick={() => setAll(true)}>
          더 보기
        </button>
      ) : null}
    </>
  );
}
