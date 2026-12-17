import { useOverlayEntry } from "../use-session-drawer";

export type AssistantPage = "list" | "compose" | "mail";

/**
 * 비서 보기의 세 쪽. 쓰기와 읽기는 비서 보기 위에 history 항목을 하나 더 쌓아서, 뒤로가기가 한 단계씩 닫는다.
 *
 * 부르는 순서가 곧 popstate를 받는 순서다. 아래 화면(비서 보기)이 먼저 받아야 한다 — 위 화면의 닫기가 부른
 * 다음 동작이 비서 보기를 닫기 시작했는데 같은 popstate를 비서 보기가 또 받으면, 아직 걷히지 않은 항목 위에서
 * 그다음 동작을 앞당겨 실행한다.
 */
export function useAssistantPages(): {
  /** null이면 닫혀 있다. */
  page: AssistantPage | null;
  open(): void;
  openCompose(): void;
  openMail(): void;
  /** 맨 위 한 단계만 닫는다. */
  back(): void;
  /** 맨 위부터 모두 닫고 next를 부른다. */
  closeAll(next?: () => void): void;
} {
  const list = useOverlayEntry("assistants");
  const compose = useOverlayEntry("assistants-compose");
  const mail = useOverlayEntry("assistants-mail");
  return {
    page: compose.isOpen ? "compose" : mail.isOpen ? "mail" : list.isOpen ? "list" : null,
    open: list.open,
    openCompose: compose.open,
    openMail: mail.open,
    back: () => (compose.isOpen ? compose : mail.isOpen ? mail : list).close(),
    closeAll: (next) => compose.close(() => mail.close(() => list.close(next))),
  };
}
