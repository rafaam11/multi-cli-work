# Git Graph 전용 창 — 설계

상태: 승인됨(2026-12-15) · 구현됨(af9cb2a, 로컬 main)

## Context

지금 Git Graph는 오른쪽 사이드바 Git 탭의 작은 버튼으로만 열리고, 그리드 패인 안에 문서로 들어간다. 좁은 패인에서는 글자가 잘리고(목록 최소 폭 620px, 줄지 않는 브랜치 이름표, 말줄임이 안 걸리는 `inline-flex`), 터미널 자리도 차지한다.

바라는 결과는 네 가지다.
1. 각 패인 우측 상단에서 바로 연다.
2. 반드시 별도 창으로 연다.
3. 같은 레포의 창은 최대 1개다.
4. VS Code Git Graph와 거의 같은 화면·조작에, 더 화려하게.

**사용자가 정한 것**
- 우클릭 메뉴는 VS Code와 같은 범위로 넣는다. 위험한 작업은 확인 창을 거치고, 그 폴더에서 세션이 작업 중이면 함께 경고한다.
- 파일 diff는 같은 창 안의 탭으로 연다. Esc로 돌아오고 이전·다음 파일로 넘어간다.

**내가 정한 것 (다르면 고쳐 주세요)**
- 워크트리는 같은 레포로 본다. 다른 워크트리 패인에서 누르면 열린 창이 앞으로 오고, HEAD와 미커밋 변경이 그 워크트리 기준으로 바뀐다.
- 사이드바의 기존 버튼도 같은 창을 연다. 패인 안에 여는 방식은 없앤다.
- Git 저장소가 아닌 폴더(Drive 문서 폴더 등)의 패인에는 버튼을 숨긴다.
- 확장의 코드는 가져오지 않는다. 라이선스가 파생물 배포를 금지하고 이 앱은 공개 배포된다. 화면과 동작만 보고 직접 구현한다.
- 작성자 아바타는 이름 첫 글자와 색으로 그린다. 외부 이미지는 받지 않는다(CSP 유지).
- 강제 push는 `--force-with-lease`만 준다. 생짜 `--force`는 넣지 않는다.
- 이번에 안 넣는 것: 코드 리뷰 체크, 원격 저장소 설정 화면, 이슈 링크, 아카이브, PR 만들기(PR 탭이 따로 있다).

## 화면

```
┌ ⑂ multi-cli-work  [Git Graph] [ipc.ts ×]                          ─ ▢ ✕ ┐
│ 브랜치: [모두 보기 ▾]  ☑ 원격 브랜치          🔍 찾기  ⤓ Fetch  ⟳  ⌖ HEAD │
├ 그래프 ┬ 설명 ──────────────────────────┬ 날짜 ────────┬ 작성자 ┬ 커밋 ───┤
│ ○┄     │ 미커밋 변경 (63)               │ *            │ *      │ *        │
│ ◉      │ [⑂ main│origin] [🏷 v1.74.1] chore: … │ 12-15 00:15 │ Ⓙ Jinmin │ 908d60ea │
│ ●─╮    │ fix(codex): keep isolated …    │ 12-15 00:10  │ Ⓙ …    │ de280748 │
│ │ ●    │   ┌ 커밋 정보 ──────────┬ 파일 트리  +120 −14 ┐                  │
│ ●─╯    │   │ 부모·작성자·본문     │ src/main/ipc.ts +9 −2 │                │
└────────┴────────────────────────────────┴──────────────┴────────┴──────────┘
```

- **열:** 폭을 끌어 조절하고, 머리줄 우클릭으로 날짜·작성자·커밋 열을 켜고 끈다. 기억은 `localStorage`에 한다.
- **글자 잘림:** 이름표 묶음은 설명 열의 절반까지만 쓰고, 넘치면 `+N`으로 접는다(누르면 펼침). 제목은 늘 나머지 폭을 갖고 말줄임과 툴팁이 붙는다. 그래프 열이 너무 넓어지면 자기 열 안에서 흐려진다. 창 최소 폭은 760px이고, 좁아지면 커밋 → 작성자 순으로 열이 접힌다.
- **이름표:** 로컬과 원격이 같은 커밋이면 `main │ origin`으로 합친다. 현재 브랜치는 채운 색과 굵은 글씨로 보인다.
- **조작:** 클릭은 상세 펼치기, Ctrl+클릭은 두 커밋 비교, 이름표 더블클릭은 checkout이다. 단축키는 Ctrl+F 찾기(대소문자·정규식), Ctrl+H HEAD로, Ctrl+R 새로고침, ↑↓ 이웃 커밋, Esc 닫기.
- **점 위에 올리면:** 그 커밋이 든 브랜치·태그를 툴팁으로 보이고, 이어진 계보만 밝게 남긴다.
- **화려함:** 브랜치 색 선의 은은한 빛, HEAD 점의 맥동 고리, 행에 올리면 번지는 브랜치 색 띠, 새 커밋이 생기면 미끄러져 들어오는 움직임. 앱 설정의 시각 효과 "최소"와 "애니메이션 줄이기"를 그대로 따른다. 다크·라이트 모두 맞춘다.

## 구현

### 1. 창과 통신 (main)
새 폴더 `src/main/git-graph/`
- `git-graph-windows.ts`: `RemoteWindows`(`src/main/remote-client/remote-windows.ts`)와 같은 구조다.
  - 레포 키는 `gitCommonDir()`(`projects/git-worktree.ts`)에 `realpath`와 `normalizeForCompare`를 적용한 값이다.
  - 여는 중인 키를 맵에 두어, 빠르게 두 번 눌러도 창이 하나만 생긴다.
  - 창 위치는 `createWindowBoundsStore`·`fitsOnScreen`을 재사용해 `git-graph-windows.json`에 저장한다.
  - 창 테두리는 `windowChromeOptions`, 보안은 `secureBrowserWindow`를 쓴다.
- `git-graph-ipc.ts`: `graph-window:*` 채널. 요청한 창을 sender로 찾아 그 창의 레포에만 작업한다. 렌더러는 경로를 넘기지 않는다.
- 메인 창 API에는 `gitGraph.open(target)`과 `gitGraph.available(target)`만 남기고, 기존 `git-graph:*` 채널은 지운다.
- `runtime.ts`: 창 관리자를 만들고, 종료 정리 목록에 `closeAll()`을 넣고, 설정이 바뀌면 테마·효과를 그래프 창에도 보낸다.
- `src/preload/git-graph.ts`: `window.gitGraph`만 노출한다. sandbox preload는 청크를 못 불러오므로 `electron`과 타입만 import한다.
- `electron.vite.config.ts`: preload `git-graph`와 renderer `git-graph.html`을 입력에 추가한다.

### 2. Git 읽기
`src/main/projects/git-graph.ts`를 `src/main/git-graph/git-graph-read.ts`로 옮겨 넓힌다.
- `--all` 대신 `--branches --tags --remotes HEAD --date-order`를 쓰고, stash는 따로 읽어 끼운다. 도구가 만든 숨은 ref가 섞이지 않는다.
- 한 번에 주는 것: 커밋, ref, HEAD, upstream·ahead/behind, 원격 목록, stash, 미커밋 수, 진행 중인 merge·rebase 여부.
- 더 불러오기는 offset이 아니라 "처음부터 N개"로 다시 읽는다. 그 사이 커밋이 늘어도 목록이 어긋나지 않는다.
- 파일 목록에 `+/-` 줄 수를 더하고, 두 커밋 비교와 미커밋 변경 diff를 추가한다.
- 창이 보이는 동안 3초마다 ref·HEAD·상태의 지문을 비교해, 바뀌었을 때만 새로 그린다. 세션의 git과 부딪히지 않게 `--no-optional-locks`를 쓴다.

### 3. Git 작업
`src/main/git-graph/git-graph-actions.ts`: 작업 하나를 `GitGraphAction`(종류별 union) 하나로 받고 검증한다.

| 대상 | 작업 |
|---|---|
| 커밋 | checkout, 브랜치·태그 만들기, cherry-pick, revert, merge, rebase, reset(soft/mixed/hard), drop, 해시·제목 복사 |
| 브랜치 | checkout, 이름 변경, 삭제, merge, rebase, push, 이름 복사. 원격 브랜치: 로컬로 checkout, merge, 원격에서 삭제 |
| 태그·stash | 태그 push·삭제·정보, stash 적용·pop·drop·브랜치로 |
| 미커밋 변경 | stash에 저장, 되돌리기, 추적 안 된 파일 지우기 |
| 위쪽 막대 | fetch(prune), 현재 브랜치 pull·push, 진행 중인 merge·rebase 중단 |

안전장치
- 모든 변경은 기존 레포 잠금 `withRepoLock` 안에서 돈다.
- HEAD나 기록을 바꾸는 작업은 화면이 본 HEAD를 함께 보낸다. 실행 직전에 다르면 거절하고 새로고침한다(다른 세션이 그 사이 커밋한 경우). stash도 번호가 아니라 해시로 확인한다.
- 잃을 수 있는 작업(reset hard, drop, rebase, 삭제류, clean, 강제 push)은 빨간 확인 창에 무엇이 사라지는지 적는다. 그 폴더에서 작업 중인 세션이 있으면 이름을 보여 준다.
- 충돌로 멈추면 위쪽에 상태 줄과 "중단" 버튼을 보인다.

### 4. 레인 배치 고치기
`src/shared/git-graph-layout.ts`
- 지금은 갈라진 가지가 부모에 닿기 전에 레인을 비워 줘서, 다른 커밋의 점이 그 선 위에 겹친다. 부모 행까지 레인을 잡아 둔다.
- 선은 `fromLane → viaLane → toLane`으로 그려, 나간 쪽과 들어오는 쪽에서 한 번씩만 꺾는다.
- 미커밋 변경을 맨 위의 가상 커밋으로 넣어 점선이 다른 가지를 지나지 않게 한다.

### 5. 화면 (renderer)
- 새 폴더 `src/renderer/src/git-graph/`: `main.tsx`, `GitGraphApp`(제목 줄·탭), `ControlBar`, `CommitTable`, `GraphSvg`, `RefLabels`, `CommitDetails`, `FileTree`, `DiffTab`, `FindWidget`, `graph-menus.ts`, `ActionDialog`, `git-graph.css`. 진입 HTML은 `src/renderer/git-graph.html`.
- 재사용: `theme.ts`, `monaco-setup.ts`, `toast.tsx`, `confirm-dialog.tsx`, `context-menu-position.ts`, `file-icons.tsx`, `.text-button`·`.icon-button`·`.window-controls` 클래스. 가상 스크롤은 기존 `GitGraphEmbed`의 방식을 옮긴다.
- 패인 버튼: 새 `PaneGitGraphButton.tsx`를 `PaneHeader.tsx`의 `.pane-actions` 맨 앞과 `WorkspaceGrid.tsx`의 문서 패인 머리줄에 넣는다. 저장소 확인은 `PaneBasePullButton`의 방식을 따른다.
- 지우는 것: `GitGraphEmbed`, `GitGraphSvg`, `GitCommitDiff`, 문서 종류 `"graph"`, `index.css`의 `.native-graph-*`·`.graph-*`. `.git-graph-status`는 `HtmlView`가 쓰므로 남긴다.

## 진행 순서

1. 이 문서를 `docs/superpowers/specs/2026-12-15-git-graph-window-design.md`로 남기고, 팀 보드에 고칠 파일을 알린다.
2. 레인 배치와 Git 읽기(테스트 먼저).
3. 창·IPC·preload·여는 버튼. 옛 패인 방식 제거.
4. 표·이름표·상세·diff 탭·찾기·브랜치 필터.
5. Git 작업과 메뉴·확인 창.
6. 화려함과 실시간 갱신, 문서(`docs/development.md`에 짧은 절).

**작업 트리 주의:** 비서 화면 세션과 버튼 통일 세션이 같은 `main` 작업 트리에서 `App.tsx`, `ipc.ts`, `runtime.ts`, `index.css`, `api-types.ts`, `preload/index.ts`를 고치는 중이다. 새 코드는 새 파일에 두고, 공유 파일은 작게 고친다. 단계마다 보드를 확인한 뒤 내 수정분만 골라 로컬 `main`에 커밋한다. push와 배포는 "배포 ㄱ"이라고 하실 때만 한다.

## 검증

- **단위 테스트**(임시 git 저장소 사용, `--pool=threads --maxWorkers=2`)
  - 레인: 서로 다른 선과 점이 같은 칸에 겹치지 않는다(무작위 그래프 포함). 커밋을 더 불러와도 위쪽 배치가 그대로다.
  - 창: 같은 레포·하위 폴더·워크트리는 창 1개, 다른 레포는 2개, 연속 클릭도 1개. 등록 안 된 sender는 거절한다.
  - 작업: 종류마다 실제 저장소로 확인한다. HEAD가 바뀐 경우의 거절과 충돌 후 중단도 본다.
  - 화면: 메뉴 항목, 확인 창 문구, 이름표 합치기·`+N`, 찾기, 비교.
  - 기존 계약 테스트(`button-contract`, `motion-contract`, `theme-colors`)에 `git-graph.css`를 넣는다.
- **E2E**: `e2e/desktop.spec.ts:725`를 새 창 기준으로 고치고 `e2e/git-graph.spec.ts`를 추가한다. 패인 버튼으로 열기, 다시 눌러도 창 1개, 커밋 → 파일 → diff 탭 → Esc, 브랜치 만들기, 창 폭 760·1000·1600에서 글자 넘침이 없는지 확인한다.
- **눈으로 확인**: 격리 인스턴스(`MULTI_CLI_WORK_*`, `CODEX_HOME`, `HM_HOME` 분리)로 띄워 다크·라이트, 효과 풍부·최소 스크린샷을 찍어 보여 드린다. merge가 많은 레포로도 본다.
- **마무리**: 다른 세션의 수정이 섞이지 않게 `git archive` 사본에 내 패치만 얹어 `npm run typecheck`, `npm test`, `npm run test:e2e`를 돌린다.
