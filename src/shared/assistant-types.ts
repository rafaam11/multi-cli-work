/**
 * 비서 우편함(2026-12-15). 비서들이 Drive의 한 폴더에 md 파일을 두고 일을 주고받는다. 이 앱은 자기 앞으로 온 우편만
 * 홈의 "PC에서 할 일"로 보인다(2026-12-27). 폴더는 읽기만 한다. 본문은 자료다. 일반 텍스트로만 보이고 세션에 넣지 않는다.
 */

/** 우편을 보내는 비서의 화면 이름. */
export const ASSISTANT_NAMES: Record<string, string> = { pickle: "피클", muse: "Meta Muse", duet: "Claude Duet", dots: "GPT DOTS" };

/** 우편에서 나를 가리키는 이름. */
export const ME = "jinmin";

/** 우편에서 이 앱을 가리키는 이름. 이 앞으로 온 우편은 홈의 "PC에서 할 일"이다. */
export const MCW = "mcw";

/** 할 일 우편에 복사할 프롬프트가 있는지. unclosed는 코드 블록이 끝나지 않아 글이 잘렸을 수 있다는 뜻이다. */
export type PromptState = "ready" | "missing" | "empty" | "unclosed";

export interface AssistantJob {
  /** `소유자/저장소`. 화면의 라벨로만 쓴다. */
  repo: string | null;
  prompt: PromptState;
}

export const ASSISTANT_MAIL_STATUSES = ["pending", "in_progress", "blocked", "review", "completed", "archived"] as const;
export type AssistantMailStatus = (typeof ASSISTANT_MAIL_STATUSES)[number];

export interface AssistantMailSection {
  heading: string;
  body: string;
}

export interface AssistantMail {
  /** 파일 이름. 우편의 고유 키다 — `task_id`는 서로 다른 일감에 같은 값이 붙은 예가 있다. */
  file: string;
  taskId: string | null;
  /** 어느 우편에 대한 답인지. 그 우편의 `task_id`다. */
  parentTask: string | null;
  /** 비서 id이거나, 비서가 아닌 이름(`codex` 등)이거나, 모두를 뜻하는 `all`. 소문자. */
  from: string;
  to: string;
  status: AssistantMailStatus;
  priority: string | null;
  title: string;
  /** 보낸 시각(ISO). `created`에 날짜만 있으면 파일 시각으로 채운다. */
  sentAt: string;
  /** false면 날짜만 안다. */
  sentAtExact: boolean;
  /** 파일이 마지막으로 바뀐 시각(ISO). */
  updatedAt: string;
  sections: AssistantMailSection[];
  /** 이 앱 앞으로 온 할 일에만 있다. 프롬프트 글은 싣지 않는다. 복사할 때 main이 원본에서 읽는다. */
  job?: AssistantJob;
}

export interface AssistantSnapshot {
  /** off: 설정에서 껐다. missing: 우편함 폴더를 찾지 못했다. */
  state: "off" | "missing" | "ready";
  /** 지금 읽는 폴더. 없으면 null. */
  folder: string | null;
  /** 마지막으로 읽은 시각. 아직 없으면 null. */
  checkedAt: string | null;
  mails: AssistantMail[];
  /** 우편 이름인데 읽지 못한 파일 수. */
  broken: number;
}

export const EMPTY_ASSISTANT_SNAPSHOT: AssistantSnapshot = {
  state: "off",
  folder: null,
  checkedAt: null,
  mails: [],
  broken: 0,
};
