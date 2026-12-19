# 폰 네이티브 개편 2단계: 네이티브 뼈대 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Android 앱의 첫 화면을 모든 PC의 "내 차례"로 바꾸고, 카드에서 답하기, 세션 목록, 읽기 화면, 끼워 넣은 터미널을 네이티브로 만든다.

**Architecture:** PC별 WebSocket 연결을 알림 서비스에서 꺼내 앱 전역 `Connections`로 올리고, 화면과 알림이 같은 연결을 쓴다. 들어온 메시지는 순수 함수인 `SessionBoard`가 모든 PC의 세션 상태로 모으고, Compose 화면은 그 상태(StateFlow)를 그린다. 터미널만 PC가 서빙하는 웹의 새 `?ui=embed` 모드를 WebView로 끼운다.

**Tech Stack:** Kotlin, Jetpack Compose(Material3는 바탕만), OkHttp WebSocket, kotlinx.serialization·coroutines, JUnit. PC 쪽은 TypeScript·React·vitest·Playwright.

**Spec:** `docs/superpowers/specs/2026-12-19-phone-native-rebuild-design.md`(2단계), 화면 시안 `docs/superpowers/specs/2026-12-19-phone-native-mockup.html`, 카드 답 규칙 `docs/superpowers/specs/2026-12-19-phone-choice-cards-design.md`.

## Global Constraints

- 첫 화면은 "내 차례". 모든 PC를 한 목록에 합치고 항목에 PC 이름을 붙인다. 위쪽 "전체 PC ▾"로 거른다.
- 폭 600dp 미만은 아래 탭(48dp), 600dp 이상은 왼쪽 세로 줄(56dp)과 목록·상세 두 칸(목록 38%, 최소 260dp). 터미널을 열면 탭을 숨긴다.
- 뒤로가기는 한 번에 한 겹만 닫는다. 읽기 화면이나 터미널에서 한 번 누르면 탭 화면이다.
- 색은 `src/renderer/src/theme-colors.css` 값 그대로이고, 폰 시스템 설정(밝음·어두움)을 따른다. 글자 단계는 16/22 굵게 · 14/20 · 13/18 · 12/16 · 11/14, 읽기 본문은 14/21이다. 머리줄 44dp, 카드 모서리 10dp, 버튼 높이 44dp, 세션 행 34dp(넓으면 30dp).
- 카드 답은 PC의 answer-v1을 그대로 쓴다: 허용·거절은 `kind`가 permission(또는 없음)일 때만, 질문은 `choose`, 계획은 `plan`, 입력 대기는 `text`. 모두 `pendingId`와 `generation`을 보내고 `answered` 결과를 화면에 보인다. 결과를 30초 안에 못 받으면 "들어갔는지 확인 못 함"을 보인다.
- 요청·답 본문은 기기에 저장하지 않는다. 기기에 남기는 것은 세션 목록의 이름·상태·시각뿐이다.
- 옛 PC(기능 이름 `turns-v1`·`pending-v1`·`answer-v1`이 없음)와 붙어도 앱이 깨지지 않는다. 그런 PC의 카드는 상태만 보이고 [터미널]만 둔다.
- 비서·흐름 탭은 3·4단계에서 만든다. 2단계에서는 ⋯ 메뉴의 "예전 화면"이 PC별 웹 폰 화면(지금의 `SessionActivity`)을 연다.
- 개발판은 `applicationIdSuffix ".dev"`로 정식판과 나란히 설치되고 알림이 기본으로 꺼져 있다.
- PC 프로토콜 번호는 1 그대로. 셸 버전은 이 단계 끝에 0.4.0(코드 6)으로 올린다. 배포는 "배포 ㄱ"이 있을 때만 한다.
- Android 테스트: `android/`에서 `./gradlew --no-daemon -q test`. PC 테스트: `npx vitest run <파일> --pool=threads`.

## Review Focus

1. **폰이 잠들었다 깨거나 통신망이 바뀜** → 앱을 앞으로 가져오면 5초 안에 다시 연결되거나 "연결 안 됨"이 보인다. 죽은 연결이 "연결됨"으로 남지 않는다. (Task 3)
2. **답을 보낸 직후 연결이 끊김** → 다시 붙으면 같은 요청 번호로 한 번 더 보내고, 30초 안에 결과가 없으면 "확인 못 함"을 보인다. 같은 답이 두 번 들어가지 않는다. (Task 5)
3. **PC 하나가 꺼져 있음** → 나머지 PC의 카드와 세션은 그대로 보이고, 꺼진 PC는 섹션 머리에 "연결 안 됨"과 마지막 목록이 보인다. (Task 4)
4. **질문 여러 개·여러 개 고르기·직접 입력이 섞인 카드** → 모든 질문에 답해야 [보내기]가 켜지고, 보낸 `choices`가 질문 순서와 같다. (Task 7)
5. **터미널을 여러 세션 오가며 열기** → 같은 PC의 WebView를 다시 쓰고 해시만 바꾼다. 세션이 지워지면 탭 화면으로 돌아온다. (Task 9, Task 6)

---

### Task 1: 개발판과 설치 경로

**Files:** Modify `android/app/build.gradle.kts`, `android/app/src/main/res/values/strings.xml`(필요하면 `src/debug/res/values/strings.xml` 새로), `android/app/src/main/kotlin/.../data/NotifyPrefs.kt` · Create `scripts/serve-debug-apk.mjs` · Test `android/app/src/test/.../data/NotifyPrefsTest.kt`

- debug 빌드: `applicationIdSuffix = ".dev"`, `versionNameSuffix = "-dev"`, 앱 이름 "멀티 터미널 (개발)".
- `NotifySettings`의 기본 `enabled`를 `!BuildConfig.DEBUG`로 받는다(생성자 기본값으로 주입해 테스트한다: `NotifyPrefs(store, defaultEnabled = true)`).
- `scripts/serve-debug-apk.mjs`: `android/app/build/outputs/apk/debug/app-debug.apk`를 `0.0.0.0:8766`에서 내주고, `/`에 링크 하나만 있는 페이지를 둔다. 실행하면 Tailscale·LAN 주소를 출력한다.

- [ ] **Step 1:** `NotifyPrefsTest`에 "저장된 값이 없으면 주입한 기본값을 쓴다"(`defaultEnabled = false` → `load().enabled == false`) 테스트를 더하고 실패를 본다.
- [ ] **Step 2:** 구현. `./gradlew --no-daemon -q test assembleDebug` → 통과, `app-debug.apk`의 패키지가 `com.rafaam11.multicliwork.mobile.dev`(`aapt2 dump badging`으로 확인).
- [ ] **Step 3:** `node scripts/serve-debug-apk.mjs`를 띄워 폰에서 받아 설치되는지 사용자와 한 번 확인한다(정식판과 나란히 보임).
- [ ] **Step 4:** 커밋 `build(android): a side-by-side dev build and a way to install it`.

---

### Task 2: 프로토콜 모델과 메시지 해석

**Files:** Create `android/.../remote/RemoteModels.kt` · Modify `android/.../notify/StatusMessages.kt` · Test `android/.../notify/StatusMessagesTest.kt`(새로)

**Interfaces — Produces:**
```kotlin
enum class PendingKind { PERMISSION, QUESTION, PLAN }
data class QuestionOption(val label: String, val description: String)
data class Question(val question: String, val header: String, val multiSelect: Boolean, val options: List<QuestionOption>)
data class Pending(val id: Long?, val kind: PendingKind, val tool: String?, val summary: String?,
    val questions: List<Question>, val plan: String?, val answerable: Boolean, val truncated: Boolean)
data class TurnPreview(val prompt: String?, val promptAt: String?, val reply: String?, val replyAt: String?)
data class TurnText(val text: String, val at: String, val truncated: Boolean)
data class Turn(val prompt: TurnText?, val reply: TurnText?)
sealed interface PendingUpdate { data object Unchanged : PendingUpdate; data object Cleared : PendingUpdate; data class Set(val pending: Pending) : PendingUpdate }
// SessionSummary += updatedAt: String?, hidden: Boolean = false, turn: TurnPreview? = null, pending: Pending? = null
// StatusMessage.Welcome += hostId: String?, capabilities: Set<String> (seenSync는 capabilities에서 계산)
// StatusMessage.Status += pending: PendingUpdate
// 새 StatusMessage: TurnReply(sessionId, turn: Turn), Answered(requestId, sessionId, result: String, message: String?),
//   Catalog(projects: List<Pair<String,String>>, agents: List<Pair<String,String>>), Started(sessionId), Error(code, message)
```

- `kind`가 없으면 PERMISSION. `pending`의 `id`가 없으면 null(옛 PC). 숫자 범위·필드가 깨진 pending은 통째로 null로 본다.
- `status` 메시지의 `pending`: 키가 없으면 Unchanged, `null`이면 Cleared, 객체면 Set.

- [ ] **Step 1: 실패하는 테스트** — 실제 PC가 보내는 JSON으로:
  - 승인 대기 세션 목록 → `pending.kind == PERMISSION`, `id == 3`, `answerable == true`. 질문 pending → `questions[0].options.size == 2`, 계획 pending → `plan` 문자열.
  - `kind` 없는 pending(v1.81.0) → PERMISSION. pending의 `questions`가 배열이 아니면 → pending null.
  - `status`의 pending 키 없음/`null`/객체 → Unchanged/Cleared/Set.
  - `turn`, `answered`, `catalog`, `started`, `error` 해석. `welcome.capabilities`에 `answer-v1`.
  - 모르는 type → null, 깨진 JSON → null(기존 규칙 유지).
- [ ] **Step 2:** FAIL 확인. **Step 3:** 구현. **Step 4:** 기존 `StatusTrackerTest` 포함 전체 `test` 통과.
- [ ] **Step 5:** 커밋 `feat(android): read turns, pending requests and card answers from the PC`.

---

### Task 3: 시험할 수 있는 연결과 빠른 재연결

**Files:** Modify `android/.../notify/HostLink.kt` · Create `android/.../remote/Transport.kt` · Test `android/.../notify/HostLinkTest.kt`(새로)

**Interfaces — Produces:**
```kotlin
interface Scheduler { fun post(task: Runnable); fun postDelayed(task: Runnable, delayMs: Long); fun cancel(task: Runnable) }
interface SocketEvents { fun opened(); fun message(text: String); fun closed(code: Int?) }
interface RemoteSocket { fun send(text: String): Boolean; fun close(code: Int) }
fun interface SocketFactory { fun open(url: String, events: SocketEvents): RemoteSocket }
// 실제 구현: OkHttpSocketFactory(client), HandlerScheduler(handler)
// HostLink(host, factory: SocketFactory, scheduler: Scheduler, listener, tracker)
//   + fun send(message: JsonObject): Boolean      // OPEN일 때만
//   + fun foregrounded()                          // 아래 규칙
//   Listener += fun onMessage(host: Host, message: StatusMessage)  // 트래커가 쓰지 않는 메시지도 화면에 넘긴다
```

- `foregrounded()`: RETRYING이면 백오프를 지우고 바로 연결한다. OPEN이면 `{"type":"list"}`를 보내고 5초 안에 아무 메시지도 안 오면 소켓을 닫고 다시 연결한다(잠든 사이 죽은 연결). CONNECTING·STOPPED면 아무것도 안 한다.

- [ ] **Step 1: 실패하는 테스트**(가짜 소켓·가짜 시계):
  - 열리면 hello를 보낸다(token·protocolVersion 1·mode ui). welcome이 오면 OPEN.
  - 닫히면 백오프 1초 뒤 다시 연다. 4401이면 STOPPED와 `onRevoked`.
  - `foregrounded()`: RETRYING → 즉시 다시 연다. OPEN → list를 보내고, 5초 동안 메시지가 없으면 닫고 다시 연다. 그 사이 메시지가 오면 그대로 둔다.
  - 늦게 온 옛 소켓의 콜백은 무시한다.
  - `send()`는 OPEN이 아닐 때 false.
- [ ] **Step 2:** FAIL. **Step 3:** 구현(기존 `StatusService`가 쓰던 OkHttp 설정 — ping 45초, readTimeout 0 — 은 `OkHttpSocketFactory`로 옮긴다). **Step 4:** `test` 통과.
- [ ] **Step 5:** 커밋 `refactor(android): a host link that can be tested and wakes up on return`.

---

### Task 4: 모든 PC의 세션 상태와 지난 목록

**Files:** Create `android/.../remote/SessionBoard.kt`, `android/.../remote/SessionCache.kt` · Test 같은 이름의 `Test.kt`

**Interfaces — Produces:**
```kotlin
// 연결 상태는 기존 HostLink.State(CONNECTING, OPEN, RETRYING, STOPPED)를 그대로 쓴다.
data class HostView(val hostId: String, val name: String, val link: HostLink.State, val capabilities: Set<String>,
    val sessions: List<SessionSummary>, val fromCache: Boolean, val cachedAt: String?)
data class WaitingItem(val host: HostView, val session: SessionSummary)
data class Board(val hosts: List<HostView>) {
    fun waiting(hostFilter: String? = null): List<WaitingItem>   // 승인·입력 대기만, updatedAt 오래된 것부터
    fun session(hostId: String, sessionId: String): SessionSummary?
}
object SessionBoard {
    fun withHosts(board: Board, hosts: List<Host>, cached: Map<String, CachedHost>): Board  // 등록된 PC를 섹션으로, 캐시가 있으면 fromCache
    fun linkChanged(board: Board, hostId: String, link: HostLink.State): Board
    fun apply(board: Board, hostId: String, message: StatusMessage): Board                 // sessions·created·workspace·status·title·exit·removed·seen·welcome
}
data class CachedHost(val savedAt: String, val sessions: List<SessionSummary>)
class SessionCache(store: KeyValueStore, now: () -> Instant) {
    fun save(hostId: String, sessions: List<SessionSummary>)   // turn·pending은 빼고 저장
    fun load(): Map<String, CachedHost>                         // 7일 지난 것은 버린다
    fun remove(hostId: String)
}
```

- `status`의 PendingUpdate를 세션에 반영한다(Unchanged는 그대로). `sessions`가 오면 그 PC의 `fromCache`를 끈다.
- 숨김 세션(`hidden`)은 내 차례에 넣지 않는다(제안: PC 메인 창에서 숨긴 세션은 기다려도 덜 급하다).

- [ ] **Step 1: 실패하는 테스트**: 두 PC를 합친 `waiting()` 순서(오래된 것부터), PC 거르기, 숨김 제외, 끊긴 PC는 세션이 남고 link만 RETRYING, 캐시에서 시작한 PC가 sessions를 받으면 `fromCache=false`, `status`의 Cleared가 pending을 지움, 캐시에 turn·pending이 저장되지 않음, 7일 지난 캐시는 버림.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** 통과.
- [ ] **Step 5:** 커밋 `feat(android): one board of every PC's sessions, starting from the last list`.

---

### Task 5: 앱 전역 연결과 요청·응답

**Files:** Create `android/.../remote/Connections.kt`, `android/.../remote/Requests.kt` · Modify `android/.../ShellGraph.kt`, `android/.../notify/StatusService.kt`, `android/app/build.gradle.kts`·`gradle/libs.versions.toml`(`kotlinx-coroutines-test` 시험용) · Test `ConnectionsTest.kt`, `RequestsTest.kt`

**Interfaces — Produces:**
```kotlin
// Android에 기대지 않는 의존만 받는다 — 시험에서 가짜를 넣는다.
class Connections(hosts: () -> List<Host>, factory: SocketFactory, scheduler: Scheduler,
                  cache: SessionCache, notifier: Notifier, trackerFor: (hostId: String) -> StatusTracker) {
    val board: StateFlow<Board>
    fun acquire(owner: String); fun release(owner: String)     // 하나라도 잡고 있으면 연결을 유지한다("ui", "service")
    fun hostsChanged()                                          // 페어링·삭제 뒤
    fun foregrounded()
    fun send(hostId: String, message: JsonObject): Boolean
    val requests: Requests
}
interface Notifier { fun notice(host: Host, notice: SessionNotice): Boolean; fun resolved(host: Host, sessionId: String); fun revoked(host: Host); fun changed() }
sealed interface AnswerResult { data object Sent; data object Stale; data object Unsupported; data class Failed(val message: String?); data object Unknown }
class Requests(send: (hostId: String, JsonObject) -> Boolean, scheduler: Scheduler, newId: () -> String) {
    suspend fun answer(hostId: String, body: JsonObject): AnswerResult   // requestId를 붙여 보내고 answered를 기다림
    suspend fun turn(hostId: String, sessionId: String): Turn?           // 10초 넘으면 null
    suspend fun catalog(hostId: String): Pair<List<Pair<String,String>>, List<Pair<String,String>>>?
    fun received(hostId: String, message: StatusMessage)                 // Connections가 넘긴다
    fun reconnected(hostId: String)                                      // 아직 결과 없는 answer를 같은 requestId로 다시 보낸다
}
```

- 알림 판단(`StatusTracker`, `NotifyPolicy`, `Notifications`)은 그대로 두고, 그것을 부르는 자리만 `StatusService`에서 `Connections`(의 `Notifier` 구현)로 옮긴다. `StatusService`는 포그라운드를 유지하며 `acquire("service")`·`release("service")`와 상주 알림 문구만 맡는다.
- 알림이 꺼져 있어도 앱 화면이 떠 있는 동안(`acquire("ui")`)은 연결한다.
- answer: 끊겨 있으면 연결될 때 보낸다. 30초 안에 `answered`가 없으면 Unknown. `requestId`는 영문·숫자·`-` 16자.
- `ShellGraph.connections(context)`가 프로세스에 하나만 만든다(앱 Context, 메인 스레드 `HandlerScheduler`).

- [ ] **Step 1: 실패하는 테스트**: 소유자가 없으면 연결하지 않고, "ui"가 잡으면 PC마다 연결, 둘 다 놓으면 닫음. 받은 메시지가 `board`에 반영됨. 알림 대상 상태면 `Notifier.notice`. answer: `answered`가 오면 그 결과, 끊겼다 다시 붙으면 같은 requestId로 한 번 더 보냄, 30초가 지나면 Unknown. turn 10초 시간 초과 → null.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** 전체 `test` 통과, `assembleDebug` 통과.
- [ ] **Step 5:** 커밋 `refactor(android): one set of PC connections for the screens and the notifications`.

---

### Task 6: PC의 터미널 끼우기 모드(`?ui=embed`)

**Files:** Create `src/renderer/src/mobile/embed/EmbedApp.tsx`(+ `.test.tsx`) · Modify `src/renderer/src/mobile/choose-app.ts`(+test), `src/renderer/src/mobile/main.tsx`, `src/renderer/src/mobile/shell-bridge.ts`(+test) · Modify Android `web/McwShellBridge.kt`(`BRIDGE_VERSION = 3`) · Test `e2e/mobile.spec.ts`

- `?ui=embed`면 EmbedApp: `RemoteRoot` 안에 해시(`#session=<id>`)의 세션 하나를 `TerminalView`(폰 변형)·`BottomBar`(☰ 없음)·`ComposerPanel`·`SessionMenu`로 그린다. 목록·서랍·흐름·비서는 없다. 해시가 바뀌면 그 세션으로 바꾼다.
- 브리지에 `leaveTerminal()`(선택)을 더한다. 세션이 지워지거나 목록에 없으면 EmbedApp이 부른다. 브리지에 없으면(브라우저) "세션이 없습니다"만 보인다.
- 터미널 크기·글자 크기·보기 신호(`useSessionViewing`)는 PhoneApp과 같은 규칙을 쓴다(그 코드를 공유하고 복사하지 않는다).

- [ ] **Step 1: 실패하는 테스트**: `chooseApp({search:"?ui=embed"})` → `"embed"`. EmbedApp이 해시의 세션에 attach하고 목록을 그리지 않음, 해시 변경 → 새 세션 attach, `removed` → `leaveTerminal` 호출. `readShellBridge`가 `leaveTerminal`을 읽음.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** vitest 통과, `npm run typecheck`, e2e에 "embed: 해시의 세션 터미널만 보이고 세션 목록이 없다" 한 건 추가해 통과.
- [ ] **Step 5:** 커밋 `feat(remote): an embed mode that shows one session's terminal for the native app`.

---

### Task 7: 테마, 뼈대, 카드 로직

**Files:** Create `android/.../ui/theme/McwTheme.kt`, `ui/theme/McwIcons.kt`, `ui/AppScaffold.kt`, `ui/nav/AppNav.kt`, `ui/cards/CardModel.kt`(+`CardModelTest.kt`), `ui/cards/ChoiceDraft.kt`(+`ChoiceDraftTest.kt`) · Modify `MainActivity.kt`

**Interfaces — Produces:**
```kotlin
sealed interface Route { data class Tab(val tab: AppTab) : Route; data class Read(val hostId: String, val sessionId: String) : Route
    data class Terminal(val hostId: String, val sessionId: String) : Route; data object Pcs : Route }
enum class AppTab { TURN, SESSIONS }
class AppNav { val route: StateFlow<Route>; fun open(route: Route); fun back(): Boolean }   // 덮개는 한 겹: Read·Terminal·Pcs에서 back → 마지막 Tab
sealed interface CardActions { data object TerminalOnly; data class Permission(val pendingId: Long)
    data class Choose(val pendingId: Long, val questions: List<Question>); data class Plan(val pendingId: Long, val plan: String)
    data object Reply }
fun cardActions(session: SessionSummary, capabilities: Set<String>): CardActions   // 세션 종류는 session.kind
class ChoiceDraft(questions: List<Question>) { fun toggle(question: Int, option: Int); fun setText(question: Int, text: String)
    val complete: Boolean; fun choices(): JsonArray }   // 하나 고르기는 고른 하나 또는 글, 여러 개 고르기는 1개 이상
```

- `cardActions`: `answer-v1`이 없거나 pending이 answerable이 아니면 TerminalOnly. 승인 대기면 kind에 따라 Permission·Choose·Plan. 입력 대기면 Reply.
- 선택형 질문은 눌러서 고른 뒤 [보내기]로 보낸다(제안: 한 번 누름으로 바로 보내면 잘못 누른 답을 되돌릴 수 없다).
- `McwTheme`: theme-colors.css의 어두움·밝음 값, 상태 색(작업 중 teal, 승인 amber, 입력 violet, 대기 quiet, 오류 red), 위 글자 단계. `McwIcons`: lucide의 inbox·terminal·mail·waypoints·ellipsis·arrow-left·plus·chevron-down·check·send를 ImageVector로.
- `AppScaffold`: 폭 600dp 기준으로 아래 탭 또는 세로 줄, 넓으면 목록·상세 두 칸, 터미널이면 탭 숨김. ⋯ 메뉴: PC 관리, 예전 화면(PC 고르기 → `SessionActivity`).
- MainActivity: `onStart`에 `connections.acquire("ui")`와 `foregrounded()`, `onStop`에 `release("ui")`. 뒤로가기는 `AppNav.back()`이 false일 때만 앱을 닫는다.

- [ ] **Step 1: 실패하는 테스트**: `AppNav` 뒤로가기 한 겹 규칙. `cardActions`의 모든 갈래(옛 PC, answerable false, 각 kind, 입력 대기, Codex). `ChoiceDraft`: 하나 고르기는 새로 누르면 바뀜, 여러 개 고르기는 켜고 끔, 글을 넣으면 그 질문의 선택이 지워짐(그 반대도), 여러 질문 모두 답해야 complete, `choices()`가 `[{"picks":[2]},{"text":"teal"}]` 모양.
- [ ] **Step 2:** FAIL. **Step 3:** 구현(화면은 빈 탭 둘과 ⋯ 메뉴까지). **Step 4:** `test assembleDebug` 통과. 폰에서 접음·폄으로 탭·세로 줄이 바뀌고 밝음·어두움을 따르는지 본다.
- [ ] **Step 5:** 커밋 `feat(android): the native app frame, theme and card rules`.

---

### Task 8: 내 차례와 세션 탭

**Files:** Create `android/.../ui/turn/TurnScreen.kt`, `ui/turn/WaitingCard.kt`, `ui/sessions/SessionsScreen.kt`, `ui/sessions/SessionGroups.kt`(+`SessionGroupsTest.kt`), `ui/sessions/NewSessionSheet.kt`, `ui/pcs/PcsScreen.kt` · Modify `ui/HostListScreen.kt`(PcsScreen으로 옮기고 지움)

- 내 차례: `board.waiting(filter)`의 카드. 카드 머리(상태 점, 종류 글자 승인·질문·계획·입력, 프로젝트, PC 이름 꼬리표, 기다린 시간), 본문(권한: 도구 + 요약 한 줄 고정폭 / 질문: 질문들과 선택지 / 계획: 앞 6줄과 [전문] / 입력: 마지막 답 3줄), 버튼(Task 7의 CardActions대로 — 권한 [허용][거절][>_], 질문 선택지와 [직접 입력…][보내기], 계획 [승인하고 진행][편집은 확인하며][고칠 점 말하기…], 입력 [답 쓰기…]). 보낸 뒤 카드는 결과 문구로 바뀐다: Sent "보냈습니다", Stale "그사이 바뀌었습니다 — 터미널에서 확인하세요", Unsupported "카드로 답할 수 없는 창입니다", Failed "넣지 못했습니다: …", Unknown "들어갔는지 확인하지 못했습니다 — 터미널에서 확인하세요". 비어 있으면 "지금 답할 일이 없습니다".
- 세션 탭: PC → 프로젝트로 묶은 한 줄 행(상태 점, 에이전트 색 표시, 이름, 마지막 요청 한 줄, 시각). PC 머리에 연결 상태("연결됨"·"연결 중"·"연결 안 됨 · 지난 목록 HH:mm"). [+]는 PC를 고르고(연결된 PC가 하나면 건너뜀) `catalog`의 폴더·에이전트를 고른 뒤 `create`를 보내고, `started`가 오면 그 세션의 터미널을 연다.
- PC 관리 화면: 지금의 PC 목록·QR·주소 붙여넣기·알림 카드·업데이트 배너·버전을 그대로 옮기고 PC마다 연결 상태를 붙인다.

- [ ] **Step 1: 실패하는 테스트**(`SessionGroupsTest`): PC 순서는 등록 순, 프로젝트 이름순, 프로젝트 없는 세션은 "프로젝트 없음" 묶음 끝, 숨김 세션은 맨 아래 "숨김" 묶음.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** `test assembleDebug` 통과.
- [ ] **Step 5: 폰 확인**: 두 PC를 페어링한 개발판에서 내 차례 합치기·PC 거르기, 실제 Claude 세션의 권한(ask 규칙)·질문 카드에서 답하기, 결과 문구, 세션 탭 묶음, 새 세션 만들기.
- [ ] **Step 6:** 커밋 `feat(android): my turn and sessions, across every PC`.

---

### Task 9: 읽기 화면과 터미널

**Files:** Create `android/.../ui/read/ReadScreen.kt`, `android/.../terminal/TerminalViews.kt`, `android/.../ui/terminal/TerminalScreen.kt` · Modify `notify/Notifications.kt`, `MainActivity.kt`, `web/HostOrigin.kt`(+test)

**Interfaces — Produces:**
```kotlin
// HostOrigin += fun embedUrl(address: String, sessionId: String): String   // http://<address>/mobile/?ui=embed#session=<id>
class TerminalViews(appContext: Context) { fun viewFor(host: Host, sessionId: String, bridge: McwShellBridge): WebView; fun drop(hostId: String) }
```

- 읽기 화면: 머리(이름, 상태 글자, 프로젝트 · PC), "내가 시킨 것"(요청 전문), "마지막 답"(전문, 없으면 "작업 중입니다…"), 승인 대기면 승인 내용(권한 요약·질문·계획 전문), 아래 막대에 카드와 같은 버튼과 [터미널]. 열 때 `requests.turn()`으로 전문을 받고, 받기 전에는 목록의 미리보기를 보인다.
- 터미널: `TerminalViews`가 PC마다 WebView 하나를 만들어 둔다. 같은 PC면 `location.hash`만 바꾼다. 브리지의 `leaveTerminal`·`backToHosts`는 `AppNav.back()`. 보기 신호(`viewingSession`)는 지금의 `SessionActivity`처럼 `ForegroundTracker`로 넘긴다. PC를 지우면 `drop`.
- 알림을 누르면 `MainActivity`가 그 PC·세션의 읽기 화면을 연다(지금은 `SessionActivity`).

- [ ] **Step 1: 실패하는 테스트**: `HostOrigin.embedUrl`(세션 id 인코딩 포함), 알림 인텐트가 MainActivity와 host·session extras를 가리킴(인텐트 만드는 함수를 순수 함수로 빼서 시험).
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** `test assembleDebug` 통과.
- [ ] **Step 5: 폰 확인**: 카드 → 읽기 화면 → [터미널] → 뒤로 한 번에 탭, 같은 PC의 다른 세션 터미널을 열 때 다시 로드하지 않음, 접고 펴도 터미널이 이어짐, 알림을 누르면 읽기 화면, 세션을 PC에서 지우면 터미널이 닫힘.
- [ ] **Step 6:** 커밋 `feat(android): reading a session and its terminal inside the app`.

---

### Task 10: 연결 품질 확인, 버전, 문서

**Files:** Modify `android/version.properties`(0.4.0, 코드 6), `docs/installation.md`(모바일 컴패니언 절), 설계 문서 상태 줄

- [ ] **Step 1: 폰 확인(연결)**: 앱을 열면 지난 목록이 바로 보이고 연결되면 바뀜, 비행기 모드 켰다 끄고 앱으로 돌아오면 5초 안에 다시 연결, 폰을 몇 분 잠갔다 깨워도 "연결됨"으로 멈춰 있지 않음, PC 하나를 끄면 그 PC만 "연결 안 됨", 옛 버전 PC(v1.80.0 이하가 있으면)와 붙어도 카드는 [터미널]만.
- [ ] **Step 2:** 전체 `./gradlew --no-daemon -q test assembleDebug assembleRelease`, PC `npx vitest run --pool=threads --maxWorkers=2`, `npm run typecheck`, `npx playwright test e2e/mobile.spec.ts` → 통과.
- [ ] **Step 3:** `version.properties` 올리고, 설치 문서의 폰 화면 설명을 새 구조(내 차례·세션 탭, 카드 답, 읽기 화면, 터미널, ⋯ 메뉴의 PC 관리·예전 화면)로 바꾼다.
- [ ] **Step 4:** 커밋 `chore(android): shell 0.4.0 with the native screens; docs`.
