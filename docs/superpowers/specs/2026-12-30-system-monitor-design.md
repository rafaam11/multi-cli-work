# 표시줄 시스템 상태와 프로세스 목록 — 설계·계획

## Context

에이전트 세션을 여럿 돌리다 보면 PC가 느려지는데, 무엇이 먹고 있는지 보려면 MCW를 떠나 작업 관리자를 열어야 한다. 범인은 네 부류다(사용자 답변): 세션이 띄운 프로세스, 웨일·크롬 같은 브라우저, 세션이 끝난 뒤 남은 고아 프로세스, 그리고 평소에도 상태를 늘 보고 싶다는 필요.

표시줄은 이미 사용량 게이지 때문에 좁다. 그래서 사용량은 5시간 한도만 남기고, 그 자리에 CPU·RAM을 둔다. 누르면 점유율 순 목록이 나오고 거기서 바로 끈다.

## 정해진 것

사용자가 고른 것:

- 사용량: 표시줄에는 5시간만. 주간은 경고 수준(60% 이상 사용 — 지금 게이지가 주황으로 바뀌는 기준)일 때만 표시줄에 나타난다. 눌러서 나오는 창은 지금처럼 전부 보인다.
- 표시줄에는 CPU·RAM만 항상 보인다. GPU는 목록 창 안에서만 보인다.
- CPU·RAM 모양은 사용량 게이지와 같은 막대.
- 목록은 앱별 한 목록이고 점유율 순이다. MCW 세션이 띄운 것은 세션 이름으로 묶여 같은 목록에 섞이고, 고아에는 표시가 붙는다.
- 브라우저는 프로세스 단위까지만 편다(탭 제목 없음, 확장 프로그램 설치 없음).
- 강제 종료는 같은 자리를 한 번 더 눌러 확인한다.

내가 정한 것(틀리면 고친다):

- Windows 전용. 다른 OS에서는 표시가 숨는다.
- 폰 화면에는 넣지 않는다.
- 설정에 켜고 끄는 항목 하나(`systemMonitor.enabled`, 기본 켜짐).
- 막대는 "쓴 양"만큼 찬다(사용량 게이지는 "남은 양"이라 반대다). 색 기준은 같은 함수 `gaugeLevel`(60 주황, 85 빨강)을 쓴다.
- 5시간 한도가 없는 제공자는 가진 한도 중 가장 빠듯한 것을 보인다(아무것도 안 보이는 것보다 낫다).
- RAM은 작업 집합(working set) 기준. 작업 관리자의 값과 조금 다를 수 있다.
- Windows 핵심 프로세스와 MCW 자신에는 종료 버튼이 없다.

## 접근

| 방법 | 내용 | 판단 |
|---|---|---|
| **A. 섞어 쓰기 (선택)** | 표시줄 수치는 main이 Node `os`로 직접 읽는다. 목록과 GPU는 창을 연 동안만 PowerShell 도우미가 읽는다. | 평소 부담이 거의 없다. 표시줄에 GPU가 없다. |
| B. 상주 도우미 | PowerShell 도우미를 늘 띄워 GPU까지 표시줄에. | 감시 기능이 늘 수십 MB와 CPU를 쓴다. |
| C. `systeminformation` | npm 패키지. | Windows에선 호출마다 PowerShell을 띄우고 프로세스별 GPU가 없다. 의존성만 는다. |

탭 제목은 조사 끝에 뺐다. 디버깅 포트는 Chrome 136부터 평소 프로필에서 무시되고(이 PC는 159), `chrome.processes` 확장 API는 Dev 채널 전용이다. 동반 확장으로 맞추는 길(`--renderer-client-id`)이 남아 있지만 사용자가 프로세스 단위로 충분하다고 했다.

## 설계

### 1. 사용량 게이지 (작은 변경)

- `src/shared/usage-types.ts`에 `barWindows(windows)` 추가: `tightestWindows` 결과에서 5시간을 남기고, 주간은 `usedPercent >= 60`일 때만 남긴다. 5시간이 없으면 가장 빠듯한 한 개.
- `src/renderer/src/UsageGauge.tsx`의 표시줄 버튼(111~124행)만 `barWindows`로 바꾼다. `aria-label`과 팝오버는 그대로 전부 말한다.

### 2. 표시줄 CPU·RAM

- main `src/main/system-monitor/system-totals.ts`: 2초마다 `os.cpus()` 누적 시간의 차이로 CPU %, `os.totalmem()/freemem()`으로 RAM %를 계산한다. 창이 최소화·숨김이면 멈춘다.
- IPC: `system:totals`(현재 값), `system:totals-changed`(push). 사용량과 같은 통로다(`ipc.ts` 768행 부근, `ipc-gateways.ts`의 `UsageGateway`, `preload/index.ts` 291행, `runtime.ts`의 `sendToMainWindow`).
- renderer `SystemGauge.tsx` + `app/use-system-monitor.ts`: `usage-meter` 모양을 그대로 쓴 막대 둘("CPU 23%", "RAM 61%"). `TitleBar`에 `systemGauge` prop을 추가해 `usageGauge` 옆에 둔다.

### 3. 프로세스 목록 창

누르면 팝오버가 열리고, 그때 main이 도우미를 띄운다. 닫으면 도우미를 끈다.

- **도우미** `process-sampler.ts`: `powershell -NoProfile -NonInteractive`를 하나 띄워 2초마다 JSON 한 줄을 내보낸다.
  - 프로세스: `Win32_Process`의 PID, 부모 PID, 이름, 생성 시각, 커널·사용자 시간, 작업 집합. CPU %는 Node 쪽에서 시간 차이로 계산한다.
  - 명령줄: 새로 나타난 PID만 한 번 읽어 캐시한다(Chromium의 `--type=` 판별용).
  - GPU: `\GPU Engine(*)\Utilization Percentage`를 PID별로 모은다. 첫 읽기에 3.7초 걸리는 것을 확인했으므로, 카운터를 계속 열어 두는 방식으로 만들고 실제 주기를 잰다. GPU가 없거나 카운터가 없으면 그 열만 뺀다.
- **묶기** `process-groups.ts`(순수 함수, 테스트 대상):
  1. MCW 세션: 살아 있는 세션의 `pid`(`terminal-coordinator`의 세션 목록) 아래 자손 전부 → "세션 이름 · 에이전트" 한 줄.
  2. 그 밖: 실행 파일이 같은 프로세스 나무를 앱 한 줄로 합친다.
  3. 고아 추정: 부모가 죽었고, 살아 있는 세션 아래도 아니며, 개발 도구 이름(node·python·bun·deno·cargo·go·java·git 등)인 것에 "고아 추정" 표시. 세션을 닫을 때 그 세션의 자손을 기록해 두었다가 남아 있으면 "○○ 세션이 남김"으로 확정 표시한다.
  4. 정렬: 기본 CPU 순. 열 머리를 눌러 RAM·GPU 순으로 바꾼다.
- **한 겹 더**: 줄을 펴면 안쪽 프로세스가 점유율 순으로 나온다. Chromium 계열(브라우저와 Electron 앱 전부)은 명령줄로 종류를 붙인다 — 본체 / 탭·페이지(`renderer`) / 확장 프로그램(`--extension-process`) / GPU / 네트워크·오디오·저장소(`--utility-sub-type`) / 기타.
- 창 위쪽에 CPU·RAM·GPU 전체 수치를 한 줄로 둔다.

### 4. 강제 종료

- `process-kill.ts`: 프로세스 하나는 `taskkill /pid N /f`, 묶음은 `/t`를 붙인다(`harness/install/exec.ts` 91행과 같은 방식).
- 끄기 전에 main이 PID와 생성 시각이 목록에서 본 것과 같은지 다시 확인한다(PID가 재사용된 다른 프로세스를 죽이지 않도록).
- 세션 묶음 줄의 종료는 `taskkill`이 아니라 기존 세션 종료 경로를 쓴다. 안쪽 자식은 하나씩 끌 수 있다.
- 버튼 없음: PID 4 이하, `csrss`·`wininit`·`winlogon`·`services`·`lsass`·`smss`·`dwm`·`explorer`·`MsMpEng`·`Registry`·`Memory Compression`, MCW 본체와 그 내부 프로세스.
- 두 번 눌러 확인: 첫 번에 버튼이 "정말 종료?"로 바뀌고 3초 뒤 되돌아온다. 묶음이면 "N개 모두 종료?".
- 실패(관리자 권한 프로세스 등)하면 그 줄에 "권한이 없어 끌 수 없습니다"를 보인다.

### 5. 설정

`src/shared/settings-types.ts`에 `systemMonitor: { enabled: boolean }`, `settings/tabs/BasicTabs.tsx`의 사용량 항목 옆에 스위치, `settings-index.ts`에 검색어.

## 만드는 순서

각 단계는 테스트를 먼저 쓰고, 끝나면 main에 커밋한다(브랜치·워크트리 없음, 서브에이전트 파견 없이 직접, 커밋 전 팀 보드 확인).

1. 이 설계를 `docs/superpowers/specs/2026-12-30-system-monitor-design.md`로 옮겨 커밋.
2. 사용량 게이지 5시간만 (`barWindows`, `UsageGauge`, 기존 `UsageGauge.test.tsx` 갱신).
3. 타입 `src/shared/system-monitor-types.ts` + `system-totals.ts` + IPC + `SystemGauge` 막대 + 설정 스위치.
4. `process-groups.ts` 순수 로직(세션 묶기, 앱 묶기, 고아, Chromium 종류) — 고정 표본으로 테스트.
5. `process-sampler.ts` 도우미와 팝오버 목록. 여기서 도우미의 실제 부담(CPU %, 메모리, 주기)을 재서 보고한다.
6. `process-kill.ts`와 종료 버튼.
7. 문서(표시줄 설명이 있는 문서)와 e2e 갱신.

## 검증

- 단위: `npx vitest run --pool=threads` 대상 파일 — `usage-types`(barWindows), `process-groups`, `system-totals`, `process-kill`(보호 목록·PID 재확인), `SystemGauge`, `UsageGauge`, `TitleBar`.
- 타입: `npm run typecheck`.
- 실기(격리 인스턴스, 탐색용 Playwright 하네스):
  1. 표시줄에 5시간 게이지와 CPU·RAM 막대가 보이고, 작업 관리자 값과 대략 맞는다.
  2. 세션에서 `node -e "while(true){}"`를 돌리면 그 세션 줄이 목록 맨 위로 오고, 펴서 그 node만 끄면 세션은 살아 있다.
  3. 크롬 줄을 펴면 본체·탭·GPU·확장으로 나뉘어 보이고, 탭 하나를 끄면 그 탭만 오류 화면이 된다.
  4. 세션을 닫은 뒤 남긴 프로세스에 "남김" 표시가 붙는다.
  5. 창을 닫으면 도우미 `powershell.exe`가 사라진다.
  6. `explorer`와 MCW 본체에는 종료 버튼이 없다.
- e2e: 표시줄 e2e가 새 게이지를 따라가게 고치고 `npm run test:e2e`의 관련 파일을 돌린다.
- 배포는 하지 않는다("배포 ㄱ"이 있을 때만).
