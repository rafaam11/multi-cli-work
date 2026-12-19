# Antigravity CLI(agy) 지원 설계

작성 2026-12-19. 대상 agy 1.6.1(Windows, `%LOCALAPPDATA%\agy\bin\agy.exe`).

## 목적

Claude Code·Codex처럼 Antigravity CLI도 내장 CLI로 지원한다. 사용자가 요구한 것은 세 가지다. ① 새 세션 목록에서 바로 띄운다 ② 공식 로고를 쓴다 ③ yolo 모드가 있으면 기본으로 켠다. 범위는 "전체 동급"으로 정했다(상태·제목·재개·jk·사용량·시작 프로필·PR 리뷰·하네스).

## 실기 확인 결과 (node-pty로 agy를 띄워 원시 출력을 덤프)

| 항목 | 결과 | 반영 |
|---|---|---|
| yolo | `--dangerously-skip-permissions` | 항상 붙인다 |
| 상태 보고 | `ESC ] 7501 ; state=<s>:app=antigravity[:kind=..][:title=<b64>][:msg=<b64>] BEL`. state는 idle·working·blocked·done·error | `osc7501` 상태 어댑터 |
| 상태 보고 켜기 | agy는 시작할 때 `OSC 7501;?`로 터미널에 지원 여부를 묻고, 답이 없으면 보고하지 않는다. `AGY_CLI_OSC7501=on`이면 묻지 않고 보고한다 | 세션 환경 변수로 켠다 |
| 시작 직후 | `blocked:kind=auth`(로그인 확인)가 잠깐 오고 곧 `idle` | 첫 턴 전의 auth blocked는 무시한다. 승인 대기 알림이 매번 뜨는 것을 막기 위해서다 |
| 턴 끝 | `done` 다음에 `idle` | 둘 다 입력 대기로 본다. 첫 턴 전 `idle`만 그냥 idle |
| 대화 제목 | 모든 보고의 `title`(base64 UTF-8) | 세션 제목으로 바로 반영한다(트랜스크립트 폴링 없음) |
| 대화 id | 앱이 지정하는 플래그 없음(provider-assigned). 종료 시 `agy --conversation=<uuid>` 출력 | 종료 footer를 읽는다 |
| 실행 중 대화 id | `~/.gemini/antigravity-cli/conversations/<uuid>.db`(SQLite, protobuf blob)가 첫 프롬프트에 생기고, 작업 폴더 `file:///C:/…`를 길이 접두 protobuf 문자열로 담는다 | 실행 뒤 새로 쓰인 `.db` 중 같은 폴더를 담은 것이 정확히 하나면 연결한다. 둘 이상이면 추측하지 않고 footer를 기다린다 |
| 재개 | `--conversation <id>` | resumeArgs |
| 대화 분기 | 대응 기능 없음 | 분기 메뉴를 내지 않는다 |
| Shift+Enter | ESC CR이 줄바꿈(제출 안 됨) | `alt-enter` |
| 폴더 신뢰 창 | "Do you trust the contents of this project?" | 기존 첫 실행 대화 감지 패턴이 이미 잡는다 |
| MCP·훅 | 전역 `~/.gemini/config/mcp_config.json` 또는 플러그인의 `mcp_config.json`·`hooks.json`만. `--settings`에는 MCP·훅 키가 없다 | 앱 전용 플러그인(아래 "3단계 결정") |
| 사용량 | `agy usage --json` → `command.data.groups[].buckets[]`(`window` 5h·weekly, `remaining_fraction`, `reset_time`) | 2단계 |
| 모델·추론 | `--model <id>`, `--effort none…max` | 2단계(시작 프로필) |

## 대화 id를 찾지 못한 세션

Antigravity는 첫 프롬프트 전에는 아무것도 저장하지 않고, 모든 대화를 자체 `/resume` 목록에 남긴다. 그래서 id를 모르는 세션의 재개(자동 재개 포함)는 거부하지 않고 새 대화로 시작한다. Codex처럼 고르기 화면을 띄우지 않는다.

## 실행 파일

Windows에서는 앱이 상속받은 PATH를 쓰므로, agy 설치 전에 켠 앱은 agy를 못 찾는다. PATH에 없으면 설치 기본 위치 `%LOCALAPPDATA%\agy\bin\agy.exe`를 본다.

## 로고

Google Antigravity 보도 자료의 단색 아이콘(`antigravity-icon__one-color.svg`)을 `currentColor`로 쓴다. 강조색은 컬러 버전의 파랑 `#3186ff`. 상표 고지는 `THIRD_PARTY_NOTICES.md`.

## 2단계 결정

- **사용량**: 할당량이 모델 그룹별(Gemini / Claude·GPT)로 따로 있어 `UsageWindow`에 선택 필드 `group`을 더했다. 타이틀바 고리와 이력 차트는 창 종류(5시간·주간)마다 한도에 가장 가까운 그룹 하나를 보여 주고, 펼친 창에는 그룹별 줄을 모두 보여 준다. 90% 알림은 그룹마다 따로 낸다.
- **사용량을 읽는 때**: `agy usage --json`은 agy 프로세스를 띄워 서버에 묻는다. 그래서 Claude와 달리 앱 시작 때도 묻지 않고 **agy 세션이 살아 있을 때만** 5분마다(그리고 게이지를 펼칠 때) 묻는다. 그 사이에는 저장된 마지막 값을 보여 준다. 설치만 하고 앱에서 쓰지 않는 사람의 앱 시작마다 agy가 서버에 요청하지 않게 하려는 것이다.
- **저장 파일 호환**: `usage-snapshot.json`에 `agy` 키가 없으면(구버전 파일) 읽지 않은 것으로 본다.
- **시작 프로필**: `--model=<id>`, `--effort=<none…max>`. agy는 Go 플래그라 `=` 형식을 받는다. 구버전(v1.80 이하)은 `launchProfiles`에서 모르는 CLI를 만나면 `workbench-state.json` 전체(프롬프트·초안 포함)를 거부하므로, agy 프로필은 구버전이 무시하는 `extraLaunchProfiles`에 따로 쓴다. 되돌리면 agy 프로필만 사라지고 나머지는 그대로 열린다.
- **PR 리뷰**: 리뷰는 새 작업 폴더에서 열리고 agy는 거기서 폴더 신뢰 창을 먼저 띄운다. 실기 확인 결과 바로 붙여 넣은 리뷰 프롬프트는 신뢰 창에서 버려지고 창은 "Yes"에 머문다(종료되지 않음). 사용자가 Enter로 신뢰한 뒤 기존 "다시 채우기"로 넣는다. 전역 `trustedWorkspaces`를 앱이 고치지는 않는다.
- **진행 중 리뷰 기록**: 구버전은 리뷰 기록의 `agent: "agy"`를 거부한다. agy 리뷰가 진행 중일 때 되돌리는 경우에만 해당해 따로 나누지 않았다.
- **프롬프트 작업대**: CLI 범위에 Antigravity를 더했다. 슬래시 명령 도우미는 agy 명령 목록을 확인하지 못해 넣지 않았다.
- **시스템 지도**: 노트 이름이 `antigravity`인 노드에 실행 중 agy 세션 수와 로고를 붙인다.

## 3단계 결정 — 앱 전용 agy 플러그인

agy는 세션마다 MCP 설정이나 훅 파일을 받는 플래그가 없고, 사용자 루트(`~/.gemini/config/`)나 작업 폴더의 `.agents/`에 있는 플러그인에서만 MCP 서버와 훅을 읽는다. 사용자가 "전용 플러그인 설치"를 골랐다(2026-12-19). 앱은 시작할 때마다 `~/.gemini/config/plugins/multi-cli-work/`를 다시 쓴다. 사용자의 `mcp_config.json`·`config.json`·`settings.json`은 건드리지 않는다. Codex 홈의 `multi-cli-work.config.toml` 프로필과 같은 자리다.

| 파일 | 하는 일 |
|---|---|
| `plugin.json` | 이름 `multi-cli-work` |
| `hooks.json` | SessionStart·Stop → `agy-hook.cmd`(Unix는 `agy-hook.sh`) |
| `agy-hook.cmd` | 세션 변수 `MULTI_CLI_WORK_SESSION_ID`가 없으면(앱 밖에서 띄운 agy) 입력을 버리고 `{}`만 낸다. 있으면 앱 실행 파일을 node 모드(`ELECTRON_RUN_AS_NODE=1`)로 `agy-hook.cjs`에 돌린다 |
| `agy-hook.cjs` | SessionStart: 대화 id를 `userData/agy-links/<세션 id>.json`에 쓰고, 업무 프로젝트 브리프를 `injectSteps`의 `systemMessage`로 넘긴다. Stop: 같은 연결 파일, 그리고 턴 기록(`provider: "agy"`, 프롬프트는 `lastUserInput`, 답은 트랜스크립트 JSONL의 마지막 `PLANNER_RESPONSE`, 취소는 `Interrupt`) |
| `mcp_config.json` | 서버 `jk` = 앱 실행 파일 + `jk-mcp-entry.cjs` |
| `jk-mcp-entry.cjs` | 세션 변수와 `MULTI_CLI_WORK_JK_MCP_SCRIPT`(앱이 jk를 켠 agy 세션에만 준다)가 없으면 바로 끝난다(도구 없음). 있으면 `userData/bin/jk-mcp.js`를 그대로 돌린다 |

실기 확인(agy 1.6.1):
- 플러그인의 훅과 MCP 서버는 그 플러그인을 읽은 agy 프로세스의 환경 변수를 그대로 받는다. 두 세션을 동시에 띄워도 각자 자기 값을 받았다. 그래서 세션 구분은 환경 변수로 충분하다.
- SessionStart 훅이 대화 id를 바로 준다. 앱은 이 연결 파일을 먼저 보고(실행 뒤에 쓰인 것만), 없으면 `.db` 폴더 검색과 종료 footer로 간다. 이미 연결된 세션도 계속 물어서 agy 안에서 `/resume`으로 바꾼 대화를 따라간다.
- 브리프 주입: `{"injectSteps":[{"systemMessage":{"systemMessage":…}}]}`로 넘긴 브리프를 agy가 답에 썼다. 한글은 `\uXXXX`로 내보내 코드 페이지 문제를 피한다.
- 훅은 플러그인 폴더에서 `cmd /c`로 돈다. 하지만 `NoDefaultCurrentDirectoryInExePath`가 켜진 환경에서는 cmd가 현재 폴더의 `agy-hook.cmd`를 찾지 않아 실패했다. 명령은 `.\agy-hook.cmd`로 쓴다.
- jk: agy가 `multi-cli-work_jk/jk_list`를 불러 앱의 세션 목록을 받았다.
- 앱 밖에서 띄운 agy에서는 러너가 `{}`, jk 진입점이 종료 코드 0으로 바로 끝난다. 바로 끝나는 MCP 서버는 agy 화면에 오류를 내지 않았다.

격리 인스턴스(`MULTI_CLI_WORK_USER_DATA`)는 `MULTI_CLI_WORK_GEMINI_CONFIG_DIR`로 지정받은 곳에만 쓰고, 다른 앱 실행 파일이 쓰는 플러그인은 그 실행 파일이 남아 있는 한 바꾸지 않는다(Codex 프로필과 같은 규칙). 턴 기록의 `provider: "agy"`는 구버전이 읽지 않고 건너뛴다(되돌려도 안전).

세션 환경에서 앱이 실행마다 정하는 값(`MULTI_CLI_WORK_PROJECT_BRIEF`, `MULTI_CLI_WORK_JK_MCP_SCRIPT`)은 앱이 물려받은 값을 지운다. 다른 앱 인스턴스의 터미널에서 띄운 앱이 미분류 폴더 세션에 남의 브리프를 넘기던 문제(Claude·Codex 공통)도 같이 막힌다.

## 단계

1. 핵심 통합(이 문서의 표) — 완료
2. 사용량 게이지, 시작 프로필(모델·추론), PR 리뷰, 프롬프트 작업대·시스템 지도 — 완료
3. 앱 전용 플러그인(jk·대화 연결·브리프·턴 기록), 문서 — 완료. 모바일은 CLI 이름을 앱의 목록에서 받아 따로 고칠 곳이 없었다. 하네스(설치·doctor)는 agy의 공식 설치 경로를 확인하지 못해 넣지 않았다. 편집 파일 추적은 트랜스크립트 단계 형식을 더 본 뒤 정한다

v1.81.0으로 배포했다.
