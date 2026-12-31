/**
 * 설정 창의 지도: 어떤 탭이 어느 묶음에 있고, 검색이 어떤 말로 어느 줄을 찾는지. 탭 id는 다른 화면이
 * 바로 열 때 쓰므로(`App.tsx`의 `setSettingsTab`) 있던 id는 바꾸지 않는다.
 */
export type SettingsTab =
  | "appearance"
  | "general"
  | "notifications"
  | "keybindings"
  | "terminal"
  | "projects"
  | "files"
  | "usage"
  | "mobile"
  | "pc";

export interface SettingsTabGroup {
  label: string;
  tabs: ReadonlyArray<{ id: SettingsTab; label: string }>;
}

export const SETTINGS_GROUPS: readonly SettingsTabGroup[] = [
  {
    label: "앱",
    tabs: [
      { id: "appearance", label: "모양" },
      { id: "general", label: "일반" },
      { id: "notifications", label: "알림" },
      { id: "keybindings", label: "단축키" },
    ],
  },
  {
    label: "작업",
    tabs: [
      { id: "terminal", label: "터미널" },
      { id: "projects", label: "프로젝트" },
      { id: "files", label: "파일" },
    ],
  },
  {
    label: "연결",
    tabs: [
      { id: "usage", label: "사용량" },
      { id: "mobile", label: "원격" },
      { id: "pc", label: "이 PC" },
    ],
  },
];

export const SETTINGS_TABS = SETTINGS_GROUPS.flatMap((group) => group.tabs);

export function settingsTabLabel(tab: SettingsTab): string {
  return SETTINGS_TABS.find((candidate) => candidate.id === tab)?.label ?? tab;
}

export interface SettingsSearchEntry {
  tab: SettingsTab;
  title: string;
  /** 제목에 없는 찾는 말. 영어 이름과 흔히 부르는 다른 말을 넣는다. */
  keywords: string;
  /** 그 줄의 컨트롤 id. 있으면 고른 뒤 그 줄로 가서 포커스를 준다. 없으면 탭만 연다. */
  target?: string;
}

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  { tab: "appearance", title: "테마", keywords: "theme dark light 다크 라이트 시스템 밝기", target: "settings-theme" },
  { tab: "appearance", title: "Claude Code 화면도 앱 테마 따라가기", keywords: "claude theme 터미널 색", target: "settings-claude-theme" },
  { tab: "appearance", title: "화면 밀도", keywords: "간격 compact comfortable density 촘촘", target: "settings-density" },
  { tab: "appearance", title: "시각 효과", keywords: "effects 풍부하게 최소", target: "settings-effects" },
  { tab: "appearance", title: "애니메이션 줄이기", keywords: "motion 모션 움직임", target: "settings-reduce-motion" },
  { tab: "general", title: "창을 닫으면 트레이에 남기기", keywords: "tray 종료 닫기", target: "settings-close-to-tray" },
  { tab: "general", title: "창 불러오기 단축키", keywords: "summon 전역 단축키 global hotkey" },
  { tab: "general", title: "작업표시줄 진행률", keywords: "taskbar progress 아이콘", target: "settings-taskbar-progress" },
  { tab: "general", title: "업데이트 자동 확인", keywords: "update 시작", target: "settings-auto-updates" },
  { tab: "general", title: "이전 세션 자동 재개", keywords: "resume 시작 복원", target: "settings-auto-resume" },
  { tab: "general", title: "jk 도구(MCP)", keywords: "jk mcp 세션 제어 팀 보드", target: "settings-jk-mcp" },
  { tab: "general", title: "세션끼리 서로 알리기", keywords: "동료 현황 오케스트레이션 완료 알림 peer bus 토픽", target: "settings-peer-awareness" },
  { tab: "general", title: "세션 시작 때 레포 최신화", keywords: "repo sync 동기화 fast-forward pull", target: "settings-repo-sync-on-start" },
  { tab: "general", title: "세션 브라우저", keywords: "browser 브라우저 인앱 chrome 크롬 웹 디버깅 허용 사이트 구글 로그인 쿠키", target: "settings-browser" },
  { tab: "general", title: "CLI 업데이트", keywords: "claude codex agy antigravity update 도구" },
  { tab: "notifications", title: "데스크톱 알림", keywords: "notification 입력 대기 승인 대기 종료 오류", target: "settings-desktop-notifications" },
  { tab: "notifications", title: "방해 금지 시간", keywords: "quiet hours snooze 조용히 1시간 끄기", target: "settings-quiet-hours" },
  { tab: "keybindings", title: "단축키", keywords: "keybindings keyboard shortcut 키 바인딩 충돌" },
  { tab: "terminal", title: "터미널 글꼴", keywords: "font family 크기 행간 줄 간격", target: "settings-font-family" },
  { tab: "terminal", title: "커서 스타일", keywords: "cursor 깜빡임 blink", target: "settings-cursor-style" },
  { tab: "terminal", title: "스크롤백", keywords: "scrollback 기록 줄 수", target: "settings-scrollback" },
  { tab: "projects", title: "프로젝트 구분", keywords: "분류 카테고리 색상 category 코드" },
  { tab: "projects", title: "드라이브 폴더 템플릿", keywords: "folder template 폴더 구조" },
  { tab: "files", title: "기본 열기", keywords: "open with 연결 프로그램 vscode 인앱", target: "settings-default-open-with" },
  { tab: "files", title: "확장자별 열기", keywords: "extension 확장자 pdf", target: "settings-new-extension" },
  { tab: "files", title: "단일 하위 폴더 한 줄로 접기", keywords: "compact folders 탐색기", target: "settings-compact-folders" },
  { tab: "usage", title: "사용량 게이지", keywords: "usage 구독 한도 5시간 주간", target: "settings-usage-enabled" },
  { tab: "usage", title: "한도 90% 알림", keywords: "usage 경고", target: "settings-usage-notify" },
  { tab: "usage", title: "CPU·RAM 막대와 프로세스 목록", keywords: "system monitor cpu ram gpu 메모리 작업 관리자 강제 종료 프로세스", target: "settings-system-monitor-enabled" },
  { tab: "mobile", title: "원격 · 모바일 연결", keywords: "remote tailscale pairing 페어링 폰 호스트 다른 PC" },
  { tab: "pc", title: "이 PC의 루트", keywords: "dev data work drive 문서 폴더 경로 google drive onedrive nas" },
  { tab: "pc", title: "PC 이름", keywords: "pc name 컴퓨터 이름", target: "settings-handoff-pc-name" },
  { tab: "pc", title: "턴 기록", keywords: "turn record 마지막 요청 답변", target: "settings-handoff-turn-record" },
  { tab: "pc", title: "설정 프로필", keywords: "profile 내보내기 불러오기 import export 다른 PC로 옮기기" },
  { tab: "pc", title: "하네스", keywords: "harness 플러그인 mcp 스킬 비교" },
];

export function searchSettings(query: string): SettingsSearchEntry[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  return SETTINGS_SEARCH_ENTRIES.filter((entry) =>
    `${entry.title} ${entry.keywords} ${settingsTabLabel(entry.tab)}`.toLocaleLowerCase().includes(needle),
  );
}
