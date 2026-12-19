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
| MCP | 전역 `~/.gemini/config/mcp_config.json` 또는 플러그인의 `mcp_config.json`만. `--settings`에는 MCP·훅 키가 없다 | jk는 세션 한정 주입이 불가하다. 전역 설정 변경이 필요해 사용자 확인 사항으로 남긴다 |
| 사용량 | `agy usage --json` → `command.data.groups[].buckets[]`(`window` 5h·weekly, `remaining_fraction`, `reset_time`) | 2단계 |
| 모델·추론 | `--model <id>`, `--effort none…max` | 2단계(시작 프로필) |

## 대화 id를 찾지 못한 세션

Antigravity는 첫 프롬프트 전에는 아무것도 저장하지 않고, 모든 대화를 자체 `/resume` 목록에 남긴다. 그래서 id를 모르는 세션의 재개(자동 재개 포함)는 거부하지 않고 새 대화로 시작한다. Codex처럼 고르기 화면을 띄우지 않는다.

## 실행 파일

Windows에서는 앱이 상속받은 PATH를 쓰므로, agy 설치 전에 켠 앱은 agy를 못 찾는다. PATH에 없으면 설치 기본 위치 `%LOCALAPPDATA%\agy\bin\agy.exe`를 본다.

## 로고

Google Antigravity 보도 자료의 단색 아이콘(`antigravity-icon__one-color.svg`)을 `currentColor`로 쓴다. 강조색은 컬러 버전의 파랑 `#3186ff`. 상표 고지는 `THIRD_PARTY_NOTICES.md`.

## 단계

1. 핵심 통합(이 문서의 표) — 완료
2. 사용량 게이지, 시작 프로필(모델·추론), PR 리뷰, 프롬프트 작업대·시스템 지도
3. 하네스(설치·doctor), 턴 기록·편집 파일 추적(SQLite 조사 결과에 따라), 모바일, 문서
