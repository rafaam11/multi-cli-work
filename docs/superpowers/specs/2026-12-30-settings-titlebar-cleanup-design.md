# MCW 설정·상단 바 정리 계획

## Context

MCW 설정 창은 탭 11개, 일반 탭 한 장에 소제목 없이 20개 가까운 항목이 이어지고, 라벨에 설명이 붙어 줄이 길다. 요즘 쓰지 않는 기능 여섯 개가 설정과 화면에 남아 있고, 대부분 기본값이 켜짐이라 뒤에서 계속 돈다. 상단 바는 가운데 넓은 빠른 열기 상자가 쓸모없고 메뉴 항목이 뒤섞여 있다.

사용자가 정한 것(2026-12-30):

- 범위: 설정 창 + 앱 맨 위 상단 바.
- 안 쓰는 기능 여섯 개는 **코드까지 삭제**: Duet 커밋 수신, PC에서 할 일(비서 우편함), Linear 브리프·기록 알림, PC 간 인계, 시작 프로필, 워크스페이스 루트.
- 설정 창: 왼쪽 탭 구조를 유지하고 재편한다.
- 상단 바 가운데: 위치 글자 + 대기 개수 칩. 메뉴 항목은 다시 묶는다.

결과: 설정 탭 11 → 10개(묶음 3개), 일반 탭 항목 20 → 약 8개, 뒤에서 도는 주기 작업 3개(Duet fetch, 우편함 읽기, Linear 조회)와 Drive 발행이 사라진다.

## 내가 정한 것 (틀리면 고쳐 주세요)

- **턴 기록과 PC 이름은 남긴다.** 같은 PC 안의 세션 인계(`HandoffDialog`), 사용량 게이지 인계, 폰 Turn 탭, 홈 미리보기가 턴 기록을 쓰고, 하네스가 PC 이름을 쓴다. 설정 키 이름(`handoff.turnRecord`, `handoff.pcName`)은 그대로 두고 화면만 "이 PC" 탭으로 옮긴다.
- **홈 흐름 보기에서 Linear·Duet·다른 PC 노드가 함께 사라진다.** 세 기능의 부속 화면이라 따로 남길 수 없다.
- **이미 Drive에 올라간 인계 데이터(`_config\multi-cli-work\pcs\`)는 앱이 지우지 않는다.** 끝에 경로를 알려 드리고 직접 지울지 정하시게 한다. 로컬 찌꺼기(`linear-credentials.json`, `session-linear\`, `duet-watch.json`, `handoff\published.json`)는 시작 때 한 번 지운다(`runtime.ts:254-255`의 Notion 정리 선례를 따른다).
- **Linear CLI(하네스 설치 도구)는 건드리지 않는다.** 앱 기능과 별개다.
- 워크스페이스 루트가 만들어 둔 업무 프로젝트가 있으면 수동 항목으로 남는다(이 PC에는 `workspace.json`이 없다).
- 설정 버튼은 파일 메뉴에 넣되, 상단 바에 작은 톱니 버튼을 따로 둔다(Ctrl+, 유지).
- 배포는 이 계획에 없다. "배포 ㄱ"을 받으면 한다.

## 진행 순서

삭제를 먼저 한다(곧 지울 화면을 다시 꾸미지 않으려고). 단계마다 main에 커밋 하나, 커밋 전에 팀 보드(`board_read`)를 확인한다. 브랜치·워크트리는 만들지 않는다.

### 0. 설계 문서 저장
이 계획의 Context·결정 부분을 `docs/superpowers/specs/2026-12-30-settings-titlebar-cleanup-design.md`로 저장한다.

### 1. 시작 프로필 삭제
- 삭제: `src/shared/launch-profile.ts`, `src/renderer/src/LaunchProfileSettings.tsx`(+test), `LaunchProfileSelect.tsx`.
- 수정: `src/main/agents/agent-launch.ts`(프로필 적용 블록), `src/main/terminal/terminal-coordinator.ts`(`getLaunchProfile`), `src/main/workbench/workbench-store.ts`(프로필 파싱·메서드, 프롬프트·초안·저장 배치는 유지), `src/main/ipc.ts`·`ipc-validation.ts`·`preload/index.ts`·`shared/api-types.ts`·`shared/workbench-types.ts`, `NewSessionLauncher.tsx`(프로필 행), `app/session-actions.ts`, `App.tsx`, `index.css`의 `.profile-editor*`·`.launch-profile-*`(`.saved-view-dialog`와 같이 쓰는 선택자는 그 부분만 남긴다).
- e2e: `desktop.spec.ts`의 "saves a model profile…" 삭제, `codex-indicators.spec.ts:54-55` 확인.
- 삭제 뒤 새 세션은 `agents.json`의 기본 인자와 CLI 자체 설정으로 뜬다.

### 2. PC에서 할 일(비서 우편함) 삭제
- 삭제: `src/main/assistants/`, `src/main/markdown-note.ts`, `src/shared/assistant-types.ts`·`pc-jobs.ts`·`markdown-fence.ts`, `HomePcJobs.tsx`, `use-pc-jobs.ts`, `use-assistants.ts`, `mail-fixture.ts`, `e2e/assistant-mailbox.spec.ts`(각 test 포함).
- 수정: `runtime.ts`(우편함 블록·게이트웨이·dispose), `ipc*.ts`, preload, api-types, `settings-types.ts`(두 필드), `profile-service.ts:75-76,184`, `HomeDashboard.tsx`, `e2e/mobile.spec.ts`, CSS `.home-pc-jobs*`.

### 3. Duet 커밋 수신 삭제
- **먼저 `src/main/duet/duet-lock.ts`를 `src/main/repo-sync/repo-lock.ts`로 옮긴다.** Git 그래프(`runtime.ts:1181`)와 기본 브랜치 pull 버튼(`runtime.ts:1576`)이 쓰는 잠금이다.
- 삭제: `src/main/duet/` 나머지, `src/shared/duet-types.ts`, `HomeDuetNotice.tsx`, `use-duet.ts`.
- 수정: `runtime.ts:942-989` 등, IPC 3종, `settings-types.ts`(`duetWatch`, `duetWatchMinutes`, `DUET_WATCH_MINUTES_RANGE`), `HomeDashboard.tsx`, 흐름 보기의 duet 노드(`flow/flow-model.ts`, `flow-layout.ts`, `LiveFlowView.tsx`, `FlowDetailPanel.tsx`, `mobile/flow/*`, `shared/flow-signals.ts`, `main/remote/remote-flow-feed.ts`, `shared/remote-flow-types.ts`), CSS.

### 4. Linear + 워크스페이스 루트 삭제 (한 단계)
둘은 `workspace-index`로 묶여 있어 같이 지운다. Linear가 유일한 남은 사용처였다.
- 삭제: `src/main/linear/`, `src/shared/linear-types.ts`, `src/shared/workspace-types.ts`·`workspace-path.ts`, `src/main/projects/workspace-registry.ts`·`workspace-index.ts`·`workspace-brief.ts`, `work-project-workspace-sync.test.ts`(각 test 포함).
- 수정: `work-project-service.ts`(`syncFromWorkspace`), `runtime.ts:306-388, 500-568, 1316-1366, 1672-1685`, `repo-sync/work-project-repos.ts`(스냅샷 인자), `providers/claude-integration.ts`(훅 템플릿의 Linear 블록 두 곳, 브리프 훅은 유지), IPC 3종(`workspace:*`, `linear:*`, `projectIdList`), `App.tsx:293-336`(ws 분기만, 수동 멤버십은 유지), 흐름 보기의 linear 노드, `settings-types.ts`(`linearBrief`, `linearRecordReminder`).
- **지우면 안 되는 이름**: `WorkspaceGrid`, `WorkspaceHeader`, `workspace.reload`, `workspaceFiles`, `SavedView.workspace`, `ProjectWorkspaceSnapshot`, `WorktreeWorkspaceSnapshot`, `encrypted-token-store.ts`.
- e2e: `desktop.spec.ts:1928-1958` 삭제. 여러 spec의 `MULTI_CLI_WORK_WORKSPACE_PATH` env는 무해하지만 같이 지운다.

### 5. PC 간 인계 삭제
폴더째 지울 수 없다. 남길 것과 지울 것이 섞여 있다.
- **먼저 옮긴다**: `handoff/atomic-write.ts` → `src/main/storage/`(Duet 삭제 뒤에도 하네스·qmd가 쓴다). `cross-pc-service.ts:34-62`의 `resolveHandoffBase`와 `MULTI_CLI_WORK_HANDOFF_DIR` → `src/main/harness/`(하네스·qmd의 Drive 기반 루트). `shared/cross-pc-types.ts`의 `CROSS_PC_ID_PATTERN` → 하네스 쪽 타입 파일.
- **남긴다**: `handoff-service.ts`, `turn-store.ts`, `session-snapshot.ts`, `git-context.ts`, `shared/handoff-types.ts`, `use-local-handoff.ts`, `HandoffDialog.tsx`, `ForkDialog.tsx`, `handoff:local` IPC, `session-turns\`, hostId.
- 삭제: `claim-store`, `cross-pc-reader`, `cross-pc-service`, `drive-publisher`, `drive-store`, `pc-snapshot`, `resume-service`, `stable-hash`, `shared/handoff-prompt.ts`·`resume-prompt.ts`·`cross-pc-types.ts`, `CrossPcCard.tsx`, `CrossPcHandoffPanel.tsx`, `use-cross-pc-handoff.ts`, `use-resume-claims.ts`, `cross-pc-model.ts`, `e2e/cross-pc-*.spec.ts`(각 test 포함).
- 수정: `runtime.ts:696-919, 1272-1283, 1415-1423, 1773-1775`, `runtime-disposal.ts`, IPC 3종(`handoff:*` 중 `local`만 유지), `settings-types.ts`(`publish`, `excludedWorkProjects` 제거, `turnRecord`·`pcName` 유지), `profile-types.ts`·`profile-service.ts`(`handoffExcluded`), `HomeDashboard.tsx`, `WorkProjectDetailPage.tsx:439-453`, `App.tsx:2101-2115, 2635-2641`, 흐름 보기의 PC 노드·Drive 상태·발행 제외 표시.
- 구현 때 확인: 옛 프로필 파일의 `handoffExcluded`를 가져오기가 무시하는지, 옛 버전 원격 창이 `RemoteFlowSnapshot`에서 빠진 필드(`linear`, `duet`, `pcs`, `drive`)를 만나도 죽지 않는지. 죽으면 한 릴리스 동안 빈 값을 그대로 보낸다.

### 6. 설정 창 재편
`SettingsDialog.tsx`(1,929줄)를 `src/renderer/src/settings/`로 나눈다: 틀(`SettingsDialog.tsx`), 탭마다 파일 하나, 공용 `SettingRow.tsx`, 검색 색인 `settings-index.ts`.

탭 (id는 기존 것을 유지해 `App.tsx`의 `setSettingsTab("keybindings" | "mobile" | "pc")`가 그대로 동작한다):

| 묶음 | 탭 (id) | 내용 |
|---|---|---|
| 앱 | 모양 (`appearance`, 새로) | 테마, Claude Code 테마 따라가기, 화면 밀도, 시각 효과, 애니메이션 줄이기 |
| | 일반 (`general`) | 창과 시작: 트레이, 창 불러오기 단축키, 작업표시줄 진행률, 업데이트 자동 확인 / 세션: 자동 재개, jk 도구, 레포 최신화 / CLI 업데이트 |
| | 알림 (`notifications`) | 데스크톱 알림과 상태별, 방해 금지, 잠깐 끄기, 꺼 둔 폴더 |
| | 단축키 (`keybindings`) | 그대로 |
| 작업 | 터미널, 프로젝트, 파일 | 그대로 (소제목만 정리) |
| 연결 | 사용량 (`usage`, 새로) | 게이지 표시, 90% 알림, 사용 이력 (알림 탭에서 옮김) |
| | 원격 (`mobile`) | 그대로 |
| | 이 PC (`pc`) | 루트, 문서 루트 종류, PC 구분, PC 이름·턴 기록, 설정 프로필, 하네스 |

행 규칙(`SettingRow`): 짧은 라벨 한 줄 + 아래 작은 설명 한 줄 + 오른쪽 컨트롤. "새 세션부터" 같은 적용 시점은 라벨 옆 꼬리표. 탭 안은 소제목 카드로 묶는다. 기존 `checkboxRow`·`numberField` 도우미(`SettingsDialog.tsx:1376-1406`)를 `SettingRow` 위에 다시 얹어 쓴다. 기존 CSS 토큰과 `.settings-row`(`index.css:5561~`)를 고쳐 쓰고 새 색·글꼴은 들이지 않는다.

검색: 색인을 탭 단위에서 항목 단위로 바꾸고 고르면 그 항목으로 스크롤·포커스한다. 색인의 `target` id가 실제 화면에 있는지 확인하는 테스트를 둔다(지금은 탭이 사라져도 색인이 남을 수 있다).

### 7. 상단 바
- `TitleBar.tsx`: 가운데 `command-centre` 버튼을 없애고, 메뉴 오른쪽에 돋보기(빠른 열기)와 톱니(설정) 아이콘 버튼을 둔다. 가운데는 위치 글자(`업무 프로젝트 / 폴더`, 넘치면 말줄임)와 대기 칩 `승인 1 · 입력 2`. 칩을 누르면 `jumpToNextWaiting`(`App.tsx:2093`).
- 개수는 `App.tsx:2120`의 `unread` 맵에서 센다. prop을 `attention: SessionAttention | null`에서 `{ approval: number; input: number }`로 바꾼다.
- 메뉴(`title-bar-menu.ts`의 `MENU_LAYOUT`, `keymap.ts`):
  - 파일: 폴더 열기, 업무 프로젝트 만들기, 폴더 다시 연결 | 파일 저장 | 설정 | 종료
  - 보기: 명령 팔레트, 빠른 열기, 홈 | 사이드바 둘, 폴더 기록 | 패인 확대, 화면 배율, 전체 화면 | 파일 목록 새로고침, 작업 영역 새로고침
  - 세션: 새 세션 | 다음·이전·다음 대기 | 재개·새로고침·중지·제거 | 프롬프트 라이브러리, 보류 메시지
  - **도구(새로)**: CLI 업데이트 넷, 에이전트 추가 | 하네스 열기 | 알림 1시간 끄기
  - 도움말: 그대로. 맨 오른쪽 "설정" 글자 버튼은 없앤다.
- `keymap.ts`에 범주 "도구"를 더하고 `tools.*`, `harness.open`, `notifications.snooze`를 옮긴다. 명령 id는 바꾸지 않는다(사용자 단축키 설정이 id로 저장된다). 명령 팔레트와 단축키 탭의 표시가 "도구: …"로 바뀐다.
- `title-bar` CSS 클래스는 Git 그래프 창(`git-graph/GitGraphApp.tsx`)도 쓰므로 공용 규칙은 건드리지 않는다.

### 8. 문서
`README.md`(88, 160, 184-190줄 부근), `docs/local-data.md`, `docs/development.md`, `docs/contracts/repo-sync.md:110`을 고친다. `docs/release/*`와 지난 설계 문서는 이력이라 그대로 둔다. 삭제한 기능의 설계 문서 두 개(`2026-12-01-cross-pc-handoff*`)도 이력으로 남긴다.

## 검증

단계마다:
- `npm run typecheck`
- `npx vitest run --pool=threads --maxWorkers=2` (샌드박스 셸 조건)
- 지운 이름이 남았는지 확인: 예) `rg -n "duetWatch|assistantMailbox|linearBrief|launchProfile|workspace-index|crossPc" src e2e`

6·7단계 뒤:
- `npm run test:e2e:smoke`, 이어서 `desktop.spec.ts`·`mobile.spec.ts`·`harness.spec.ts`·`session-turns.spec.ts`·`remote-turns.spec.ts`·`git-graph.spec.ts`.
- 탐색용 Playwright 하네스(격리 인스턴스, `MULTI_CLI_WORK_*`·`CODEX_HOME`·`HM_HOME` 격리)로 실제 창을 띄워 캡처한다: 설정 탭 10개 각각(다크·라이트, 여유·촘촘), 설정 검색으로 항목 이동, 상단 바(대기 없음 / 승인 1 / 승인 1·입력 2, 창 폭 900px과 1600px), 메뉴 다섯 개 펼친 모습. 캡처를 사용자에게 보여 준다.
- 실기 확인: 새 세션 시작, 같은 PC 세션 인계(`HandoffDialog`), 폰 Turn 탭, 하네스 PC 비교, Git 그래프의 pull(잠금 이동 확인), 홈 흐름 보기가 남은 노드로 그려지는지.

끝나면 사용자에게 알릴 것: Drive의 `_config\multi-cli-work\pcs\` 폴더(직접 삭제 여부), 다른 두 PC도 같은 버전으로 올려야 흐름 보기가 맞는다는 점.
