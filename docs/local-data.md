# 로컬 데이터와 플랫폼 동작

앱이 만드는 파일은 로컬에 있다. 텔레메트리는 없다. 다만 설정의 "Drive 발행"이 켜져 있으면(기본값) 세션 기록 발췌가 사용자의 Google Drive 폴더로 나간다. 무엇이 나가는지는 [Drive에 올라가는 세션 기록](#drive에-올라가는-세션-기록)에 적었다.

## 홈 레지스트리 — `~/.multi-cli-work/`

플랫폼과 무관하게 같은 스키마를 쓴다. Windows와 Ubuntu에서 홈 디렉터리를 공유하거나 옮겨 붙여도
그대로 읽힌다. 모든 쓰기는 **잠금 → 읽기 → 병합 → 원자적 교체** 순서를 거치므로 창을 여러 개
띄워도 서로의 변경을 덮어쓰지 않는다.

| 파일 | 내용 |
|---|---|
| `agents.json` | 사용자가 추가한 에이전트 정의. 이 파일만 손으로 편집한다 |
| `projects.json` | 사이드바에 등록한 폴더 목록과 마지막 사용 시각 |
| `work-projects.json` | 업무 프로젝트(폴더 묶음)와 소속 폴더 |
| `project-tags.json` | 업무 프로젝트에 붙인 자유 태그. 사이드바 "묶기"의 후보 |
| `worktrees.json` | 앱이 찾은 worktree(에이전트·git이 만든 것과 PR 리뷰용 체크아웃)의 원본 저장소·브랜치·경로 |
| `pr-reviews.json` | PR 리뷰 세션의 진행 상태와 비공개 line note |

## 실행 상태 — Electron `userData`

세션 스크롤백처럼 앱이 다시 만들 수 있거나, 앱 설치와 수명을 같이하는 것들이다.
지우면 등록한 폴더는 남고 열려 있던 세션 배치만 초기화된다.

- Windows: `%APPDATA%\multi-cli-work\`
- Linux: `~/.config/multi-cli-work/`

폴더 이름은 표시 이름(Multi CLI Work)이 아니라 패키지 이름을 따른다.

| 경로 | 내용 |
|---|---|
| `state.json` | 창 크기, 선택된 폴더, 레이아웃, 패인 배치, 작업공간·숨김 소속 |
| `session-marks.json` | 세션에 붙인 표시(이어서 할 🔒 / 끝냄 ✓). `state.json`과 따로 둬서 옛 버전으로 되돌려도 표시만 잃는다. 지워진 세션의 표시는 다음 시작 때 버린다 |
| `linear-credentials.json` | Linear 개인 API 키. safeStorage로 암호화한 암호문만 담는다. 세션 환경변수로는 넘기지 않는다 |
| `session-linear/` | Claude 상태 훅의 기록 리마인드 상태. `<sessionId>.prehead`(커밋 명령 직전의 `HEAD`)와 `<sessionId>.pending`(다음 Stop에서 한 번 리마인드)만 담는다 |
| `remote-devices.json` | 이 PC에 접속을 허용한 기기(폰·다른 PC)와 이 PC의 호스트 ID. 기기 토큰은 해시만 담는다 |
| `remote-hosts.json` | 이 PC가 접속하려고 등록한 다른 PC. 기기 토큰은 safeStorage로 암호화한 암호문만 담는다 |
| `remote-windows.json` | 다른 PC의 원격 창 위치·크기·최대화를 호스트 ID별로 담는다. 지우면 다음에 기본 크기로 연다 |
| `git-graph-windows.json` | Git Graph 창의 위치·크기·최대화를 저장소별로 담는다. 지우면 다음에 기본 크기로 연다 |
| `settings.json` | 언어·터미널·알림·단축키·업무 프로젝트 구분 목록(구분 코드 포함)과 이 PC의 루트(`pcRoots`: dev·data·work·Google Drive, 비우면 자동 탐지). 모르는 필드는 버린다 |
| `profile-backups/` | 설정 프로필을 불러오기 직전에 복사해 둔 `settings.json`·`projects.json`·`work-projects.json`·`project-tags.json`(시각별 폴더) |
| `shutdown-recovery.json` | 정상 종료 표시. 없으면 지난 실행이 비정상 종료된 것으로 본다 |
| `session-logs/` | 세션별 스크롤백. 세션마다 상한이 있는 링 버퍼라 무한히 자라지 않는다 |
| `project-briefs/` | 업무 프로젝트 브리프. Claude 세션 시작 훅이 읽어 초기 컨텍스트로 넣는다 |
| `hooks/` | Claude 상태 훅 스크립트 (`claude-status.ps1` 또는 `claude-status.py`) |
| `provider-hooks/` | Codex 세션 시작 훅 스크립트 (`codex-session-start.cjs`) |
| `agy-links/` | 앱의 agy 플러그인 훅이 세션마다 쓰는 `<sessionId>.json`(지금 대화 id·세대·시각). 앱은 세션이 실행된 뒤에 쓰인 것만 읽어 세션을 대화에 연결한다 |
| `provider-status/` | 훅이 남기는 세션별 상태 파일. 임시 파일에서 원자적으로 교체된다 |
| `session-turns/` | 세션별 마지막 요청(`<sessionId>.prompt.json`)과 답변(`<sessionId>.reply.json`). Claude·Codex 훅과 앱의 agy 플러그인이 남긴다. 요청은 4,000자, 답변은 12,000자까지만 남기고 임시 파일에서 원자적으로 교체된다. 사라진 세션의 파일은 14일 뒤 지운다 |
| `handoff/local.json` | 세션별 마지막 턴과 git 요약(브랜치·HEAD·변경 파일 50개까지·ahead/behind·origin, 주소의 사용자 정보는 지움). 턴 파일과 git에서 다시 만들 수 있는 캐시다. 닫힌 세션은 14일 보존하고 최대 200개 |
| `handoff/published.json` | Drive에 마지막으로 올린 내용의 해시 캐시. 바뀐 파일만 다시 올리는 데 쓴다. 지워도 되고, 지우면 다음 발행 때 전부 다시 올린다 |
| `claude-settings.json` | 위 훅만 얹은 Claude 설정 오버레이 |
| `bin/` | jk-coding-cli 클라이언트와 명령 shim. 앱이 띄운 세션의 PATH 앞에 붙는다 |
| `usage-snapshot.json` | 마지막으로 읽은 Claude·Codex·Antigravity 구독 사용량(퍼센트·초기화 시각·플랜). 토큰은 담지 않는다 |
| `duet-watch.json` | Duet 커밋 수신이 레포별로 이미 알린 커밋 SHA(최근 300개)와 마지막 겹침. 지우면 다음 확인 때 그때 있던 커밋을 기준으로 삼고 다시 알리지 않는다. 레포 쪽에는 아무것도 쓰지 않는다 |

## 설정 프로필 — Google Drive

설정 › PC · 프로필의 **내보내기**는 `<Google Drive>\_config\multi-cli-work\profile.json`(다른 위치도 고를 수 있다)에
설정·구분·업무 프로젝트·폴더 목록·태그를 쓴다. 경로는 `dev/…`·`data/…`·`drive/…`·`home/…` 논리 경로로 적고,
어느 루트에도 속하지 않는 경로만 절대경로로 남긴다. 원격 설정·`pcRoots`·비서 우편함 폴더는 넣지 않는다.
**불러오기**는 미리보기 뒤 병합만 한다 — 지우는 것은 없고, 이 PC에 없는 폴더는 건너뛴다.

업무 프로젝트와 드라이브 폴더의 연결은 저장하지 않는다. 이름이 같은 프로젝트 폴더를 매번 찾아 쓴다.
프로젝트 폴더는 최상위(`<drive>\R_DOTORI`)이거나, 코드가 같은 최상위 채널 폴더 바로 안
(`<drive>\D_수행프로젝트\D_DOTORI`)이다. 이름이 같은 폴더가 없으면 접두어만 다른 폴더가 딱 하나일 때
그 폴더로 잇는다 — 드라이브 루트의 접두어를 바꿔도(`R_DOTORI` → `D_DOTORI`) 업무 프로젝트 이름을 고치기
전까지 연결이 끊기지 않는다. 드라이브 안의 문서 폴더가 사라졌으면 새 자리로 옮겨 달기를 제안한다.

접두어 체계를 바꾼 뒤에는 사이드바 "프로젝트" 머리의 **드라이브 이름에 맞추기**로 업무 프로젝트를 한 번에 고친다.
위 규칙으로 찾은 폴더를 표로 보여 주고(못 찾은 것은 직접 고른다), 고른 것만 이름·구분·폴더 경로·표시 이름을
드라이브에 맞춘다. 접두어가 같은 업무 프로젝트는 한 구분으로 모인다. 구분 이름은 지금 그 코드를 쓰는 구분이 있으면
그 이름이고, 없으면 `<drive>\README.md`의 접두어 표(``| `D_` | 이름 — 설명 |``)에서 읽는다. 표의 이름이 기존 구분
이름으로 시작하면(`개인` → `개인 비공개`) 그 구분의 코드만 옮긴다. 적용 전에 표에서 고칠 수 있다.
드라이브의 파일과 폴더는 바꾸지 않는다. 설정 → 업무 프로젝트 → 폴더 순서로 저장하므로, 중간에 실패하면 다시
실행해 남은 것을 이어서 맞춘다.

## 하네스 목록 — Google Drive

하네스 창의 **이 PC 목록을 Drive에 올리기**를 켜면(기본 꺼짐) `<Google Drive>\_config\multi-cli-work\harness\<PC id>.json`에
이 PC의 목록을 쓴다. 앱 시작 1분 뒤, 6시간마다, 설치를 마친 뒤에 다시 만든다. 내용이 같으면 하루에 한 번만 새로 쓴다.
끌 때 이 파일을 지울지 고른다.

Drive 폴더 하나가 사용자 한 명의 구분이다. 처음 켤 때 같은 폴더에 `_space.json`(임의의 id 하나, 계정 정보 없음)을 만들고, 이 PC는
그 id를 기억한다. 연결된 Drive의 id가 다르거나 파일이 없으면 올리지 않고 멈추며, 하네스 창에서 내용을 보고 다시 켜야 그
Drive에 올린다. 원래 Drive로 돌아오면 저절로 이어진다. 같은 Google 계정을 함께 쓰거나 이 폴더를 공유한 사람끼리는 서로의
목록이 보인다.

- 올리는 것: 켜진 플러그인과 마켓플레이스, MCP 서버(명령·주소), `npx skills`로 깐 스킬, 앱이 아는 도구·패키지 중 이 PC에
  있는 것, 관리 키의 CLI 설정과 git 설정, 전역 `CLAUDE.md`·`AGENTS.md`, PowerShell 프로필.
- 값을 올리지 않는 것: MCP 환경 변수와 헤더(이름만), 인증 정보로 보이는 것이 든 항목, 이 PC의 절대경로나 이메일이 든 설정과
  MCP, `localhost` MCP. 빠진 항목은 이름과 이유만 남긴다. 전역 문서는 인증 정보로 보이는 섹션만 빼고 그대로 올린다.
- 읽는 쪽은 형식을 검사하고, 도구·패키지의 설치 명령은 Drive가 아니라 앱에 든 목록에서 가져온다.

| 경로 | 내용 |
|---|---|
| `userData/harness.json` | 올리기를 켰는지와 켠 Drive의 id. PC마다 다르고 프로필로 옮기지 않는다 |
| `~/.harness-manager/pc-cache/` | 비교하려고 풀어 둔 다른 PC의 목록. 지워도 다시 만든다 |
| `~/.harness-manager/backups/` | 하네스 적용이 파일을 바꾸기 전의 원본 |
| `~/.harness-manager/logs/install/` | 설치 기록 |

## 내 문서 검색 — qmd

하네스 창에서 설치하는 로컬 검색 서버다. 설정 › PC · 프로필의 **이 PC의 구분**이 개인일 때만 설치·시작·갱신·저장을 한다.
이 구분은 PC마다 다르고 프로필로 옮기지 않는다. 멈춤과 제거는 구분과 상관없이 할 수 있다.

- 원본 폴더는 읽기만 한다. 사본·색인·모델은 `%LOCALAPPDATA%\qmd-kb` 안에만 둔다. 서버는 이 PC(`localhost:8181`)에서만 쓴다.
- 실행하는 스크립트와 qmd 버전은 앱에 든 것뿐이다. Drive에서는 설정값만 읽고, 원본은 Drive 안의 폴더만 받는다.
- `<Google Drive>\_config\multi-cli-work\harness\services\qmd.json`: 원본 폴더(`drive/…` 논리 경로), 제외 낱말, 허용 목록.
  **설정을 Drive에 저장**을 눌러야만 쓴다. 이 폴더를 공유한 사람에게는 이 내용이 보인다.
- 설치가 이 PC에 더하는 것: 예약 작업 `qmd-kb`(로그인 1분 뒤 시작, 관리자 권한 없음), Claude·Codex의 MCP `qmd`, 전역
  `CLAUDE.md`·`AGENTS.md`의 `USER:QMD` 블록. 이름이 같은 다른 예약 작업이나 MCP가 있으면 덮어쓰지 않고 멈춘다.
- 제거는 서버 → 예약 작업 → MCP → 안내 블록 → 폴더 순서로 지운다. 폴더 안 `backup`은 `~/.harness-manager/backups/`로 옮긴다.
  원본 문서와 Drive에 저장한 설정은 남는다.

## Drive에 올라가는 세션 기록

설정 › PC · 프로필 › "다른 PC와 이어 가기"의 **Drive 발행**이 켜져 있으면(기본값) 이 PC의 세션 요약을
`<Drive>\_config\multi-cli-work\pcs\<hostId>\`에 쓴다. PC 요약은 `pc.json`, 세션별 인계 파일은
`handoffs\<sessionId>.json`이다. 다른 PC는 같은 위치의 자기 것이 아닌 폴더를 읽어 홈 화면에 보여 준다.
`<Drive>`는 "이 PC의 루트"에 지정한 Google Drive 폴더이고, 비우면 자동 탐지한 경로를 쓴다.

**올라가는 것**
- PC 이름, 앱 버전
- 세션 이름·종류, 프로젝트 이름·경로
- 마지막 요청(4,000자)·답변(12,000자) 발췌
- 브랜치·HEAD·remote URL(사용자 정보 제거됨)·ahead/behind
- 변경 파일 경로(50개까지)

**올라가지 않는 것**
- 토큰·자격 증명
- 트랜스크립트 전체
- 터미널 스크롤백
- 파일 내용

> 답변 발췌에 회사 코드나 내부 정보가 섞일 수 있다. Drive 공유 설정을 확인한다.

**이어받기 기록 (`claims.json`).** 다른 PC 세션을 상세 창의 "이 PC에서 이어받기"로 이 PC에서 열면,
이어받은 이 PC의 폴더 `pcs\<hostId>\claims.json`에 한 줄을 남긴다. 다른 PC의 폴더에는 쓰지 않는다.
- 올라가는 것: 원래 PC의 hostId와 세션 id, 이어받은 시각, 그 세션의 마지막 활동 시각. 이것뿐이다.
- 올라가지 않는 것: 프로젝트 이름·경로, 요청·답변, 브랜치, 이 PC의 폴더 경로.
- 세션마다 가장 최근 1건만 두고, 30일 지난 기록은 지우며, 모두 200건까지 둔다. 파일이 깨져 있으면 빈 목록에서 다시 쓴다.
- 모든 PC가 이 파일을 읽어 `<PC>에서 M/D HH:mm 이어받음` 배지를 보인다. 원래 세션이 그 뒤에 더 진행됐으면 " · 이후 갱신됨"이 붙는다.
- "Drive 발행"이 꺼져 있으면 이어받기는 되지만 `claims.json`은 쓰지 않는다. "이 PC 기록 지우기"는 이 파일도 함께 지운다.

이어받기는 브랜치를 바꾸거나 clone·commit하지 않는다. 세션을 열기 직전에 그 폴더 하나만 레포 최신화와 같은
규칙(`fetch --prune` 뒤 `merge --ff-only @{u}`)으로 최신화하고 최대 10초까지 기다린다. 결과는 첫 프롬프트의
"## 이 PC 상태"에 적고, 10초가 넘으면 "최신화 확인 못 함"으로 적는다.

**프로젝트별로 빼는 법.** 업무 프로젝트 상세의 "다른 PC와 이어 가기" › "이 프로젝트 세션은 Drive에 발행하지 않음"을
켠다. 그 업무 프로젝트에 속한 폴더의 세션은 `pc.json`에서 빠지고, 이미 올라간 `handoffs\<sessionId>.json`은
다음 발행 때 지운다. 환자 데이터처럼 이 PC 밖으로 나가면 안 되는 자료를 다루는 프로젝트에 켠다. 업무 프로젝트에
속하지 않은 폴더의 세션은 그대로 올라간다. 제외 목록은 `settings.json`의 `handoff.excludedWorkProjects`에 업무
프로젝트 id로 남는다.

**끄는 법.** 설정 › PC · 프로필 › "다른 PC와 이어 가기" › "Drive 발행"을 끈다. "턴 기록"은 로컬 기록
(`session-turns/`)을 따로 켜고 끈다. 끄는 순간 이 PC 요약(`pc.json`)에만 `online: false`를 한 번 더 쓰고,
세션 내용은 새로 올리지 않는다.

**지우는 법.** "Drive 발행"을 끈 뒤 같은 절의 "이 PC 기록 지우기"를 누른다. 이 PC의
`pcs\<hostId>` 폴더만 지우며 다른 PC의 폴더는 건드리지 않는다. 지운 파일은 Drive 휴지통으로 간다.

이 설정은 내보내는 설정 프로필에 들어가지 않는다. 예외로 프로젝트별 제외 표시는 업무 프로젝트와 함께 옮겨지고,
불러오기는 제외를 켜기만 하고 이 PC에서 켜 둔 제외를 끄지 않는다.

## 외부 설정에 남기는 것

| 경로 | 내용 |
|---|---|
| `~/.codex/multi-cli-work.config.toml` | Codex 프로파일 레이어. 앱이 띄운 세션만 이 프로파일을 쓰므로 사용자의 기존 Codex 설정은 건드리지 않는다 |
| `~/.gemini/config/plugins/multi-cli-work/` | Antigravity(agy) 플러그인. 앱이 시작할 때마다 다시 쓴다. SessionStart·Stop 훅(대화 연결, 업무 프로젝트 브리프, 턴 기록)과 jk MCP 서버를 담는다. 앱이 띄운 agy 세션(환경 변수 `MULTI_CLI_WORK_SESSION_ID`)에서만 동작하고, 앱 밖에서 띄운 agy에서는 아무것도 하지 않으며 도구도 내놓지 않는다. 사용자의 `mcp_config.json`·`config.json`은 건드리지 않는다. 지우면 다음 시작 때 다시 생긴다 |

Claude 쪽도 같은 원칙이다. 사용자의 `~/.claude/settings.json`을 고치지 않고, `userData`에 둔
오버레이를 앱이 띄운 세션에만 지정한다. 예외는 하네스 창의 **적용**뿐이다. 사용자가 고른 항목에 한해 관리 키와
같은 제목의 섹션만 바꾸고, 원본을 먼저 백업한다.

## 플랫폼별 동작

**Linux PATH 탐색.** GUI에서 실행하면 데스크톱 환경이 물려주는 PATH에 `~/.local/bin` 같은 경로가
빠져 있어 CLI를 못 찾는 일이 잦다. 그래서 `/bin/bash --login`으로 로그인 셸의 PATH를 최대 3초 동안
읽는다. 실패하거나 시간이 지나면 상속 PATH + `~/.local/bin` + `/usr/local/bin` + `/usr/bin` + `/bin`을
쓴다 — 셸 시작 스크립트가 멈춰도 앱은 뜬다. Windows는 이 탐색을 하지 않는다.

**제어 서버.** jk-coding-cli가 앱에 말을 거는 통로다. Windows는 named pipe(`\\.\pipe\...`),
Linux는 실행할 때마다 새로 고르는 `127.0.0.1` 루프백 TCP 포트를 쓴다. endpoint와 토큰은 앱이 직접
띄운 자식 세션의 환경변수로만 전달되므로 다른 프로세스는 주소를 알 수 없다. 요청은 한 줄 JSON이고
1MiB를 넘으면 끊는다.

**상태 훅.** Claude 훅은 Windows에서 PowerShell, Linux에서 Python 3 스크립트로 생성된다.
Ubuntu DEB가 `python3`를 의존성으로 선언하는 이유다. Codex 훅은 양쪽 모두 Electron을 Node로
실행해 돌린다.
