import type { AssistantMail, AssistantSnapshot } from "@shared/assistant-types";
import type { SendMail } from "./compose-store";
import { copyAndOpen } from "./copy-and-open";
import { markMail } from "./use-attention";

/** 이 PC의 우편함에 넣는다. 비서 보기와 단톡방이 같이 쓴다. */
export const sendMail: SendMail = (input) => window.multiCliWork.assistants.send(input);

/** 깨우는 말을 복사하고 대화창을 연 뒤, 내가 볼 것에서 내린다. */
export const copyPointer = async (mail: AssistantMail, text: string, link: string | null): Promise<void> => {
  await copyAndOpen(mail, text, link);
  markMail(mail, "replied");
};

export const chooseMailbox = (): void => {
  void window.multiCliWork.assistants.chooseFolder().catch(() => undefined);
};

export type MailboxConnection = "connected" | "loading" | "missing";

export function connectionOf(snapshot: AssistantSnapshot): MailboxConnection {
  if (snapshot.state === "ready") return "connected";
  return snapshot.checkedAt === null ? "loading" : "missing";
}

/** 우편을 넣을 수 없는 이유. 넣을 수 있으면 null. */
export function cannotWrite(snapshot: AssistantSnapshot): string | null {
  if (connectionOf(snapshot) !== "connected") return "우편함을 연결하면 쓸 수 있습니다";
  return snapshot.writable ? null : "비서들의 우편함이 아닌 것 같습니다";
}
