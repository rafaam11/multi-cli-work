# 모바일·원격 PC 화면 재구성 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> 이 레포에서는 사용자 규칙에 따라 **메인 세션이 직접** 구현한다(태스크별 서브에이전트 루프·새 워크트리 금지, 로컬 main에 커밋, push·태그·릴리스 금지). 커밋 직전마다 `mcp__jk__board_read`로 릴리스 보류를 확인한다.

**Goal:** `/mobile/` 웹 클라이언트를 공통 코어 + DeskApp(원격 PC) + PhoneApp(폰)으로 다시 짜고, 터미널 크기 버그를 서버·클라이언트 양쪽에서 고친다.

**Architecture:**
- 크기 처리는 클라이언트 `core/size-policy.ts`(own / yielded / pinned) 하나로 모으고, 측정 신호는 `core/terminal-fit.ts` 하나로 모은다.
- 서버는 세 가지를 고친다: 호스트 xterm의 질의 응답을 사람 입력에서 빼고, 같은 기기의 늦은 연결 정리가 크기를 되돌리지 않게 하며, PC가 크기를 쥔 채 떼어 낼 수 있게 한다(`detach{keepSize}`).
- 진입점 `main.tsx`가 로드할 때 한 번 앱을 고른다. 옛 `MobileApp`은 PhoneApp이 대신할 때까지(Task 13) 폰 경로에서 그대로 돈다. 그래서 단계마다 앱이 동작한다.

**Tech Stack:** Electron 43, React 18, TypeScript 5, xterm 6(`@xterm/addon-fit`, `@xterm/addon-search`), vitest(jsdom), Playwright(Electron), Kotlin(Android 셸 manifest만).

**Spec:** `docs/superpowers/specs/2026-12-06-remote-ui-rebuild-design.md`

## Global Constraints

- 웹 UI 진입 경로는 `/mobile/`이고 빌드 입력은 `src/renderer/mobile.html`이다. 둘 다 바꾸지 않는다.
- 셸 브리지 계약: `bridgeVersion()` 값은 그대로다(데스크톱 1). 메서드는 추가만 한다(`platform`). 웹은 메서드가 있는지로 감지한다.
- 두 앱 모두 `window.__mcwSessionViewingV2 = true`를 둔다. 구 APK의 `legacy-viewing.js`가 새 DOM을 긁지 않게 하기 위해서다.
- 크기 측정 디바운스는 rAF 다음 40ms 꼬리다. 글자 크기 단계는 폰 `[9, 10, 11, 12, 13, 14, 16]`(기본 11), PC `[10, 11, 12, 13, 14, 15, 16, 18]`(기본 13, lineHeight 1.25)다.
- 높이: 폰 아래 막대 28px, 폰 목록 행 28px, 레일 행 26px, 폴더 머리줄 22px. PC 머리줄 28px, 칸 머리줄 24px, PC 목록 행 24px, 목록 기본 폭 220px, 레일 약 190px.
- 원격 창 최소 크기 800×500. 기본 크기 1200×800(콘텐츠). 창 위치·크기는 `userData/remote-windows.json`에 저장한다.
- 단축키: Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+1..9 / Ctrl+F / Ctrl+= / Ctrl+− / Ctrl+0. **Ctrl+B는 가로채지 않는다.**
- 그룹 안 세션 순서는 호스트 순서를 따른다. 대기 세션은 색 띠로만 표시한다(2026-10-26 결정).
- `window.confirm`은 쓰지 않는다(Android WebView가 거절한다). 삭제는 화면 안에서 두 번 묻는다.
- 문구는 한국어다. 기존 접근성 이름("세션 목록", "새 세션", "중지", "재시작", "삭제", "정말 삭제", "호스트 크기 유지", "입력", "전송")은 그대로 쓴다.
- 테스트: `npx vitest run --pool=threads <파일>`. 전체는 `--maxWorkers=2`를 더한다.

## Review Focus

이 다섯 경우는 각 태스크의 테스트에 넣는다(표시: ★RF).

1. **열어 둔 세션이 지워짐**(다른 기기·호스트에서): 화면이 목록으로 돌아가거나 다음 세션으로 옮긴다. 거절 알림은 뜨지 않는다. → Task 10, Task 13
2. **알림 링크가 없는 세션을 가리킴**(`#session=gone`): 목록을 보이고 attach를 보내지 않는다. → Task 10, Task 13
3. **호스트 메인 창이 닫혀 `mirror: null`**: 호스트 번호 이름 대신 세션 자체 이름을 쓰고, 테마는 기기 설정을 따른다. → Task 7
4. **yielded인 채로 끊겼다 다시 붙음**: 다시 붙어도 크기를 가져오지 않는다. own이었다면 다시 보낸다. → Task 4, Task 6
5. **이름이 아주 긴 세션과 세션 50개**: 행이 한 줄을 넘지 않고, 전체 이름은 `title`로 보인다. 목록만 스크롤된다. → Task 8

---

## 파일 구조

```
src/main/terminal/human-input.ts            (신규) 사람 입력 판정
src/main/remote/remote-session-hub.ts       detach{keepSize}, held, 같은 기기 정리 보호
src/main/remote/size-arbiter.ts             reclaimDevices()
src/main/runtime.ts / src/main/index.ts     메인 창 포커스 → 크기 회수
src/main/remote-client/remote-window-bounds.ts (신규) 창 위치·크기 저장소
src/main/remote-client/remote-windows.ts    복원·저장·최소 크기
src/preload/remote-shell.ts                 platform()
src/shared/remote-types.ts                  detach.keepSize, (Task 17) view·RemoteMirror 축소

src/renderer/src/mobile/
  main.tsx                    앱 고르기(lazy)
  choose-app.ts               (신규)
  shell-bridge.ts             platform 읽기
  core/
    base.css                  (신규) 공용 토큰·점·폼·시트 스타일
    size-policy.ts            (신규, auto-fit.ts 대체)
    terminal-fit.ts           (신규)
    TerminalView.tsx          (신규, SessionScreen의 터미널 부분)
    start-size.ts             (신규, initial-size.ts 대체)
    RemoteRoot.tsx            (신규) 페어링·연결·세션 상태
    test-fakes.ts             (신규) 테스트용 xterm·RemoteClient 가짜
  list/
    SessionList.tsx           (신규)
    relative-time.ts          (신규)
    short-status.ts           (신규)
    session-list.css          (신규)
  desk/  DeskApp.tsx, DeskHeader.tsx, PaneHeader.tsx, DeskMenu.tsx, NewSessionDialog.tsx,
         SearchBar.tsx, shortcuts.ts, desk-prefs.ts, desk.css
  phone/ PhoneApp.tsx, BottomBar.tsx, ComposerPanel.tsx, pinch.ts, use-keyboard-open.ts,
         phone-history.ts, phone.css
android/app/src/main/AndroidManifest.xml, android/version.properties
e2e/remote-window.spec.ts, e2e/remote-copy.spec.ts, e2e/remote-visual.spec.ts,
e2e/remote-size.spec.ts (신규), e2e/mobile.spec.ts
```

---

## Phase A — 서버 쪽 크기 원인

### Task 1: 호스트 xterm의 질의 응답은 사람 입력이 아니다

**Files:**
- Create: `src/main/terminal/human-input.ts`, `src/main/terminal/human-input.test.ts`
- Modify: `src/main/ipc.ts:772-781`(`terminals:write`의 인라인 정규식을 함수 호출로)
- Test: `src/main/ipc.test.ts`

**Interfaces:**
- Produces: `isHumanTerminalInput(data: string): boolean`

- [ ] **Step 1: 실패하는 테스트**

`human-input.test.ts`의 `describe("isHumanTerminalInput")`:
- `it("treats focus reports, device attributes, cursor reports and colour replies as automatic")`: 아래가 모두 `false`.
  - `"\x1b[I"`, `"\x1b[O\x1b[I"`
  - `"\x1b[?1;2c"`, `"\x1b[>0;276;0c"`
  - `"\x1b[12;40R"`, `"\x1b[0n"`
  - `"\x1b]11;rgb:1010/1212/1414\x07"`, `"\x1b]10;rgb:ffff/ffff/ffff\x1b\\"`
  - 이어 붙인 `"\x1b[?1;2c\x1b[12;40R"`
- `it("treats typing, pastes, mouse and anything mixed with a reply as a person")`: 아래가 모두 `true`.
  - `"a"`, `"\r"`, `"\x03"`, `"\x1b[A"`
  - `"\x1b[200~hi\x1b[201~"`, `"\x1b[<0;10;5M"`
  - `"x\x1b[I"`
- `it("treats an empty write as automatic")`: `""`는 `false`.

`ipc.test.ts`:
- `it("does not reclaim a device's size for the desktop terminal's automatic replies")`: `terminals:write`에 `("s1", "\x1b[?1;2c")`를 보내면 `sizes.desktopInput`과 `humanInput.note`가 불리지 않는다. `coordinator.write`는 불린다.

- [ ] **Step 2: 실행해 실패 확인** — `npx vitest run --pool=threads src/main/terminal/human-input.test.ts src/main/ipc.test.ts`. 예상: 모듈 없음, 그리고 `desktopInput` 호출됨으로 FAIL.

- [ ] **Step 3: 구현**
- `isHumanTerminalInput`: 입력 전체가 위의 자동 응답 패턴의 연속이면 `false`다. 정규식 하나를 `^(?:…)+$`로 앵커한다.
- `ipc.ts`의 `if (data && !/^(?:\u001b\[[IO])+$/.test(data))`를 `if (isHumanTerminalInput(data))`로 바꾼다.

- [ ] **Step 4: 통과 확인** — 같은 명령. 예상: PASS.

- [ ] **Step 5: 커밋** — `fix: stop the host terminal's automatic replies from taking a device's size`

### Task 2: hub — 같은 기기의 늦은 정리를 막고, PC는 크기를 쥔 채 떼어 낸다

**Files:**
- Modify: `src/shared/remote-types.ts`(`detach`에 `keepSize?: true`, 파서), `src/main/remote/remote-session-hub.ts`(`Client.held`, `detach`, `attach`, `drop`)
- Test: `src/main/remote/remote-session-hub.test.ts`, `src/shared/remote-types.test.ts`

**Interfaces:**
- Produces:
  - 클라이언트 메시지 `{ type: "detach"; sessionId: string; keepSize?: true }`
  - hub 내부 `Client.held: Set<string>`, `private heldElsewhere(client: Client, deviceId: string, sessionId: string): boolean`

- [ ] **Step 1: 실패하는 테스트** (`remote-session-hub.test.ts`, 기존 fake 연결·`sizes` 구성을 따른다)
- `it("keeps a device's size when an old connection of the same device closes after a new one took it")`:
  1. 연결 A·B가 같은 deviceId로 인증한다. 둘 다 `s1`에 attach한다.
  2. B가 `resize 90x30`을 보낸다.
  3. A의 `closed()`를 부른다.
  4. 결과: `sizes.current("s1").owner === deviceId`. 되돌리는 `apply`가 없다.
- `it("keeps the size after detach with keepSize, and gives it back when that connection closes")`:
  1. `resize` 다음 `detach{keepSize:true}`를 보낸다.
  2. 그 뒤에도 owner는 기기다.
  3. 그 연결의 `closed()` 뒤 owner는 `"desktop"`이다.
- `it("still gives the size back on a plain detach")`: `detach`만 보내면 owner는 `"desktop"`이다.
- `it("forgets a held session once the connection attaches to it again")`: `detach{keepSize}` → `attach` → `detach`(plain)를 거치면 owner는 `"desktop"`이다.

`remote-types.test.ts`:
- `it("parses keepSize only when it is true")`:
  - `{"type":"detach","sessionId":"s","keepSize":true}` → `keepSize: true`
  - `"keepSize":1` → `keepSize` 없음

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/main/remote/remote-session-hub.test.ts src/shared/remote-types.test.ts`

- [ ] **Step 3: 구현**
- `detach`:
  - `attached`에서 뺀다.
  - `keepSize`면 `held`에 넣고 끝낸다.
  - 아니면 `held`에서 빼고, `heldElsewhere`가 아닐 때만 `deviceRelease`한다.
- `attach`: `held`에서 뺀다.
- `drop`: `attached ∪ held`의 각 세션에 대해 `heldElsewhere`가 아닐 때만 `deviceRelease`한다.
- `heldElsewhere`: 같은 deviceId를 가진 다른 살아 있는(`!closed`) 클라이언트의 `attached`나 `held`에 그 세션이 있으면 참이다.
- 명시적 `releaseSize`는 지금처럼 바로 돌려준다.

- [ ] **Step 4: 통과 확인** — 같은 명령, 그리고 `src/main/remote/size-arbiter.test.ts`.

- [ ] **Step 5: 커밋** — `fix: let a device keep its terminal size across reconnects and session switches`

### Task 3: 호스트 메인 창이 포커스를 얻으면 보이는 세션의 크기를 되찾는다

**Files:**
- Modify: `src/main/remote/size-arbiter.ts`, `src/main/runtime.ts`(`mobileExposedSessions` 옆에 `reclaimVisibleSizes`), `src/main/index.ts:54-56`(포커스 처리기)
- Test: `src/main/remote/size-arbiter.test.ts`

**Interfaces:**
- Produces:
  - `TerminalSizeArbiter.reclaimDevices(sessionIds: Iterable<string>): Promise<void>`
  - runtime의 `reclaimVisibleSizes(): Promise<void>`(index.ts가 `markMobileVisibleSeen` 옆에서 부른다)

- [ ] **Step 1: 실패하는 테스트**
- `it("reclaims only the listed sessions a device holds")`: `s1`·`s2`는 기기 소유, `s3`은 데스크톱 소유다. `reclaimDevices(["s1","s3"])`를 부른다. 결과: `s1`만 desktop 크기로 `apply`되고 owner는 `"desktop"`이다. `s2`는 그대로 기기 소유다. `s3`에는 `apply`가 없다.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/main/remote/size-arbiter.test.ts`

- [ ] **Step 3: 구현**
- `reclaimDevices`는 owner가 있는 id만 `reclaim`한다.
- runtime은 `sizes.reclaimDevices(mobileExposedSessions)`를 부른다.
- index.ts의 `window.on("focus")`에서 같이 부르고, 실패는 `console.error`로 남긴다.

- [ ] **Step 4: 통과 확인**, 그리고 `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: take terminal sizes back when the host window is focused again`

---

## Phase B — 공통 코어

### Task 4: 크기 정책 상태기계

**Files:**
- Create: `src/renderer/src/mobile/core/size-policy.ts`, `core/size-policy.test.ts`

**Interfaces:**
- Produces:
```ts
export type SizeMode = "own" | "yielded" | "pinned";
export interface TerminalGrid { cols: number; rows: number }
export interface SizePolicyOptions {
  deviceId: string;
  pinned: boolean;
  measure(): TerminalGrid | null;
  resize(size: TerminalGrid): void;
  release(): void;
  onChange(mode: SizeMode): void;
}
export interface SizePolicy {
  mode(): SizeMode;
  attached(owner: SizeOwner): void;
  owner(owner: SizeOwner): void;
  claim(): void;
  areaChanged(): void;
  pin(on: boolean): void;
  setFrozen(frozen: boolean): void;
}
export function createSizePolicy(options: SizePolicyOptions): SizePolicy;
```

- [ ] **Step 1: 실패하는 테스트**

`measure`는 테스트가 바꿀 수 있는 값을 돌려준다. `resize`·`release`는 `vi.fn`이다.
- `it("starts as own and sends the measured size on the first attach even if the host owns it")`: `attached("desktop")` → `resize({cols:100,rows:30})` 한 번, `mode()==="own"`.
- `it("starts pinned without sending anything when the device keeps the host size")`: `pinned:true` → `attached("desktop")` 뒤 `resize` 0회, `mode()==="pinned"`.
- `it("yields when another side takes the size and stops following the area")`: `owner("desktop")` → `"yielded"`. 그 뒤 측정을 바꾸고 `areaChanged()`를 해도 `resize`는 늘지 않는다.
- `it("claims back on a touch, even when the PTY already has this size")`: yielded에서 측정이 같아도 `claim()`이면 `resize` 1회, `"own"`.
- `it("re-sends on re-attach only while own")`:
  - own에서 두 번째 `attached("desktop")` → `resize` 다시 1회.
  - yielded에서 `attached("desktop")` → 0회, mode는 `"yielded"` 그대로. ★RF4
- `it("skips an unchanged area while own")`: 같은 측정으로 `areaChanged()`를 두 번 → 추가 `resize` 0회. 측정이 바뀌면 1회.
- `it("ignores area changes while frozen and catches up when unfrozen")`: `setFrozen(true)` → 측정 변경 → `areaChanged()` 0회. `setFrozen(false)` → 1회.
- `it("pins with a release and unpins with a fresh size")`: `pin(true)` → `release` 1회, `"pinned"`. `pin(false)` → `resize` 1회, `"own"`.
- `it("sends nothing when the area cannot be measured")`: `measure` → `null`이거나 `{cols:1,rows:1}`이면 `claim()`·`attached()` 모두 `resize` 0회.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/mobile/core/size-policy.test.ts`

- [ ] **Step 3: 구현** — 위 규칙대로 쓴다.
  - 유효 측정은 `cols >= 2 && rows >= 1`이다.
  - `lastSent`는 own에서 보낸 크기만 기억한다. `claim`은 이것과 비교하지 않는다.
  - 첫 attach 전에는 `areaChanged`를 무시한다.

- [ ] **Step 4: 통과 확인**

- [ ] **Step 5: 커밋** — `feat: add the remote terminal size policy`

### Task 5: 측정 신호 하나로 모으기

**Files:**
- Create: `src/renderer/src/mobile/core/terminal-fit.ts`, `core/terminal-fit.test.ts`

**Interfaces:**
- Produces:
```ts
export interface FitScheduler { schedule(): void; dispose(): void }
export function createFitScheduler(options: { target: Element; run(): void; delayMs?: number }): FitScheduler; // 기본 40
```

- [ ] **Step 1: 실패하는 테스트** (`vi.useFakeTimers()`, `requestAnimationFrame`·`ResizeObserver`·`matchMedia` 스텁)
- `it("runs once for a burst of resize observations")`: ResizeObserver 콜백 3회 + `schedule()` 2회 → rAF·40ms 뒤 `run` 1회.
- `it("runs when the device pixel ratio changes")`: `(resolution: 2dppx)` 리스너가 change를 내면 → `run` 1회. 새 비율로 다시 등록한다.
- `it("never runs after dispose")`: `schedule()` → `dispose()` → 타이머 진행 → `run` 0회. observer는 disconnect, 리스너는 해제된다.

- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 통과 확인**

- [ ] **Step 5: 커밋** — `feat: coalesce remote terminal measurements into one scheduler`

### Task 6: TerminalView — 세션 하나를 그리는 xterm

**Files:**
- Create:
  - `src/renderer/src/mobile/core/test-fakes.ts`: `SessionScreen.test.tsx`의 xterm·FitAddon·RemoteClient 가짜를 옮긴다. `xtermModule`, `fitModule`, `searchModule`, `fakeClient()`를 export한다. 키 처리기·onData 콜백·`terminals` 배열을 노출한다.
  - `core/TerminalView.tsx`, `core/TerminalView.test.tsx`, `core/start-size.ts`, `core/start-size.test.ts`
- Reuse: `../terminal-input`(`createReplayGate`, `clipboardKeyAction`), `../touch-scroll`, `@shared/terminal-replay`(`splitReplay`), `../../terminal-themes`, `../../theme`

**Interfaces:**
- Consumes: Task 4 `createSizePolicy`, Task 5 `createFitScheduler`.
- Produces:
```ts
export interface TerminalViewHandle {
  focus(): void;
  claim(): void;
  /** 입력창·빠른 키·승인 키 — 먼저 claim하고 보낸다 */
  send(data: string): void;
  findNext(term: string): boolean;
  findPrevious(term: string): boolean;
  clearSearch(): void;
}
export interface TerminalViewProps {
  client: RemoteClient;
  session: RemoteSessionSummary;
  deviceId: string;
  variant: "desk" | "phone";
  fontSize: number;
  lineHeight: number;
  pinned: boolean;
  frozen?: boolean;
  autoFocus?: boolean;
  onMode?(mode: SizeMode): void;
  onMeasured?(size: TerminalGrid): void;
  onReady?(ready: boolean): void;
}
export const TerminalView: ForwardRefExoticComponent<TerminalViewProps & RefAttributes<TerminalViewHandle>>;

// start-size.ts
export function startSize(input: {
  measured: TerminalGrid | null;
  area: { width: number; height: number } | null;
  fontSize: number;
  lineHeight: number;
}): TerminalGrid | null;
```

- [ ] **Step 1: 실패하는 테스트** (`TerminalView.test.tsx`, `vi.mock("@xterm/xterm", () => import("./test-fakes").then((m) => m.xtermModule))` 식)
- SessionScreen에서 옮기는 것(이름 유지):
  - `parses historical sizes before restoring the latest live size, including a split CSI`
  - `never resizes or signals ready from callbacks after the screen closes`
  - `lifts glyph contrast on a light host's terminal, as the desktop does, without a new terminal`
  - `attaches again when its session starts running again, whoever restarted it`
- 새 테스트:
  - `it("takes the size on open: attach, then resize after attached")`: 보낸 메시지 순서가 `attach` → (서버 `attached` 주입) → `resize{cols:100,rows:30}`.
  - `it("claims with a resize before the keystroke when yielded")`: `size` 메시지로 owner `"desktop"` → 키 처리기에 `keydown "a"`를 넣는다 → 보낸 마지막 둘은 `resize` 다음 (xterm onData로) `write`. `onMode`는 `"yielded"` 다음 `"own"`.
  - `it("does not claim on automatic replies")`: yielded에서 onData 콜백에 `"\x1b[?1;2c"` → `write`만 가고 `resize`는 없다.
  - `it("does not claim on a click that ends a selection")`: `hasSelection()`이 true인 채 `pointerup` → `resize` 없음. false면 1회.
  - `it("gives the size back on the phone when it leaves while own")`: phone에서 unmount → 마지막 둘이 `releaseSize`, `detach`.
  - `it("keeps the size on the desk when it leaves while own")`: desk에서 unmount → `detach{keepSize:true}`. `releaseSize`는 없다.
  - `it("leaves a yielded desk session with a plain detach")`: desk에서 yielded일 때 unmount → `detach`(keepSize 없음).
  - `it("changes the font size without a new terminal and re-measures")`: `fontSize` prop 11 → 13 → `terminals.length === 1`, `options.fontSize === 13`, 측정 경로가 돈다.
  - `it("sends no size while frozen and the new size when unfrozen")`: `frozen` true 동안 ResizeObserver 신호 → `resize` 없음. false → 1회.
  - `it("claims on a desk window resize")`: desk·yielded에서 `window` `resize` 이벤트(디바운스 뒤) → `resize` 1회.
  - `it("searches with the search addon on the desk")`: `findNext("abc")` → SearchAddon의 `findNext("abc")` 호출.
- `start-size.test.ts`:
  - `it("prefers a measured size")`
  - `it("estimates from the area and font when nothing was measured")`: `{width: 800, height: 500}`, 13px, 1.25 → `cols === Math.floor(800 / (13*0.6))`, `rows === Math.floor(500 / Math.ceil(13*1.25))`
  - `it("returns null for an area too small")`

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/mobile/core/TerminalView.test.tsx src/renderer/src/mobile/core/start-size.test.ts`

- [ ] **Step 3: 구현** — `SessionScreen.tsx:152-460`의 터미널 effect를 옮기되 아래만 다르게 한다.
  - 메인 effect 의존성은 `[client, session.id, deviceId, variant]`뿐이다. fontSize·lineHeight·theme·pinned·frozen은 별도 effect로 `terminal.options`나 정책에 반영한다.
  - 축소(`scale`)·`unscalePointer`·`fitOnlyWhenFocused`는 옮기지 않는다.
  - 크기 처리는 `createSizePolicy` + `createFitScheduler`로 한다. `onMode`로 모드를 알린다.
  - claim 계기:
    - `attachCustomKeyEventHandler`의 `keydown`(Shift·Control·Alt·Meta 단독은 제외), yielded일 때만
    - 선택 없는 `pointerup`, yielded일 때만
    - desk의 `window` `resize`, 정책 `claim()`
    - `handle.send`
  - desk:
    - `clipboardKeyAction` 규칙은 지금 그대로다.
    - `SearchAddon`을 로드한다.
    - `overviewRuler` 기본, `lineHeight` prop.
  - phone:
    - `overviewRuler: { width: 4 }`, 터치 스크롤(`planTouchScroll`)은 지금 그대로다.
    - 손가락 두 개면 스크롤하지 않는다. 핀치는 Task 14가 맡는다.
  - 표시용 클래스: yielded는 `t-yielded`(넘치면 자름), pinned는 `t-pinned`(가로 스크롤), frozen은 `t-frozen`(아래 맞춤으로 자름).
  - 떠날 때:
    - phone·own이면 `releaseSize` 후 `detach`.
    - desk·own이면 `detach{keepSize:true}`.
    - 그 밖에는 `detach`.

- [ ] **Step 4: 통과 확인** — 같은 명령, 그리고 `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: add a layout-independent remote terminal view`

### Task 7: RemoteRoot — 페어링·연결·세션 상태

**Files:**
- Create: `src/renderer/src/mobile/core/RemoteRoot.tsx`, `core/RemoteRoot.test.tsx`
- Reuse: `../remote-client`, `../shell-bridge`, `../PairScreen`, `../session-list-model`(`applySessionMessage`), `../color-scheme`(`setHostTheme`)

**Interfaces:**
- Produces:
```ts
export interface RemoteConnection {
  client: RemoteClient;
  pairing: StoredPairing;
  bridge: ShellBridge | null;
  state: RemoteClientState;
  hostId: string;
  /** 호스트 번호 이름(labels)을 입힌 목록 */
  sessions: RemoteSessionSummary[];
  catalog: RemoteCatalog | null;
  requestCatalog(): void;
  refusal: string | null;
  clearRefusal(): void;
  seenCapable: boolean;
  onStarted(listener: (sessionId: string) => void): () => void;
  leave(): void;
  leaveLabel: string;
}
export function RemoteRoot(props: { children(connection: RemoteConnection): ReactNode }): JSX.Element;
```

- [ ] **Step 1: 실패하는 테스트** (`MobileApp.test.tsx`의 해당 사례를 옮긴다)
- `it("shows the pairing screen without a stored pairing and connects after pairing")`
- `it("uses the shell's pairing and skips the pairing screen")`
- `it("tells the shell when the host refuses the device, and clears a browser pairing")`: `unauthorized` 상태가 오면 셸이 있을 때는 `bridge.unpaired()`, 없을 때는 PairScreen과 안내 문구.
- `it("names sessions with the host's numbered labels and follows the host theme")`: `mirror{labels:{s1:"claude-2"},theme:"light"}` → `sessions[0].label === "claude-2"`, `setHostTheme("light")`.
- `it("falls back to the session's own name and the device theme without a host window")`: `mirror: null` → 원래 label, `setHostTheme(null)`. ★RF3
- `it("drops removed sessions and surfaces a refusal")`: `removed` → 목록에서 빠진다. `error{code:"failed"}` → `refusal`.
- `it("sets the viewing-v2 flag for the shell")`: `window.__mcwSessionViewingV2 === true`.

- [ ] **Step 2: 실패 확인** → **Step 3: 구현**
  - `MobileApp.tsx:65-285`의 연결·페어링 부분을 옮긴다.
  - `leaveLabel`은 셸이 있으면 `"호스트 목록"`, 없으면 `"연결 해제"`다.

- [ ] **Step 4: 통과 확인**

- [ ] **Step 5: 커밋** — `feat: move pairing and the host connection into a shared root`

### Task 8: 촘촘한 세션 목록 하나

**Files:**
- Create: `src/renderer/src/mobile/list/SessionList.tsx`, `list/SessionList.test.tsx`, `list/relative-time.ts`, `list/relative-time.test.ts`, `list/short-status.ts`, `list/session-list.css`
- Reuse: `../session-groups`(`groupSessionsByPath`, `projectLabel`), `../session-list-model`(`splitShelves`, `isAwaiting`)

**Interfaces:**
- Produces:
```ts
export function relativeTime(iso: string, now: number): string;
export const SHORT_STATUS: Record<TerminalStatus, string>;
export interface SessionListProps {
  variant: "phone" | "rail" | "desk";
  hostId: string;
  sessions: RemoteSessionSummary[];
  activeId: string | null;
  waitingOnly: boolean;
  now?: number;
  onSelect(sessionId: string): void;
  onMoveShelf?(sessionId: string, shelf: RemoteShelf): void;
}
export function SessionList(props: SessionListProps): JSX.Element;
/** 목록에 보이는 순서(숨김 제외) — Ctrl+Tab·Ctrl+숫자가 쓴다 */
export function listOrder(sessions: RemoteSessionSummary[]): string[];
```

- [ ] **Step 1: 실패하는 테스트**
- `relative-time.test.ts`:
  - `it("says 방금 under a minute, then minutes, hours and days")`: 30초 `"방금"`, 5분 `"5분"`, 3시간 `"3시간"`, 2일 `"2일"`.
  - `it("is empty for an unreadable time")`
- `SHORT_STATUS` 값: starting `"시작"`, working `"작업"`, awaiting-input `"입력"`, awaiting-approval `"승인"`, idle `"쉼"`, exited `"끝남"`, error `"오류"`.
- `SessionList.test.tsx`:
  - `it("groups by folder in the host's order and keeps waiting sessions in place")`: 입력 순서 `[a(working), b(awaiting-approval)]` → 행 순서가 a, b. b 행에는 `sl-waiting` 클래스가 있다.
  - `it("shows the name, branch, short status and last activity on one row")`: 행 텍스트에 `"claude-2"`, `"feat/x"`, `"승인"`, `"5분"`.
  - `it("filters to waiting sessions")`: `waitingOnly` → awaiting 행만 남는다.
  - `it("collapses a folder and remembers it per host")`: `localStorage`의 `mcw.drawer.<hostId>` 키를 쓴다(기존 `SessionGroups`와 같은 키).
  - `it("keeps hidden sessions in a closed shelf at the bottom")`: `"숨김 1"` 토글이 닫힌 채 맨 아래에 있다.
  - `it("marks the active row and labels the list for assistive tech")`: `aria-current="true"`, `role=list name="세션 목록"`.
  - `it("keeps long names to one line with the full name as a tooltip")`: 200자 이름 → 이름 요소의 `title`이 전체 이름이고 `sl-name` 클래스가 있다(한 줄 말줄임은 CSS). ★RF5
  - `it("lists 50 sessions inside its own scroller")`: 루트 안 스크롤 컨테이너(`.sl-scroll`)에 행 50개. ★RF5
  - `it("orders Ctrl+Tab like the list, without hidden sessions")`: `listOrder`.

- [ ] **Step 2: 실패 확인** → **Step 3: 구현**
  - 스타일은 `session-list.css`에 둔다. 행 높이는 variant별 28 / 26 / 24px, 폴더 머리줄 22px.
  - `.sl-name`은 `white-space: nowrap; overflow: hidden; text-overflow: ellipsis`다.
  - 이름 13px(desk 12px), 메타 11px.

- [ ] **Step 4: 통과 확인**

- [ ] **Step 5: 커밋** — `feat: add one dense session list for phone, rail and desk`

### Task 9: 앱 고르기와 CSS 나누기

**Files:**
- Create: `src/renderer/src/mobile/choose-app.ts`, `choose-app.test.ts`, `core/base.css`
- Modify:
  - `shell-bridge.ts`(`platform?: string`), `shell-bridge.test.ts`
  - `main.tsx`(lazy로 desk/phone 고르기, `mobile.css`·`phone.css` import를 `MobileApp.tsx`로 옮김)
  - `MobileApp.tsx`(CSS import)
  - `src/preload/remote-shell.ts`(`platform: () => "desktop"`)

**Interfaces:**
- Produces:
```ts
export type AppKind = "desk" | "phone";
export function chooseApp(input: { search: string; shell: ShellBridge | null; pointerFine: boolean }): AppKind;
// ShellBridge += platform?: string
```

- [ ] **Step 1: 실패하는 테스트** (`choose-app.test.ts`)
- `it("follows ?ui= first")`: `"?ui=phone"` + 데스크톱 셸 → `"phone"`. `"?ui=desk"` + Android 셸 → `"desk"`.
- `it("puts the desktop shell on the desk app")`: `platform: "desktop"` → `"desk"`.
- `it("puts an old desktop preload on the desk app")`: 셸 있음, `platform` 없음, `isForeground` 없음 → `"desk"`.
- `it("keeps the Android shell on the phone even with a mouse")`: `isForeground` 있음, `pointerFine: true` → `"phone"`.
- `it("uses the pointer in a plain browser")`: 셸 없음 → `pointerFine`이면 `"desk"`, 아니면 `"phone"`.

`shell-bridge.test.ts`:
- `it("reads platform when the shell has it")`

- [ ] **Step 2: 실패 확인** → **Step 3: 구현**
  - `main.tsx`는 `chooseApp`으로 `lazy(() => import("./desk/DeskApp"))` 또는 `lazy(() => import("./MobileApp"))`를 고른다. Task 13에서 `./phone/PhoneApp`으로 바꾼다.
  - DeskApp은 이 태스크에서 빈 자리(`<RemoteRoot>` 안의 `"준비 중"`)로 둔다.
  - `core/base.css`에는 `PairScreen`·`NewSessionForm`·`BottomSheet`·`SessionMenu`·`HostMenu`·`.m-dot-*`·`.m-status-*`가 쓰는 규칙과 `--m-font`·`--m-mono`를 `mobile.css`에서 옮긴다. `mobile.css`에는 옛 레이아웃 규칙만 남긴다.

- [ ] **Step 4: 통과 확인** — 위 테스트, 그리고 `MobileApp.test.tsx`, `npm run typecheck`, `npm run build`.

- [ ] **Step 5: 커밋** — `feat: choose the desk or phone app once at load`

---

## Phase C — 원격 PC (DeskApp)

### Task 10: DeskApp

**Files:**
- Create:
  - `src/renderer/src/mobile/desk/DeskApp.tsx`, `DeskHeader.tsx`, `PaneHeader.tsx`, `DeskMenu.tsx`, `NewSessionDialog.tsx`, `SearchBar.tsx`
  - `shortcuts.ts`, `desk-prefs.ts`, `desk.css`
  - 테스트: `DeskApp.test.tsx`, `shortcuts.test.ts`, `desk-prefs.test.ts`
- Reuse:
  - core: `RemoteRoot`, `TerminalView`, `startSize`
  - list: `SessionList`, `listOrder`
  - 그 밖: `../NewSessionForm`, `../wide-layout`(`sessionIdFromHash`, `sessionHash`), `../session-list-model`(`nextAwaiting`, `awaitingCount`), `../use-session-viewing`, `../../session-labels`

**Interfaces:**
- Produces:
```ts
export type DeskCommand =
  | { type: "next" } | { type: "previous" } | { type: "nth"; index: number }
  | { type: "find" } | { type: "font"; step: 1 | -1 | 0 };
export function deskShortcut(event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">): DeskCommand | null;
export const DESK_FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18] as const;  // 기본 13
export function loadDeskPrefs(): { fontSize: number; listCollapsed: boolean; pinned: boolean };
export function saveDeskPref<K extends keyof ReturnType<typeof loadDeskPrefs>>(key: K, value: ReturnType<typeof loadDeskPrefs>[K]): void;
// 키: mcw.remote.desk.fontSize.v1 · mcw.remote.desk.listCollapsed.v1 · mcw.remote.desk.pinned.v1
export default function DeskApp(): JSX.Element;
```

- [ ] **Step 1: 실패하는 테스트**

`shortcuts.test.ts`:
- `it("maps Ctrl+Tab, Ctrl+Shift+Tab and Ctrl+1..9")`: `nth`의 index는 0..8.
- `it("maps Ctrl+F and the font keys")`: `Equal`·`NumpadAdd` → `{type:"font", step:1}`, `Minus`·`NumpadSubtract` → `step:-1`, `Digit0`·`Numpad0` → `step:0`(기본 크기로). 숫자 0은 nth가 아니다.
- `it("leaves Ctrl+B, Ctrl+C, Ctrl+V and plain keys to the terminal")`: 모두 `null`.

`desk-prefs.test.ts`:
- `it("defaults to 13px, an open list and no pin, and clamps a stored font to the steps")`

`DeskApp.test.tsx` (가짜 client·xterm, `RemoteRoot`는 셸 브리지 스텁으로):
- `it("is a header, a list and one terminal with no input box or key row")`: `getByRole("list",{name:"세션 목록"})`. 터미널 영역은 1개. `queryByLabelText("입력")`은 null.
- `it("opens the session from #session= and replaces the hash when switching, without history entries")`: `history.length`가 늘지 않는다.
- `it("shows the list when #session= names a missing session and sends no attach")` ★RF2
- `it("switches with Ctrl+Tab and Ctrl+2 in list order")`
- `it("jumps to the next waiting session from 대기 N")`
- `it("tells when the host holds the size and takes it back on click")`: 칸 머리줄의 "호스트가 크기 사용 중 — 누르면 가져옴" 버튼 → `resize` 전송.
- `it("stops, restarts, renames and removes from the pane menu, asking twice before removing")`: 메뉴 항목 "중지"·"재시작"·"이름 바꾸기"·"삭제"→"정말 삭제".
- `it("starts a new session in the chosen worktree and opens it when the host says started")`: `+` → 대화상자 → `create{projectId, kind, worktreeId, cols, rows}`. 크기는 마지막 측정값이다. 서버 `started` → 그 세션을 연다.
- `it("goes to another session when the open one is removed, without a refusal")`: `removed`가 오면 다음 세션을 열고 `role=alert`는 없다. ★RF1
- `it("collapses the list with the header button and remembers it")`: `"목록 접기"` 버튼, pref 저장.
- `it("changes the font with Ctrl+= and remembers it")`
- `it("opens the search bar with Ctrl+F and finds in the terminal")`

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/mobile/desk`

- [ ] **Step 3: 구현**
  - 루트 클래스는 `d-app`, 터미널 영역은 `d-terminal`이다(e2e가 쓴다).
  - 배치는 CSS grid `"head head" / "list main"`다. 목록 220px, 접으면 0.
  - `TerminalView`는 `key={session.id}`로 main 영역 한자리에만 둔다.
  - 단축키는 `window`의 capture 단계 `keydown`에서 `deskShortcut`으로 잡고, `preventDefault`·`stopPropagation`한다.
  - 보기 신호는 `useSessionViewing(client, bridge, openSession, ready, false, seenCapable)`다.
  - 머리줄 `⋯`에는 `leaveLabel` 항목 하나를 둔다.
  - 세션 메뉴의 "경로 복사"는 `SessionMenu`의 복사 방식을 따른다.

- [ ] **Step 4: 통과 확인** — 같은 명령, 그리고 `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: add the remote PC app with one terminal and a dense list`

### Task 11: 원격 창 — 위치·크기 기억, 최소 크기, 셸 platform

**Files:**
- Create: `src/main/remote-client/remote-window-bounds.ts`, `remote-window-bounds.test.ts`
- Modify:
  - `src/main/remote-client/remote-windows.ts:111-165`(생성 옵션, close 시 저장, show 뒤 maximize)
  - `src/main/runtime.ts`(저장소·`screen` 작업 영역 주입)
- Test: `src/main/remote-client/remote-windows.test.ts`

**Interfaces:**
- Produces:
```ts
export interface SavedWindowBounds { x: number; y: number; width: number; height: number; maximized: boolean }
export interface WindowBoundsStore { get(hostId: string): SavedWindowBounds | null; set(hostId: string, bounds: SavedWindowBounds): void }
export function createWindowBoundsStore(filePath: string): WindowBoundsStore;
export function fitsOnScreen(bounds: SavedWindowBounds, workAreas: Array<{ x: number; y: number; width: number; height: number }>): boolean;
// RemoteWindows options += bounds?: WindowBoundsStore; workAreas?(): Rectangle[]
```

- [ ] **Step 1: 실패하는 테스트**

`remote-window-bounds.test.ts`:
- `it("round-trips bounds per host through the file")`
- `it("ignores a broken file")`
- `it("accepts bounds whose title bar is on a work area and rejects ones left on a removed monitor")`: 판정은 창 위쪽 가운데 40px 띠가 어느 작업 영역과 겹치는지다.

`remote-windows.test.ts`:
- `it("opens at 1200x800 content with an 800x500 minimum when nothing was saved")`
- `it("restores saved bounds and maximizes after showing")`
- `it("saves the normal bounds and the maximized state when the window closes")`
- `it("drops saved bounds that no longer fit a screen")`

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/main/remote-client`

- [ ] **Step 3: 구현**
  - 저장 경로는 `userData/remote-windows.json`이다. 쓰기는 기존 json 원자적 쓰기를 따른다.
  - 저장 값이 있으면 `x,y,width,height`(바깥 크기)를 쓰고 `useContentSize`는 끈다. 없으면 지금처럼 콘텐츠 1200×800이다.
  - `close` 때 `getNormalBounds()`와 `isMaximized()`를 저장한다.
  - `src/preload/remote-shell.ts`에 `platform: () => "desktop"`을 더한다(Task 9에서 이미 했으면 건너뛴다).

- [ ] **Step 4: 통과 확인**

- [ ] **Step 5: 커밋** — `feat: remember each remote window's position, size and maximized state`

### Task 12: 원격 PC e2e

**Files:**
- Modify: `e2e/remote-window.spec.ts`, `e2e/remote-copy.spec.ts`, `e2e/remote-visual.spec.ts`
- Create: `e2e/remote-size.spec.ts`(`remote-window.spec.ts`의 beforeAll 구성을 복사)

- [ ] **Step 1: 새 시나리오 작성** (`remote-size.spec.ts`)
- `test("fits the remote terminal through resize, maximize and restore without re-attaching")`:
  - `remote.on("websocket", ws => ws.on("framesent", …))`로 `attach` 수를 센다.
  - `setContentSize(1000,650)` → `maximize` → `restore` 각각 뒤에, 호스트 `terminals.list()`의 cols/rows가 원격 칸의 FitAddon 제안과 같아야 한다(`remote.evaluate`로 `.d-terminal`의 xterm 크기 비교).
  - 처음 attach 뒤 `attach`는 0회 더 간다.
- `test("keeps the remote size when the host terminal only answers a query")`:
  - 원격이 own인 상태에서 세션에 질의 출력을 보낸다. Windows는 `[Console]::Write([char]27 + '[c')`, Linux는 `printf '\033[c'`.
  - 2초 동안 호스트 owner가 기기 그대로다(`page.evaluate(() => window.multiCliWork.terminals.sizeOwners())`에 그 세션이 있다).
- `test("reopens the remote window where it was")`:
  - `setBounds({x:120,y:80,width:1100,height:700})` → 닫기 → 다시 열기 → `getBounds()`가 같다(±2px).
- `test("hands the size back when the host window is focused")`:
  - 원격 own → `app.evaluate`로 메인 창 `focus()` → owner가 desktop이고, 원격 칸 머리줄에 "호스트가 크기 사용 중"이 뜬다.

- [ ] **Step 2: 실행해 실패 확인** — `npm run build` 후 `npx playwright test e2e/remote-size.spec.ts`. 예상: Task 1~3·10·11이 들어갔으니 대부분 PASS다. 실패하면 원인을 고친다(새 UI 선택자를 맞추는 일 포함).

- [ ] **Step 3: 기존 spec 맞추기**
  - `remote-window.spec.ts`:
    - `.m-wide` 대신 DeskApp 루트(`.d-app`)를 쓴다. 행 선택자는 `getByRole("list",{name:"세션 목록"}).getByRole("button")`이다.
    - 크기 안내 문구는 "호스트가 크기 사용 중"이고, "다시 맞추기"는 안내 버튼 클릭이다.
    - 세션 관리는 칸 머리줄 `⋯` 메뉴로 한다.
    - `hostSelection` 단언(원격 새 세션이 호스트 선택을 바꿈)을 지운다. 원격이 호스트 그리드를 건드리지 않기 때문이다.
    - 314-344행(프로젝트 트리·레이아웃·미러 place)은 "새 세션 대화상자에서 `작업 위치`로 feat/remote 고르기"로 바꾼다.
  - `remote-copy.spec.ts`: `scale(` 검사와 포커스 없는 칸 부분을 지운다. Ctrl+C 복사 단언은 남긴다.
  - `remote-visual.spec.ts`: 미러 비교 대신 DeskApp 1440×900 캡처 한 장과, 칸 머리줄·목록 행 높이 단언(24px)을 둔다.

- [ ] **Step 4: 통과 확인** — `npx playwright test e2e/remote-window.spec.ts e2e/remote-copy.spec.ts e2e/remote-visual.spec.ts e2e/remote-size.spec.ts e2e/desktop.spec.ts`

- [ ] **Step 5: 커밋** — `test: cover remote window sizing end to end`

---

## Phase D — 폰 (PhoneApp)

### Task 13: PhoneApp — 아래 막대, 서랍=목록, 레일

**Files:**
- Create: `src/renderer/src/mobile/phone/PhoneApp.tsx`, `BottomBar.tsx`, `phone-history.ts`, `phone.css`, `PhoneApp.test.tsx`, `BottomBar.test.tsx`
- Modify:
  - `main.tsx`: phone 경로를 `./phone/PhoneApp`으로
  - `use-session-drawer.ts`: `OverlayName`에 `"composer"` 추가
  - `SessionMenu.tsx`: 스타일만. 행 40px·14px. `fitState` prop을 `mode: SizeMode`로
  - `NewSessionForm.tsx`(sheet 변형): 스타일만. 선택 상자·에이전트 버튼·시작 버튼을 40px 안팎으로 줄여 475×489에서 스크롤 없이 들어가게
- Reuse: `RemoteRoot`, `TerminalView`, `SessionList`, `BottomSheet`, `NewSessionForm variant="sheet"`, `HostMenu`, `useOverlayEntry`, `useSessionViewing`, `nextAwaiting`·`awaitingCount`, `phoneQuickKeys(true)`

**Interfaces:**
- Produces:
```ts
export interface BottomBarProps {
  session: RemoteSessionSummary;
  approval: boolean;
  showDrawerButton: boolean;
  waiting: number;
  composerOpen: boolean;
  onDrawer(): void;
  onJumpWaiting(): void;
  onToggleComposer(): void;
  onMenu(): void;
  onKey(data: string): void;   // 승인 키 → TerminalViewHandle.send
}
export default function PhoneApp(): JSX.Element;
```

- [ ] **Step 1: 실패하는 테스트**

`BottomBar.test.tsx`:
- `it("shows the session and 대기 N, ⌨ and ⋯ normally")`
- `it("turns into 1 2 3 Esc ⏎ while awaiting approval, at the same height")`: 버튼 접근성 이름은 `phoneQuickKeys(true)`의 hot 키다. 클래스 `p-bar-approval`. 막대 요소는 같은 노드다.
- `it("hides ☰ beside a rail")`

`PhoneApp.test.tsx` (`matchMedia` 스텁으로 narrow·rail):
- `it("opens on the list and pushes one history entry per opened session")`
- `it("opens the same list as a drawer from ☰ and closes it with Back")`
- `it("keeps the same terminal when the fold opens into a rail")`: narrow → rail로 바꿔도 `terminals.length === 1`이고 `attach`가 추가로 가지 않는다.
- `it("draws no top bar: the terminal fills down to a 28px bar")`: `.m-topbar` 없음, `.p-bar` 1개.
- `it("sends approval keys through the terminal handle, claiming first")`: yielded에서 "1"을 누르면 `resize` 다음 `write "1"`.
- `it("goes back to the list when the open session is removed, without a refusal")` ★RF1
- `it("shows the list for a link to a missing session and sends no attach")` ★RF2
- `it("collapses the rail and remembers it")`(`railCollapsed` pref)
- `it("shows a thin notice when the PC holds the size and takes it back on tap")`: yielded면 터미널 위에 한 줄 안내("PC가 크기 사용 중 — 누르면 가져옴")가 뜨고, 탭하면 `resize`를 보낸다.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/mobile/phone`

- [ ] **Step 3: 구현**
  - 루트는 `<div class="p-app" data-layout="narrow|rail">`다. 자식 순서는 `<aside class="p-list">`(SessionList와 위 한 줄 머리), `<main class="p-main">`(TerminalView와 BottomBar)으로 늘 같다.
  - narrow에서 목록은 세션이 없을 때 전체 화면이고, 서랍이 열렸을 때 오버레이(`min(86vw, 320px)`)다.
  - history 처리(`SESSION_ENTRY`, `showSession`, `showList`, popstate·hashchange)는 `MobileApp.tsx:34-195`에서 `phone-history.ts`로 옮긴다.
  - 서랍이 열리면 main에 `inert`를 둔다. `useSessionViewing`의 `covered`는 서랍 열림이다.
  - 목록 머리의 "대기 N"은 `waitingOnly` 토글이다. 막대의 "대기 N"은 다음 대기 세션으로 간다.

- [ ] **Step 4: 통과 확인** — 같은 명령, 그리고 `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: add the phone app with one bottom bar and one list`

### Task 14: 입력 패널, 측정 동결, 핀치 글자 크기

**Files:**
- Create: `src/renderer/src/mobile/phone/ComposerPanel.tsx`, `ComposerPanel.test.tsx`, `pinch.ts`, `pinch.test.ts`, `use-keyboard-open.ts`, `use-keyboard-open.test.ts`
- Modify: `phone-prefs.ts`(숫자 pref), `PhoneApp.tsx`(⌨ → 패널, frozen, 핀치), `src/renderer/src/mobile/core/TerminalView.tsx`(두 손가락 터치를 `onPinch`로 넘김)

**Interfaces:**
- Produces:
```ts
export const PHONE_FONT_SIZES = [9, 10, 11, 12, 13, 14, 16] as const;   // 기본 인덱스 2(11px)
export function pinchFontIndex(startIndex: number, startDistance: number, distance: number): number;
export function useKeyboardOpen(): boolean;
export function loadPhoneNumber(name: "fontIndex", fallback: number): number;
export function savePhoneNumber(name: "fontIndex", value: number): void;  // 키 mcw.remote.fontIndex.v1
// TerminalViewProps += onPinch?(phase: "start" | "move" | "end", distance: number): void
export interface ComposerPanelProps { onSend(data: string): void; onClose(): void }
```

- [ ] **Step 1: 실패하는 테스트**
- `pinch.test.ts`:
  - `it("steps once per 15% of spread and clamps to the font steps")`:
    - `(2, 100, 116)` → 3
    - `(2, 100, 132)` → 4
    - `(2, 100, 86)` → 1
    - `(0, 100, 50)` → 0
    - `(6, 100, 300)` → 6
- `use-keyboard-open.test.ts`:
  - `it("is open when the visual viewport loses more than 15% of its height at the same width")`
  - `it("re-bases when the width changes (fold or unfold)")`
- `ComposerPanel.test.tsx`:
  - `it("sends the text with Enter as one input and clears it")`: `encodeComposerInput` 결과로 `onSend`.
  - `it("has the quick key row above the input")`: `QUICK_KEYS` 접근성 이름들.
- `PhoneApp.test.tsx` 추가:
  - `it("freezes the terminal size while the composer is open")`: ⌨ → TerminalView `frozen` true(`t-frozen` 클래스). 측정 신호에도 `resize`가 없다. 닫으면 1회.
  - `it("closes the composer with Back")`
  - `it("changes the font with a pinch and remembers it")`: `onPinch` start 100 / move 132 / end → `fontSize` 13, pref 저장.

- [ ] **Step 2: 실패 확인** → **Step 3: 구현**
  - frozen = 패널 열림 || 키보드 열림이다.
  - TerminalView에서 두 손가락 `touchstart`·`touchmove`는 스크롤하지 않고 `onPinch`로 넘긴다. 한 손가락은 지금 그대로다.

- [ ] **Step 4: 통과 확인**

- [ ] **Step 5: 커밋** — `feat: keep the phone terminal size still while typing and pinch to change the font`

### Task 15: Android 셸 — 접고 펴도 액티비티 유지

**Files:**
- Modify: `android/app/src/main/AndroidManifest.xml:44`, `android/version.properties`

- [ ] **Step 1: 수정**
  - `SessionActivity`의 `android:configChanges`를 `"orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden"`로 바꾼다.
  - `shellVersionCode=5`, `shellVersionName=0.3.1`.

- [ ] **Step 2: 확인** — `android/`에서 `./gradlew testDebugUnitTest assembleDebug`(Windows는 `gradlew.bat`). 예상: BUILD SUCCESSFUL. SDK가 없으면 실행하지 못했다고 기록하고, CI android 잡으로 미룬다.

- [ ] **Step 3: 커밋** — `fix: keep the phone session screen when the fold opens or closes`

### Task 16: 폰 e2e

**Files:**
- Modify: `e2e/mobile.spec.ts`

- [ ] **Step 1: 맞추기**
  - 폰 창 URL에 `?ui=phone`을 붙인다(Electron 창은 `pointer: fine`이다).
  - 첫 크기는 `475×489`다.
  - 행 선택자: `getByRole("list",{name:"세션 목록"}).getByRole("button")`
  - 입력: 막대의 ⌨ → `getByLabel("입력")` → `"전송"`
  - 맞춤 단언(`scrollWidth <= clientWidth + 1`)과 터치 스크롤·휠 단언은 그대로 둔다.
  - 새로 둔다: `setViewportSize(932,492)`로 레일로 바꾼 뒤 `attach` 프레임이 늘지 않는다(`phone.on("websocket")`).
  - 새로 둔다: 크롬 높이 단언. `.p-bar` 높이가 28px이고 `.m-topbar`는 없다.

- [ ] **Step 2: 실행** — `npm run build` 후 `npx playwright test e2e/mobile.spec.ts`. 예상: PASS.

- [ ] **Step 3: 커밋** — `test: cover the new phone screen end to end`

- [ ] **Step 4: 사용자 점검**
  1. 스크래치패드 vite 하네스(`root: src/renderer`, alias, CSP 제거, `McwShell` 스텁, `routeWebSocket`)를 LAN/Tailscale로 띄운다.
  2. 사용자 폴드에서 접음·펼침·승인 막대·⌨·핀치를 본다.
  3. 피드백을 받아 고치고, 고친 것은 이 태스크에 커밋한다.

---

## Phase E — 정리

### Task 17: 옛 코드 삭제, 호스트 `view` 경로 제거, 문서

**Files:**
- Delete(`src/renderer/src/mobile/`):
  - `MobileApp.tsx`(+test), `SessionScreen.tsx`(+test), `MirrorGrid.tsx`(+test), `pane-grid.ts`(+test)
  - `ProjectTree.tsx`(+test), `SessionDrawer.tsx`, `SessionGroups.tsx`(+test), `SessionList.tsx`(+test, 옛 목록)
  - `auto-fit.ts`(+test), `initial-size.ts`(+test), `mobile.css`, `phone.css`
- Modify:
  - `wide-layout.ts`: 해시 도우미만 남긴다. `wide-layout.test.ts`.
  - `src/shared/remote-types.ts`: `RemoteViewAction`, `parseViewAction`, `view` 메시지, `RemoteMirror{tree, view}`를 지운다. `RemoteMirror = { theme?, labels? }`.
  - `src/main/remote/remote-session-hub.ts`: `case "view"`, gateway `requestView`.
  - `src/main/runtime.ts`: `requestView`, `mirror:view-requested`.
  - `src/preload/index.ts`, `index.d.ts`: 그 채널 수신.
  - `src/renderer/src/App.tsx`: `applyViewRequest`와 수신부. `buildRemoteMirror` 입력 축소.
  - `src/renderer/src/app/remote-mirror.ts`(+test): theme·labels만.
  - `src/main/ipc.ts`: `validateRemoteMirror`.
  - `README.md`, `docs/installation.md`: 모바일·원격 절.
  - 스펙 상태 줄을 "구현됨"으로 바꾼다.

- [ ] **Step 1: 지우고 고친 뒤 남은 참조 찾기** — `rg -n "MirrorGrid|SessionScreen|auto-fit|initial-size|RemoteViewAction|requestView|mirror:view-requested|applyViewRequest|ProjectTree|pane-grid" src e2e`. 예상: 결과 없음.

- [ ] **Step 2: 테스트 고치기**
  - `remote-mirror.test.ts`는 theme·labels만 본다.
  - `remote-session-hub.test.ts`·`remote-types.test.ts`에서 view 사례를 지운다.
  - `ipc.test.ts`의 미러 검증 사례를 줄인다.
  - `App.test.tsx`에서 view 요청 사례를 지운다.

- [ ] **Step 3: 전체 확인**
  - `npm run typecheck`
  - `npx vitest run --pool=threads --maxWorkers=2`
  - `npm run build`
  - `npx playwright test e2e/mobile.spec.ts e2e/remote-window.spec.ts e2e/remote-copy.spec.ts e2e/remote-visual.spec.ts e2e/remote-size.spec.ts e2e/desktop.spec.ts`
  - 예상: 모두 PASS.

- [ ] **Step 4: 문서**
  - `docs/installation.md` "모바일(Android) 컴패니언" 절에서 바꿀 것: 아래 막대, 승인 키, ⌨ 입력, 핀치 글자 크기, 셸 0.3.1 재설치 안내.
  - 같은 파일 "다른 PC에서 이어받기" 절에서 바꿀 것: 원격 전용 화면, 터미널 1개, 단축키, 크기 규칙(마지막으로 손댄 쪽), 창 위치 기억.
  - `README.md` 설정 표의 원격 행은 필요한 만큼만 고친다.

- [ ] **Step 5: 커밋** — `refactor: remove the host-grid mirror and the old phone screens`

---

## 실행 순서와 확인 지점

1. Phase A(Task 1~3) 뒤: `npx vitest run --pool=threads src/main`과 `npm run typecheck`. 서버 수정만으로 옛 UI의 핑퐁 일부(원인 1·2)가 사라진다.
2. Phase B(Task 4~9) 뒤: 앱은 그대로 동작한다. 폰은 옛 MobileApp, PC는 빈 DeskApp이다. 그래서 Task 9와 Task 10은 같은 날 이어서 하고, Task 9만 끝난 상태로 오래 두지 않는다.
3. Phase C(Task 10~12) 뒤: 원격 PC 완성. 사용자에게 두 PC 수동 확인을 부탁한다.
4. Phase D(Task 13~16) 뒤: 폰 완성. 사용자 폴드 점검.
5. Phase E(Task 17) 뒤: 전체 검증. 릴리스는 사용자의 "배포 ㄱ"를 기다린다.
