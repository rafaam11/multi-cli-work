import { isAssistantId, ME, type AssistantId } from "@shared/assistant-types";
import { Users } from "lucide-react";
import dots from "../assets/assistants/dots.svg";
import duet from "../assets/assistants/duet.svg";
import muse from "../assets/assistants/muse.webp";
import pickle from "../assets/assistants/pickle.png";

const LOGOS: Record<AssistantId, string> = { pickle, muse, duet, dots };

/** 서비스의 공식 로고. 이름은 늘 옆에 글자로 있으므로 그림에는 대체 글을 두지 않는다. */
export function AssistantLogo({ person }: { person: string }) {
  if (isAssistantId(person)) {
    return (
      <span className="orchestra-logo" data-assistant={person}>
        <img src={LOGOS[person]} alt="" draggable={false} />
      </span>
    );
  }
  return (
    <span className="orchestra-logo orchestra-logo-other" aria-hidden="true">
      {person === "all" ? <Users size={14} /> : person === ME ? "나" : person.slice(0, 1).toUpperCase()}
    </span>
  );
}
