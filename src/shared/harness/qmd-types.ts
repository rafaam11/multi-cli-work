/** 이 PC의 구분. 정하지 않았으면(null) 회사 PC처럼 다뤄 개인 자료 서비스를 설치하지 않는다. */
export const PC_CLASSES = ["personal", "work"] as const;
export type PcClass = (typeof PC_CLASSES)[number];

export function isPcClass(value: unknown): value is PcClass {
  return (PC_CLASSES as readonly unknown[]).includes(value);
}

export interface QmdStep {
  id: string;
  title: string;
  done: boolean;
}

/** 제외된 문서가 많아 사용자의 확인을 기다린다. 이유별 개수만 담고 문서 이름은 담지 않는다. */
export interface QmdReview {
  token: string;
  kept: number;
  excluded: number;
  reasons: { why: string; count: number }[];
}

export interface QmdState {
  /** 지금은 Windows만 된다. */
  supported: boolean;
  /** 설치·시작·갱신을 할 수 없는 이유. 멈춤과 제거는 막지 않는다. */
  blocked: string | null;
  dir: string;
  /** Drive에 저장된 설정. */
  settings: "ready" | "missing" | "invalid";
  settingsProblem: string | null;
  /** 이 PC에 설정 파일이 있어 Drive에 저장할 수 있다. */
  canSave: boolean;
  installed: "none" | "partial" | "full";
  running: boolean;
  steps: QmdStep[];
  /** 마지막으로 원본을 읽은 시각. */
  syncedAt: string | null;
  documents: number | null;
  /** 설치된 버전이 이 앱이 쓰는 버전과 다르다. */
  outdated: boolean;
  review: QmdReview | null;
}

export type QmdControl = "start" | "stop" | "refresh";
export type QmdConfirmable = "save" | "uninstall";

/** 되돌리기 어려운 일을 하기 전에 보여 줄 내용. 지문이 같을 때만 실행한다. */
export interface QmdPreview {
  token: string;
  items: string[];
  /** Drive에 쓸 파일의 전체 내용(저장일 때만). */
  text?: string;
}
