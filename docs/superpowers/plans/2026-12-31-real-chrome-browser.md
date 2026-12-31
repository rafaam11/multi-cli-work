# 세션 브라우저를 실제 Chrome으로 바꾸기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 세션의 `browser_*` 도구가 내장 Electron 뷰 대신 전용 프로필의 실제 Chrome(없으면 Edge)을 조종하게 바꿔, 사용자가 한 번 로그인한 구글 사이트를 세션이 로그인된 채로 연다.

**Architecture:** MCW 메인 프로세스가 Chrome 하나를 `--remote-debugging-pipe`로 띄우고(`ChromeHost`), 세션마다 창 하나를 만들어 CDP 세션으로 조종한다(`AgentBrowser`). 구글 로그인은 같은 프로필을 디버깅 연결 없이 띄우는 "로그인 창"에서 한다. 사이트 승인 규칙·도구 이름·인자는 그대로이고, 패널 안 페이지 보기는 없앤다.

**Tech Stack:** Electron 43 메인(Node `child_process`), CDP(직접 짠 파이프 클라이언트), React 렌더러, vitest, Playwright E2E. 새 npm 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-31-real-chrome-browser-design.md`

## Global Constraints

- 새 npm 의존성을 넣지 않는다.
- Chrome을 띄우는 플래그는 `--user-data-dir`, `--remote-debugging-pipe`, `--no-first-run`, `--no-default-browser-check`와 숨은 창이 멈추지 않게 하는 데 꼭 필요한 것만. 감지를 피하는 플래그(`--disable-blink-features=AutomationControlled` 등)·스크립트 주입·`--remote-debugging-port`는 쓰지 않는다.
- 도구 열 개(`browser_open`·`snapshot`·`click`·`type`·`key`·`eval`·`logs`·`screenshot`·`show`·`close`)의 이름과 인자를 바꾸지 않는다.
- 세션은 자기 창의 페이지만 조종한다. 페이지는 호출한 세션 id로만 찾는다.
- 프로필 폴더: `<userData>/agent-chrome-profile/<chrome|edge>`. 사용자가 평소 쓰는 프로필은 건드리지 않는다.
- 쿠키·토큰 값을 로그·오류 문구·문서에 적지 않는다.
- 브랜치·워크트리를 만들지 않는다. main에서 태스크마다 커밋한다. 커밋 직전 `board_read`로 보류 요청을 확인하고, 자기가 바꾼 파일만 스테이징한다. push·릴리스는 사용자에게 묻는다.
- 사용자에게 보이는 글은 한국어, 코드 주석은 이 레포처럼 영어.
- 검증 명령(샌드박스 셸): `npx vitest run <파일> --pool=threads`, 전체는 `npx vitest run --pool=threads --maxWorkers=2`, `npm run typecheck`.

## Review Focus

1. **로그인 창이 열려 있는 동안의 도구 호출** — 세션은 기다리지 않고 "사용자가 로그인 창을 쓰는 중"이라는 오류를 받아야 한다. (Task 3·4)
2. **Chrome이 도중에 죽거나 사용자가 창을 X로 닫음** — 걸려 있던 도구 호출이 매달리지 않고 실패하고, 다음 `browser_open`이 새로 띄운다. (Task 1·4)
3. **같은 프로필을 쓰는 Chrome이 이미 떠 있음**(로그인 창을 안 닫고 MCW를 다시 켬) — 띄우자마자 끝나는 것을 알아채고 "프로필을 쓰는 Chrome 창을 닫으라"고 답한다. (Task 3)
4. **승인이 필요한 사이트로의 리다이렉트** — 요청이 나가기 전에 멈추고, 승인을 기다리는 동안 25초·30초 제한에 걸리지 않으며, 거절하면 원래 페이지에 남는다. (Task 4)
5. **구글 로그인 화면에서의 입력 시도** — `browser_type`·`key`·`click`·`eval`이 거절되고, 로그인된 채 `accounts.google.com`을 지나가는 것은 막지 않는다. (Task 4)

---

### Task 0: 관문 시험 (버리는 코드)

구현 전에 설계의 가정을 확인한다. 스크립트는 스크래치패드에 두고 커밋하지 않는다. 결과만 스펙의 "확인한 사실"에 적는다.

**Files:**
- Modify: `docs/superpowers/specs/2026-12-31-real-chrome-browser-design.md` ("확인한 사실"에 결과 표 추가)

- [ ] **Step 1: 파일럿 스크립트** — 임시 프로필로 Chrome을 파이프로 띄워 아래를 한 번에 확인하는 node 스크립트를 쓴다(앞선 `webdriver-probe.mjs`의 파이프 부분을 쓴다). 로컬 http 서버 페이지를 대상으로:
  - `Target.createTarget({ url, newWindow: true, background: true })`와 `Browser.setWindowBounds({ windowState: "minimized" })`로 만든 창이 포커스를 뺏지 않는지.
  - 최소화 상태에서 `Emulation.setDeviceMetricsOverride`(1280×800)+`setFocusEmulationEnabled` 뒤 `Page.captureScreenshot`이 끝나는지, `Input.dispatchMouseEvent` 클릭이 `isTrusted: true`로 먹는지, `setTimeout`이 제 속도인지. 안 되면 화면 밖 배치(`left: -32000`)로 다시 본다.
  - Chrome이 처음에 여는 기본 창을 `--no-startup-window`로 없앨 수 있는지(안 되면 첫 창을 첫 세션 창으로 쓰거나 닫는다).
  - `Fetch.enable({ patterns: [{ resourceType: "Document", requestStage: "Request" }] })`에서 메인 프레임 판정(`frameId === 최상위 프레임`), `Fetch.failRequest`의 `Aborted`와 `BlockedByClient` 중 원래 페이지가 남는 쪽, `file://` 이동이 잡히는지.
  - 주소창 입력과 페이지 이동의 구분: `Page.frameRequestedNavigation`·`Network.requestWillBeSent`의 `initiator`·`hasUserGesture`로 가를 수 있는지.
  - 팝업: 브라우저 수준 `Target.setAutoAttach({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true })`로 `window.open` 대상을 첫 요청 전에 잡을 수 있는지.
  - 창 상태 알기: `Browser.getWindowForTarget`의 `windowState`가 사용자의 최소화·복원을 반영하는지.
  - `alert()`가 `Page.javascriptDialogOpening`으로 오고 `Page.handleJavaScriptDialog`로 닫히는지.
  - Edge가 있으면: 디버깅 없이 띄운 창을 닫았을 때 프로세스가 끝나는지(백그라운드 실행이 남으면 로그인 모드의 끝을 창 수로 판정해야 한다).
- [ ] **Step 2: 구글 관문(사용자와 함께)** — 임시 프로필을 디버깅 없이 띄워 사용자가 구글에 로그인 → 닫기 → 같은 프로필을 **파이프로** 띄워 `https://console.cloud.google.com/` 제목이 로그인 화면이 아닌지 읽는다. 끝나면 프로필을 지운다. **막히면 여기서 멈추고 사용자에게 묻는다.**
- [ ] **Step 3: 결과를 스펙에 적고 커밋** — `docs(browser): record real-Chrome spike results`. 결과가 아래 태스크의 가정과 다르면(숨김 방법, Fetch 오류 종류 등) 해당 태스크의 상수를 그 값으로 읽는다.

---

### Task 1: CDP 파이프 클라이언트

**Files:**
- Create: `src/main/browser/cdp-pipe.ts`
- Test: `src/main/browser/cdp-pipe.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export class CdpClosedError extends Error {}
  export interface CdpEvent { method: string; params: Record<string, any>; sessionId?: string }
  export class CdpPipe {
    constructor(writable: NodeJS.WritableStream, readable: NodeJS.ReadableStream);
    send<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs?: number): Promise<T>;
    on(listener: (event: CdpEvent) => void): () => void;
    close(reason?: string): void;   // rejects everything pending with CdpClosedError
    readonly closed: boolean;
  }
  ```
- 메시지는 UTF-8 JSON + `\0`. 여러 청크에 걸친 메시지와 한 청크의 여러 메시지를 모두 다룬다. 한글이 청크 경계에서 깨지지 않게 `StringDecoder`를 쓴다.

- [ ] **Step 1: 실패하는 테스트** — `PassThrough` 두 개로:
  - `send("Browser.getVersion")`이 `{"id":1,"method":"Browser.getVersion","params":{}}\0`을 쓰고, `{"id":1,"result":{"product":"Chrome"}}\0`을 받으면 `{ product: "Chrome" }`로 끝난다.
  - `{"id":1,"error":{"message":"No target"}}`면 `Error("No target")`로 거절된다.
  - 응답 하나를 세 청크로 쪼개 보내도(한글 문자 중간 포함), 응답 둘을 한 청크로 보내도 각각 맞게 끝난다.
  - `sessionId`를 주면 보낸 JSON에 들어가고, `id` 없는 메시지는 `on` 리스너에 `{ method, params, sessionId }`로 온다.
  - readable이 `end`되면 걸려 있던 `send`가 `CdpClosedError`로 거절되고 `closed`가 true, 그 뒤의 `send`도 즉시 거절된다.
  - `timeoutMs`가 지나면 `"… 동안 응답하지 않았습니다(Method)"`로 거절되고, 나중에 온 응답은 버린다.
- [ ] **Step 2:** `npx vitest run src/main/browser/cdp-pipe.test.ts --pool=threads` → FAIL(모듈 없음)
- [ ] **Step 3: 구현**
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5: 커밋** `feat(browser): CDP client over a debugging pipe`

---

### Task 2: 브라우저 찾기와 설정

**Files:**
- Create: `src/main/browser/chrome-locator.ts`, `src/main/browser/chrome-locator.test.ts`
- Modify: `src/shared/settings-types.ts`(`BrowserSettings`, 기본값, 읽기, 병합), `src/main/ipc-validation.ts:718-729`(허용 키에 `executablePath`), 각 테스트 파일

**Interfaces:**
- Produces:
  ```ts
  export type BrowserKind = "chrome" | "edge";
  export interface LocatedBrowser { path: string; kind: BrowserKind }
  export function locateBrowser(options: {
    override: string;                     // settings.browser.executablePath, "" = auto
    env: NodeJS.ProcessEnv;               // MULTI_CLI_WORK_BROWSER_PATH wins over everything
    platform: NodeJS.Platform;
    exists(file: string): boolean;
  }): LocatedBrowser | null;
  ```
- `BrowserSettings`에 `executablePath: string`(기본 `""`, 1,024자까지, 앞뒤 공백 제거).
- 순서: `env.MULTI_CLI_WORK_BROWSER_PATH` → `override` → Chrome → Edge. 지정한 경로가 없으면 자동으로 넘어가지 않고 `null`(사용자가 고른 것을 몰래 바꾸지 않는다). `kind`는 파일 이름에 `msedge`/`microsoft-edge`가 있으면 `edge`, 아니면 `chrome`.
- 후보 — win32: `%PROGRAMFILES%`, `%PROGRAMFILES(X86)%`, `%LOCALAPPDATA%` 아래 `Google\Chrome\Application\chrome.exe`, 그다음 같은 세 곳의 `Microsoft\Edge\Application\msedge.exe`. linux: `/usr/bin/google-chrome`, `/usr/bin/google-chrome-stable`, `/usr/bin/chromium`, `/usr/bin/chromium-browser`, `/usr/bin/microsoft-edge`. darwin: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, `/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`.

- [ ] **Step 1: 실패하는 테스트** — Chrome·Edge 둘 다 있으면 Chrome, Edge만 있으면 `{ kind: "edge" }`, 둘 다 없으면 `null`, env가 override보다 우선, override가 없는 파일이면 Chrome이 있어도 `null`. 설정: `executablePath`가 읽기·병합·IPC 검증을 통과하고 숫자면 거절.
- [ ] **Step 2:** `npx vitest run src/main/browser/chrome-locator.test.ts src/shared/settings-types.test.ts src/main/ipc-validation.test.ts --pool=threads` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4:** 같은 명령 → PASS, `npm run typecheck` → 오류 없음
- [ ] **Step 5: 커밋** `feat(browser): find Chrome or Edge, with a settings override`

---

### Task 3: Chrome 수명 — 조종 모드와 로그인 모드

**Files:**
- Create: `src/main/browser/chrome-host.ts`, `src/main/browser/chrome-host.test.ts`

**Interfaces:**
- Consumes: `CdpPipe`(Task 1), `locateBrowser`(Task 2)
- Produces:
  ```ts
  export type ChromeMode = "stopped" | "driving" | "login";
  export class ChromeHostError extends Error {}
  export interface ChromeHostOptions {
    locate(): LocatedBrowser | null;
    profileRoot: string;                               // <userData>/agent-chrome-profile
    spawn: typeof import("node:child_process").spawn;  // injected for tests
    onModeChanged(mode: ChromeMode): void;
    onDrivingLost(): void;                             // Chrome exited while driving (crash, update, user quit)
  }
  export class ChromeHost {
    readonly mode: ChromeMode;
    readonly browser: LocatedBrowser | null;           // what is, or was last, running
    connect(): Promise<CdpPipe>;      // launches for driving if stopped; same pipe to concurrent callers
    openLogin(startUrl: string): Promise<void>;        // stops driving, launches without a debugger
    stop(): Promise<void>;            // Browser.close, wait for exit (5s), then kill. Leaves a login window alone.
    clearProfile(): Promise<void>;    // stop, then remove profileRoot. Throws while a login window is open.
  }
  export function drivingArgs(profileDir: string): string[];
  export function loginArgs(profileDir: string, startUrl: string): string[];
  ```
- `drivingArgs`: `--user-data-dir=<dir>`, `--remote-debugging-pipe`, `--no-first-run`, `--no-default-browser-check` + Task 0이 필요하다고 확인한 것(`--no-startup-window` 등). stdio는 `["ignore","ignore","ignore","pipe","pipe"]`, 파이프는 `child.stdio[3]`(쓰기)·`[4]`(읽기).
- `loginArgs`: `--user-data-dir=<dir>`, `--no-first-run`, `--no-default-browser-check`, `<startUrl>`. 디버깅 플래그가 없어야 한다. `detached: true`, `stdio: "ignore"`, `unref()` — MCW가 끝나도 남는다.
- 오류 문구(`ChromeHostError`):
  - 브라우저 없음: `Chrome이나 Edge를 찾지 못했습니다. 설치하거나 설정 › 일반 › 세션 브라우저에 실행 파일 경로를 적으세요.`
  - 로그인 모드에서 `connect()`: `사용자가 로그인 창을 쓰는 중입니다. 사용자가 그 창을 닫은 뒤 다시 시도하세요.`
  - 띄운 뒤 3초 안에 끝남: `세션 브라우저의 프로필을 쓰는 Chrome 창이 이미 열려 있습니다. 그 창을 닫은 뒤 다시 시도하세요.`
- 로그인 창의 프로세스가 끝나면 `mode`는 `stopped`. 조종 중 프로세스가 끝나면 파이프를 닫고 `onDrivingLost()` 뒤 `stopped`.

- [ ] **Step 1: 실패하는 테스트** — 가짜 `spawn`(EventEmitter + PassThrough stdio)으로:
  - `drivingArgs`에 `--remote-debugging-pipe`가 있고 `--remote-debugging-port`·`AutomationControlled`가 없다. `loginArgs`에 `remote-debugging`이 들어간 인자가 없다.
  - `connect()`를 동시에 두 번 불러도 spawn은 한 번, 같은 `CdpPipe`.
  - 프로필 경로가 `profileRoot/chrome`(Edge면 `/edge`).
  - `locate()`가 null이면 위 "브라우저 없음" 문구.
  - `openLogin()`: 조종 중이면 `Browser.close`를 보내고 exit를 기다린 뒤 로그인용으로 spawn, `mode === "login"`, 이때 `connect()`는 "로그인 창을 쓰는 중" 문구. 로그인 프로세스 exit 뒤 `mode === "stopped"`이고 `connect()`가 다시 띄운다.
  - 조종용 spawn이 3초 안에 exit하면 "이미 열려 있습니다" 문구(가짜 타이머).
  - 조종 중 exit → `onDrivingLost` 한 번, 걸려 있던 `send`는 `CdpClosedError`.
  - `stop()`이 로그인 모드에서는 프로세스를 죽이지 않는다. `clearProfile()`은 로그인 모드에서 던진다.
- [ ] **Step 2:** `npx vitest run src/main/browser/chrome-host.test.ts --pool=threads` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5: 커밋** `feat(browser): launch real Chrome for driving, and without a debugger for sign-in`

---

### Task 4: `AgentBrowser`를 Chrome 위로 옮기기

**Files:**
- Create: `src/main/browser/google-signin.ts`, `src/main/browser/google-signin.test.ts`
- Rewrite: `src/main/browser/agent-browser.ts`
- Create: `src/main/browser/agent-browser.test.ts`(가짜 CDP로 도는 단위 테스트)
- Modify: `src/shared/agent-browser-types.ts`, `src/main/browser/origin-policy.ts`(+test), `src/main/browser/browser-commands.ts`(시그니처 변화가 있으면)

**Interfaces:**
- Consumes: `ChromeHost`(Task 3), `CdpPipe`(Task 1), `classifyUrl`·`normalizeUrl`, `page-snapshot.ts`(그대로)
- Produces:
  ```ts
  // google-signin.ts
  /** True on a Google page that is waiting for the user's credentials, not one a signed-in user passes through. */
  export function isGoogleSignInPrompt(url: string): boolean;
  // true: host accounts.google.com and path starting /signin/, /v3/signin/, /ServiceLogin, /AddSession, /o/oauth2/…/identifier
  // false: accounts.google.com/CheckCookie, /SetSID, /ListAccounts, myaccount.google.com, anything else

  // agent-browser-types.ts
  export interface AgentBrowserPageState {
    sessionId: string; url: string; title: string; loading: boolean;
    visible: boolean;                 // the session's Chrome window is in front of the user
    showReason: string | null;
    needsGoogleSignIn: boolean;
  }
  export interface AgentBrowserState {
    pages: AgentBrowserPageState[];
    approvals: AgentBrowserApproval[];
    loginOpen: boolean;               // the sign-in window is open; sessions cannot browse
    browser: "chrome" | "edge" | null; // null: none found
  }
  // AgentBrowserBounds and canGoBack/canGoForward are removed.

  // agent-browser.ts — AgentBrowserOptions loses getMainWindow, gains `chrome: ChromeHost`.
  // Tool methods keep their names and results: open, snapshot, click, type, key, evaluate, logs,
  // screenshot, requestShow, close, forget. Pane methods become:
  toggleWindow(sessionId: string): Promise<void>;   // bring to front / minimise again
  openLogin(): Promise<void>;                        // chrome.openLogin("https://accounts.google.com/")
  answerApproval(id, answer): void;                  // unchanged
  clearData(): Promise<void>;                        // chrome.clearProfile()
  dispose(): Promise<void>;                          // now async
  ```
- `origin-policy.ts`: `accounts.google.com`은 승인 목록과 무관하게 `free`(스펙: 로그인된 상태에서도 거쳐 간다). 상수 `ALWAYS_FREE_HOSTS`로 둔다.
- 동작(스펙의 "설계" 절이 정본, 여기는 그 절이 정하지 않은 값):
  - 창 만들기: `Target.createTarget({ url: "about:blank", newWindow: true, background: true })` → 최소화 → `Target.attachToTarget({ flatten: true })` → `Runtime`·`Network`·`Page`·`Fetch` 켜기 → 1280×800 고정 뷰포트·포커스 에뮬레이션.
  - 창 식별: 세션 ↔ `targetId`·CDP `sessionId`·`windowId`. `Target.targetDestroyed`가 세션 창의 target이면 `close(sessionId)`와 같은 정리.
  - 키: `Input.dispatchKeyEvent`(`keyDown` → 글자·Enter는 `char` → `keyUp`). `pressKey`의 조합 키 해석과 오류 문구는 그대로.
  - 승인 대기: `Fetch.requestPaused`를 붙잡고 있는 동안 `load`의 30초와 `send`의 25초를 재지 않는다(지금의 `page.detour` 방식을 유지).
  - 대화상자: 창이 숨어 있으면 `Page.handleJavaScriptDialog({ accept: true })` 뒤 로그에 `{ kind: "console", level: "warn", text: "대화상자를 자동으로 닫았습니다: …" }`.
  - 구글 로그인 화면: 주요 프레임 주소가 `isGoogleSignInPrompt`이고 로드가 끝났으면 `needsGoogleSignIn = true`. 그동안 `click`·`type`·`key`·`evaluate`는 `구글 로그인은 사용자가 로그인 창에서 해야 합니다. browser_show로 사용자를 부르고 기다리세요.`로 거절. `open`·`snapshot` 결과에는 `note`로 같은 글을 붙인다.
  - `onDrivingLost`: 모든 페이지를 정리하고 칩을 지운다. 다음 도구 호출은 `requirePage`의 기존 문구("이 세션은 아직 브라우저를 열지 않았습니다…")를 받는다.
  - 창 상태: 2초마다 보이는 창이 있는 세션만 `Browser.getWindowForTarget`으로 물어, 사용자가 최소화했으면 숨김 상태(고정 뷰포트)로 되돌린다.
  - 다운로드: 연결 직후 `Browser.setDownloadBehavior({ behavior: "deny" })`.
  - 팝업(`window.open`, `target=_blank`): 새 target을 첫 요청 전에 잡아(Task 0이 확인한 방법) 주소를 판정하고 target은 닫는다. 금지가 아니면 그 주소를 세션 창에서 연다(승인이 필요하면 묻는다). 사용자가 직접 연 탭·창(opener 없음)은 건드리지 않는다.
  - `file://` 이동이 `Fetch`에 안 잡히면: `Page.frameNavigated`(메인 프레임)에서 판정해 세션 폴더 밖이면 `about:blank`로 되돌리고 로그에 남긴다.

- [ ] **Step 1: `isGoogleSignInPrompt`·`ALWAYS_FREE_HOSTS` 실패 테스트 → 구현 → PASS** (위 true/false 목록 그대로, `accounts.google.com`이 허용 목록 없이 `free`)
- [ ] **Step 2: `agent-browser.test.ts` 실패 테스트** — 가짜 `ChromeHost`(스크립트된 CDP 응답·이벤트를 내는 가짜 `CdpPipe`)로:
  - `open(sessionA)`와 `open(sessionB)`가 서로 다른 target을 만들고, `evaluate(sessionA)`의 CDP 호출이 A의 `sessionId`로만 나간다.
  - 허용 안 된 호스트로의 `Fetch.requestPaused`(메인 프레임)가 승인을 만들고, `allow`면 `Fetch.continueRequest`, `deny`면 `Fetch.failRequest`. iframe의 요청은 즉시 `continueRequest`.
  - 승인을 40초(가짜 타이머) 기다려도 `open`이 시간 초과로 실패하지 않는다. (Review Focus 4)
  - 로그인 화면 주소에서 `type`·`click`·`key`·`evaluate`가 위 문구로 거절되고 CDP 입력 명령이 하나도 나가지 않는다. `accounts.google.com/CheckCookie`에서는 거절하지 않는다. (Review Focus 5)
  - `chrome.mode === "login"`이면 `open`이 "로그인 창을 쓰는 중" 문구로 실패하고 창을 만들지 않는다. (Review Focus 1)
  - `onDrivingLost` 뒤 `state().pages`가 비고, 걸려 있던 `snapshot`이 거절된다. `Target.targetDestroyed` 하나는 그 세션만 닫는다. (Review Focus 2)
  - 숨은 창의 `Page.javascriptDialogOpening`에 `handleJavaScriptDialog`가 나가고 로그에 남는다. 보이는 창이면 나가지 않는다.
  - `toggleWindow`가 `Browser.setWindowBounds`를 `normal`↔`minimized`로 보내고 `visible`을 바꾸며, 보일 때 `Emulation.clearDeviceMetricsOverride`를 보낸다.
- [ ] **Step 3:** `npx vitest run src/main/browser --pool=threads` → FAIL
- [ ] **Step 4: 구현** — 기존 파일의 승인(`askUser`·`settleApproval`)·로그 버퍼·`settle`·`evaluateValue`·`screenshot`·`requestShow`는 `page.view.webContents…` 호출만 CDP로 바꿔 옮긴다. 600줄을 넘으면 창 수명(`session-window.ts`)과 이동 판정(`navigation-guard.ts`)을 나눈다.
- [ ] **Step 5:** 같은 명령 → PASS
- [ ] **Step 6: 커밋** `feat(browser): sessions drive windows of a real Chrome` (이 커밋은 `runtime.ts`·IPC가 아직 옛 시그니처라 typecheck가 깨질 수 있다. 깨지면 Task 5와 한 커밋으로 묶는다.)

---

### Task 5: 메인 연결 — 런타임, IPC, 프리로드, 옮기기

**Files:**
- Modify: `src/main/runtime.ts:677-701,1492-1503,1673`, `src/main/ipc.ts:701-720`, `src/main/ipc-gateways.ts:279-288`, `src/preload/index.ts:212-228`, `src/shared/api-types.ts:558-572`, `src/main/ipc.test.ts`

**Interfaces:**
- Consumes: Task 3·4
- Produces — `window.multiCliWork.agentBrowser`:
  ```ts
  state(): Promise<AgentBrowserState>;
  onChanged(listener: (state: AgentBrowserState) => void): () => void;
  toggleWindow(sessionId: string): Promise<void>;   // "agent-browser:toggle-window"
  openLogin(): Promise<void>;                        // "agent-browser:open-login"
  close(sessionId: string): Promise<void>;
  answerApproval(id: string, answer: AgentBrowserApprovalAnswer): Promise<void>;
  clearData(): Promise<void>;
  ```
  없애는 채널: `attach`, `set-bounds`, `detach`, `navigate`, `back`, `forward`, `reload`.
- `runtime.ts`: `ChromeHost`를 `profileRoot: path.join(userData, "agent-chrome-profile")`, `locate: () => locateBrowser({ override: settings.browser.executablePath, env: process.env, platform: process.platform, exists: fs.existsSync })`로 만든다. 종료 정리 목록의 `agentBrowser.dispose()`는 Promise를 돌려준다(목록이 동기만 받으면 기다리게 고친다).
- 옮기기: 시작할 때 옛 프로필을 한 번 지운다 — `session.fromPartition("persist:agent-browser").clearStorageData()` 대신 `fs.rm(path.join(userData, "Partitions", "agent-browser"), { recursive: true, force: true })`. 실패는 무시한다.

- [ ] **Step 1: 실패하는 테스트** — `ipc.test.ts`: `agent-browser:toggle-window`가 세션 id를 검증해 게이트웨이를 부르고, `agent-browser:open-login`이 게이트웨이를 부르며, 없앤 일곱 채널이 등록돼 있지 않다.
- [ ] **Step 2:** `npx vitest run src/main/ipc.test.ts --pool=threads` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4:** 같은 명령 → PASS. `npm run typecheck`는 렌더러가 옛 API를 써서 아직 실패한다(Task 6에서 푼다) — node 쪽(`tsc --noEmit -p tsconfig.node.json --composite false`)만 통과를 확인한다.
- [ ] **Step 5: 커밋** `feat(browser): wire the Chrome host into the runtime and IPC`

---

### Task 6: 화면 — 패널 없애기, 지구본·로그인 버튼, 설정

**Files:**
- Modify: `src/renderer/src/agent-browser.tsx`(+`.test.tsx`), `src/renderer/src/App.tsx:115,351-401,1723-1725`(+`App.test.tsx`), `src/renderer/src/app/app-model.ts:116`(문서 종류 `browser` 삭제), `src/renderer/src/PaneHeader.tsx`, `src/renderer/src/settings/tabs/BasicTabs.tsx:97`, `src/renderer/src/index.css`(`.browser-pane*` 삭제)

**Interfaces:**
- Consumes: Task 5의 `window.multiCliWork.agentBrowser`
- Produces: `PaneBrowserButton`(지구본 — `toggleWindow`), `PaneBrowserLoginButton`(`needsGoogleSignIn`인 세션에만), `BrowserApprovalStrip`(그대로). `BrowserPane`·`browserPaneId`·`onBrowserPaneRequested`는 지운다.
- 글:
  - 지구본 `title`: 숨김 `이 세션의 Chrome 창 꺼내기 — <제목 또는 주소>`, 보임 `Chrome 창 숨기기`. `aria-label`은 `이 세션의 브라우저 창 보기`/`…숨기기`. `showReason`이 있으면 지금처럼 `active`.
  - 로그인 버튼: `구글 로그인`, `title` `로그인 창을 엽니다. 세션들의 브라우저는 닫힙니다.`
  - 확인(브라우저를 연 세션이 1개 이상일 때만, 앱의 기존 확인 창 방식으로): `로그인 창을 열면 세션 N개의 브라우저가 닫힙니다. 계속할까요?`
  - 설정 › 일반 › 세션 브라우저(기존 "인앱 브라우저" 묶음의 이름을 바꾼다):
    - `로그인` — 버튼 `로그인 창 열기`, 설명 `세션들의 브라우저를 닫고 Chrome 창을 띄웁니다. 구글 등에 로그인한 뒤 창을 닫으면 끝납니다. Chrome 동기화(“Chrome에 로그인”)는 켜지 마세요.` 로그인 창이 열려 있으면 버튼 대신 `로그인 창이 열려 있습니다. 닫으면 세션이 다시 브라우저를 쓸 수 있습니다.`
    - `브라우저` — `자동: Chrome`/`자동: Edge`/`찾지 못함`, 경로 입력(비우면 자동).
    - `데이터` — 버튼 `로그인·쿠키 모두 지우기`(기존 버튼의 글과 동작 교체).
- `App.tsx`의 `browser` 문서 처리(패널에 넣기, 세션 브라우저가 닫히면 문서 닫기)를 지운다. 저장된 배치에 `browser:` 문서가 남아 있어도 읽을 때 버려 오류가 나지 않아야 한다.

- [ ] **Step 1: 실패하는 테스트** — `agent-browser.test.tsx`: 페이지가 있는 세션에만 지구본이 나오고 누르면 `toggleWindow(sessionId)`; `needsGoogleSignIn`인 세션에만 `구글 로그인` 버튼; 브라우저를 연 세션이 2개면 확인 글에 `세션 2개`가 있고 수락해야 `openLogin()`; 0개면 바로 `openLogin()`; `BrowserPane` export가 없다. `App.test.tsx`: 저장된 배치의 `browser:<id>` 문서가 버려진다.
- [ ] **Step 2:** `npx vitest run src/renderer/src/agent-browser.test.tsx src/renderer/src/App.test.tsx --pool=threads` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4:** 같은 명령 → PASS, `npm run typecheck` → 오류 없음
- [ ] **Step 5: 커밋** `feat(browser): the globe brings out the session's Chrome window; sign-in from settings`

---

### Task 7: 도구 설명과 문서

**Files:**
- Modify: `src/main/control/jk-mcp-tools.ts:232-300,334`, `src/main/control/jk-mcp.test.ts`, `docs/local-data.md:51`, `docs/superpowers/specs/2026-12-30-in-app-browser-design.md`(맨 위에 대체 안내 한 줄), `README.md`(브라우저 언급이 있으면)

- 글:
  - `browser_open` 끝 문장: `사용자가 로그인해 둔 사이트는 로그인된 채로 열린다. 구글 로그인 화면이 나오면 직접 입력하지 말고 browser_show로 사용자를 부른다(사용자가 로그인 창에서 로그인한다).`
  - `browser_show` 설명에: `구글 로그인이 필요할 때도 이것으로 부른다.`
  - 서버 안내(334행): `browser_* 도구는 이 세션 전용 브라우저 창(실제 Chrome)을 조종한다. … 창은 숨어 있다가 사용자가 꺼내면 보인다.`
  - `docs/local-data.md`: `agent-chrome-profile/` 행으로 바꾸고 "설정 › 일반 › 세션 브라우저 › 로그인·쿠키 모두 지우기"로 적는다.

- [ ] **Step 1:** `jk-mcp.test.ts`에서 설명 문구를 확인하는 단언이 있으면 새 글로 고친다(실패 확인).
- [ ] **Step 2: 글 수정**
- [ ] **Step 3:** `npx vitest run src/main/control --pool=threads` → PASS
- [ ] **Step 4: 커밋** `docs(browser): tools and local-data describe the real-Chrome browser`

---

### Task 8: E2E와 전체 검증

**Files:**
- Rewrite: `e2e/agent-browser.spec.ts`
- Modify: `.github/workflows/*`(Linux E2E에 Chrome이 없으면 설치 단계 또는 건너뛰기), `docs/superpowers/specs/2026-12-31-real-chrome-browser-design.md`(남은 것 갱신)

- E2E는 기존 시나리오(MCP 드라이버로 열기 → 개요 → 클릭 `isTrusted` → 입력 → 로그 → 스크린샷 → 사이트 승인 → 닫기)를 유지하되 내장 뷰 전제를 바꾼다:
  - `MULTI_CLI_WORK_USER_DATA`(임시 폴더)로 프로필을 격리한다. 브라우저를 못 찾으면 `test.skip`.
  - "사용자가 본다"는 지구본을 눌러 `state().pages[0].visible === true`가 되는 것으로 확인한다(패널 주소창·뷰 위치 단언 삭제).
  - 승인: 127.0.0.1 서버의 `/redirect`가 다른 호스트 이름(`localhost.localdomain` 등 기존 시험이 쓰던 것)으로 넘기는 경로에서 승인 띠 → `허용` → 도착.
  - 끝날 때 임시 프로필을 쓰는 Chrome 프로세스가 남지 않는다(앱 종료 뒤 프로세스 목록 확인).
  - 실패 진단: 기존 `AGENT_BROWSER_STATE` 출력은 새 `state()` 모양으로 유지한다.
- 구글 로그인은 자동 시험하지 않는다.

- [ ] **Step 1: E2E 다시 쓰기**
- [ ] **Step 2:** `npm run build` 뒤 `npx playwright test e2e/agent-browser.spec.ts` → PASS(이 PC, Windows)
- [ ] **Step 3: 전체** — `npx vitest run --pool=threads --maxWorkers=2` → 전부 PASS, `npm run typecheck` → 오류 없음, `npx playwright test --grep @smoke` → PASS
- [ ] **Step 4: 실기 확인(사용자와 함께)** — 빌드한 앱에서: 설정 › 로그인 창 열기 → 구글 로그인 → 창 닫기 → 세션에서 `browser_open https://console.cloud.google.com/iam-admin/serviceaccounts` → 로그인된 화면의 `browser_snapshot`. 지구본으로 창 꺼내기·숨기기, 로그인 창이 열린 동안의 도구 오류 문구도 본다.
- [ ] **Step 5: 커밋** `test(browser): e2e drives a real Chrome`
- [ ] **Step 6:** 보드에 결과를 올리고, push·릴리스는 사용자에게 묻는다.
