# 인앱 브라우저 (세션이 조종하는 브라우저) 설계

> 2026-12-31: 내장 뷰 방식은 실제 Chrome을 조종하는 방식으로 바뀌었다. 지금 구현은
> `2026-12-31-real-chrome-browser-design.md`를 본다. 아래는 그 전의 기록이다.

2026-12-30. 사용자와 정한 내용과 구현하며 확인한 사실을 적는다.

## 왜

MCW 세션(Claude Code·Codex)이 웹 페이지를 직접 열어 조작하고 디버깅하게 한다. 그동안은 외부 도구
Aside CLI에 기댔고, 이 기능이 자리 잡으면 Aside를 지운다.

## 정한 것

사용자가 정했다:

- 용도는 개발 서버 디버깅이 주이고, 필요하면 다른 웹사이트도 연다. 사용자가 브라우저로 하던 일을
  세션이 대신 하므로 로그인이 유지돼야 한다.
- 평소에는 숨기고, 필요할 때만 MCW 패인으로 꺼내 본다.
- 앱에 내장한다. 새 npm 의존성 없이 Electron `WebContentsView`와 `webContents.debugger`(CDP)를 쓴다.
- localhost와 세션 폴더의 html은 자유, 그 밖의 사이트는 처음 열 때 한 번 승인하고 설정에 저장한다.
- 가벼워야 한다.

구현하며 정했다:

- 브라우저는 세션당 하나, 처음 `browser_*` 도구를 부를 때 만들고 세션이 끝나면 닫는다.
- 로그인은 앱 전용 영구 프로필 하나(`persist:agent-browser`)를 모든 세션이 같이 쓴다.
- 세션은 자기 브라우저만 조종한다. 페이지는 호출한 세션 id로만 찾고 인자로 받지 않는다.
- 스크린샷은 PNG 파일로 저장하고 경로를 돌려준다(MCP 응답은 텍스트만 유지).
- 사이트 허용 단위는 호스트 이름 그대로다(`*.example.com`은 설정 파일에서 손으로).
- 사용자가 패인 주소창에 직접 친 사이트는 그 세션에서 허용된 것으로 본다.

하지 않는다(v1): 폰에서 패인 보기·사이트 승인, 다운로드, 여러 탭, 확장 프로그램, 사용자 Chrome
프로필 가져오기, 카메라·위치·알림 권한(전부 거절).

## 검토한 방법

- **A. 앱 내장(채택)** — 의존성과 새 프로세스 종류가 없다. 화면 읽기 스크립트는 직접 짠다.
- **B. Playwright MCP** — 세션마다 node 프로세스가 더 뜨고, MCW 화면에 붙이려면 앱 전체에 원격
  디버깅 포트를 열어야 해서 다른 프로그램이 앱 본체까지 조종할 수 있게 된다.
- **C. 설치된 Edge/Chrome 조종** — 화면이 MCW 밖 창이라 패인으로 볼 수 없다.

## 확인한 사실 (Electron 43, 2026-12-30)

- 어느 창에도 붙지 않은 `WebContentsView`는 마우스 입력을 받지 않고 `Page.captureScreenshot`이
  끝나지 않는다. 그래서 숨은 `BaseWindow`에 붙여 둔다.
- 숨은 창의 뷰는 뷰포트가 0×0이고 `visibilityState`가 hidden이다. CDP의
  `Emulation.setDeviceMetricsOverride`(1280×800)와 `setFocusEmulationEnabled`를 주면 화면에 있는
  것처럼 동작한다. 패인에 나오면 뷰포트 고정을 풀어 패인 크기를 따른다.
- 한 번도 페이지를 열지 않은 뷰에 보낸 CDP 명령은 답이 오지 않는다. `about:blank`를 먼저 연다.
- 실제(trusted) 클릭은 `mouseMoved` 뒤 `mousePressed`(`buttons: 1`)·`mouseReleased`여야 먹는다.
- `backgroundThrottling: false`면 숨은 페이지의 타이머가 제 속도로 돈다.

## 구조

```
세션 ─ jk-mcp.js ─ 파이프 ─ handleControlCommand ─ browser-commands ─ AgentBrowser
렌더러 BrowserPane ─ IPC(agent-browser:*) ────────────────────────────┘
```

- `src/main/browser/origin-policy.ts` — 주소를 자유·승인 필요·금지로 나눈다. 메인 프레임 이동만 본다.
- `src/main/browser/agent-browser.ts` — 세션별 뷰의 수명, 숨김·표시, CDP, 로그 버퍼, 승인 대기.
- `src/main/browser/page-snapshot.ts` — 페이지 안에서 도는 개요·좌표 스크립트(번들러 도우미가
  섞이지 않게 소스 문자열로 둔다).
- `src/main/browser/browser-commands.ts` — 도구 인자 검증.
- `src/renderer/src/agent-browser.tsx` — 상태 저장소, 머리줄 지구본 버튼, 승인 띠, 브라우저 패인.

도구는 `browser_open` · `browser_snapshot` · `browser_click` · `browser_type` · `browser_key` ·
`browser_eval` · `browser_logs` · `browser_screenshot` · `browser_show` · `browser_close` 열 개다.
설정에서 끄면 새 세션의 MCP 서버가 이 도구들을 목록에서 빼고(`MULTI_CLI_WORK_BROWSER=0`), 이미 열린
세션이 불러도 앱이 거절한다.

## 남은 것

- **Google 로그인**: Google은 내장 브라우저의 로그인을 자주 거절한다. 사용자 에이전트 문자열에서
  `Electron/…`과 앱 이름은 뺐지만 실제 계정으로 확인하지 못했다. 사용자가 확인하기 전에는 Aside를
  지우지 않는다.
- 폰에서의 사이트 승인.
