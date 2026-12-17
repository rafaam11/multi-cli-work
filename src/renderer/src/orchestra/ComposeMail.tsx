import { Panel } from "./AssistantDetail";
import { ComposeActions, ComposeFields } from "./ComposeForm";
import type { SendMail } from "./compose-store";

interface ComposeMailProps {
  /** 지금 이 우편함에 쓸 수 있다. 패널을 연 뒤에 연결이 끊길 수도 있다. */
  writable: boolean;
  send: SendMail;
  onSent(): void;
  onClose(): void;
}

/** 같은 말을 여러 비서에게 한 번에 쓴다. 비서마다 우편 하나가 우편함에 들어가고, 읽는 것은 비서가 한다. */
export function ComposeMail({ writable, send, onSent, onClose }: ComposeMailProps) {
  return (
    <Panel title="우편 쓰기" onClose={onClose} footer={<ComposeActions writable={writable} send={send} onSent={onSent} />}>
      <ComposeFields />
    </Panel>
  );
}
