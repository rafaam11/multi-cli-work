import { replyDraft } from "@shared/assistant-attention";
import type { AssistantMail } from "@shared/assistant-types";

/** 이 우편을 가리키는 말을 복사하고 대화창을 연다. 붙여 넣고 보내는 것은 내가 한다. 복사하지 못하면 열지 않는다. */
export async function copyAndOpen(mail: AssistantMail, text: string, link: string | null): Promise<void> {
  await window.multiCliWork.clipboard.writeText(replyDraft(mail, text));
  if (link) await window.multiCliWork.shell.openExternal(link);
}
