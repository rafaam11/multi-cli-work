/** 설정 화면이 보는 Linear 연결 상태 — 키 자체는 렌더러에 오지 않는다. */
export interface LinearKeyStatus {
  configured: boolean;
  encryptionAvailable: boolean;
  /** 마지막 브리프 조회가 실패한 사유. 다음 성공에서 지워진다. */
  lastError: string | null;
}

export interface LinearIssueSummary {
  identifier: string;
  title: string;
  stateName: string;
  stateType: string;
  dueDate: string | null;
  /** Linear 우선순위: 0 없음, 1 긴급 … 4 낮음. */
  priority: number;
  labels: string[];
}

export interface LinearCommentSummary {
  issueIdentifier: string;
  body: string;
  createdAt: string;
}

/**
 * 브리프에 싣는 Linear 맥락. 프로젝트 상태·주간 요약은 Notion 프로젝트 DB가 정본이라(역할 감사 A4)
 * Linear 프로젝트 업데이트는 읽지 않는다 — Linear 프로젝트는 PRJ-key로 이슈를 묶는 그릇이다.
 */
export interface LinearProjectContext {
  name: string;
  url: string;
  issues: LinearIssueSummary[];
  /** 모든 이슈의 댓글을 모아 최신순으로. */
  comments: LinearCommentSummary[];
}

/** 흐름 보기가 PRJ 하나에 대해 보이는 요약. 열린 이슈는 조회 상한(`capped`)까지만 센다. */
export interface LinearFlowProject {
  prjKey: string;
  name: string;
  url: string;
  openCount: number;
  /** 조회 상한에 닿았다 — 실제로는 더 있을 수 있다(`50+`). */
  capped: boolean;
  /** 우선순위 긴급(1)·높음(2)인 열린 이슈. */
  urgentCount: number;
  /** 기한(dueDate)이 오늘보다 앞선 열린 이슈. */
  overdueCount: number;
  /** 우선순위·기한 순 상위 몇 개. */
  topIssues: LinearIssueSummary[];
}

/** 홈 흐름 보기의 Linear 노드. 키가 없으면 `configured: false`이고 Linear에 묻지 않는다. */
export interface LinearFlowSummary {
  configured: boolean;
  lastError: string | null;
  /** 폴더 프로젝트 id → PRJ 키. PRJ에 속하지 않는 폴더는 빠진다. */
  prjKeyByProject: Record<string, string>;
  /** Linear 프로젝트를 찾은 PRJ만, PRJ 키 순. */
  projects: LinearFlowProject[];
}
