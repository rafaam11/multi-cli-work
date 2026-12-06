# 모바일·원격 PC 화면 재구성 설계

> 상태: 구현됨 (2026-12-07). 승인 2026-12-06
> 범위: 폰 컴패니언 웹 화면과 원격 PC 창을 공통 코어 하나 + 앱 둘(PhoneApp, DeskApp)로 다시 짠다. 터미널 크기 규칙을 다시 정하고 크기 버그를 고친다.
> 선행 설계: [모바일 컴패니언](2026-09-30-mobile-companion-design.md), [원격 PC 창](2026-10-03-remote-pc-window-design.md), [모바일 문맥·알림](2026-10-26-mobile-context-design.md). 이 문서가 원격 PC 창 §3.3(넓은 화면)·§6(터미널 크기)과 2026-10-26의 호스트 그리드 따라 그리기를 대체한다.

## Context

사용자 요청(2026-12-06):
- 폰 앱 화면에 불필요한 UI가 많고 정보 밀도가 낮다. 글자를 줄여서라도 한 화면에 더 많이 보이게 하고 싶다.
- 원격 PC 창은 창 크기 버그가 많다. 메인 UI를 어설프게 흉내 내 불완전해서 쓰기 불쾌하다.
- 둘 다 처음부터 다시 짠다는 생각으로 리팩토링한다.

### 사용자가 정한 것

| 항목 | 결정 |
|---|---|
| 원격 PC 방향 | **원격 전용 화면.** 메인 UI 흉내(호스트 그리드 따라 그리기)를 버린다 |
| 원격 PC 터미널 수 | **항상 1개.** 분할 없음, 목록·단축키로 전환 |
| 폰 용도 | **주로 보기·승인.** 입력창은 평소 숨기고 필요할 때 꺼낸다 |
| 폰 막대 | **아래 막대 하나(28px).** 평소엔 세션 정보, 승인 대기 땐 같은 자리에 1·2·3·Esc·⏎ |
| 폴드 편 화면(932×492) | **좁고 촘촘한 레일**(~190px) + 터미널 |
| Android 셸 | **APK 수정 포함.** 접고 펼 때 화면이 다시 로드되지 않게 한다 |
| 겪는 크기 증상(전부) | 줄바꿈·잘림 / 호스트와 크기 다툼 / 리사이즈 때 깜빡임 / 칸이 작고 흐림 / 창 크기·위치 초기화 |

### 구현자가 정하고 사용자에게 알린 것

- 크기 규칙: 마지막으로 손댄 쪽이 크기를 가진다. 세션을 여는 것도 손대는 것으로 친다.
- 원격 PC 창은 세션을 바꿔도 크기를 쥐고 있다(깜빡임 방지). 폰은 폭이 좁아서 화면을 떠날 때 돌려준다.
- 폰 기본 글자 12px. 두 손가락 핀치로 크기를 바꾸고 그 값을 기억한다. (처음엔 11px로 정했으나 2026-12-07 폴드 확인에서 사용자가 "글자 크기 조금은 더 키워도 될 듯"이라고 해 12px로 올렸다.)
- 목록은 하나로 합친다(폰 행 28px).
- 순서: 크기 버그 재현 → 공통 코어 → 원격 PC → 폰 → 정리.

## 현재 구조 (탐색 결과)

- 폰과 원격 PC 창은 **같은 웹 번들**을 쓴다. 코드는 `src/renderer/src/mobile/`, 진입점은 `src/renderer/mobile.html`이고, 호스트 PC가 `/mobile/`로 서빙한다.
  - 폰은 Android WebView 셸 `android/.../SessionActivity.kt`가 로드한다.
  - 원격 PC는 `src/main/remote-client/remote-windows.ts`의 BrowserWindow가 로드한다. 크기는 1200×800, 최소 900×600이고 위치·크기를 기억하지 않는다.
- `MobileApp.tsx`(588줄) 한 컴포넌트가 4갈래(narrow / rail / wide / wide+mirror)를 모두 그린다. `SessionScreen.tsx`(905줄)는 폰 화면과 PC 패인을 겸한다. 배치는 `wide-layout.ts`의 미디어 쿼리로만 갈린다.
- 원격 PC의 "메인 UI 흉내"는 `MirrorGrid.tsx`다. `view` 요청은 다음 순서로 흐른다:
  1. 클라이언트가 `view` 메시지를 보낸다.
  2. hub `remote-session-hub.ts:320`이 받는다.
  3. runtime이 메인 창에 `mirror:view-requested`를 보낸다.
  4. `App.tsx`의 `applyViewRequest`가 처리한다.
- **웹 UI와 hub는 늘 같은 빌드다.** 원격 창과 폰 모두 호스트 번들을 로드하기 때문이다. 그래서 웹 UI가 쓰는 프로토콜은 자유롭게 바꿀 수 있다. 버전이 엇갈릴 수 있는 면은 셋뿐이다: 셸 브리지(`McwShell`: Android `McwShellBridge.kt`, 데스크톱 `src/preload/remote-shell.ts`), main의 상태 연결(`host-status-link`), APK의 `assets/legacy-viewing.js`.

## 크기 버그의 원인

코드 읽기와 검토로 확인한 후보이고, 재현은 1단계에서 한다.

1. **호스트 xterm의 자동 응답이 "사람 입력"으로 잡힌다.** 프로그램의 질의(DA·CPR·DSR, OSC 10/11 색)에 xterm이 `onData`로 답하면, `src/main/ipc.ts:772-781`의 `terminals:write`가 `desktopInput`으로 크기를 회수한다. 걸러 내는 것은 포커스 보고(`\e[I`·`\e[O`)뿐이다. 호스트 앞에 아무도 없어도 회수가 일어난다.
2. **끊긴 연결의 늦은 정리가 새 연결의 크기를 되돌린다.** hub `drop()`(`remote-session-hub.ts:388-393`)은 닫힌 소켓의 기기 크기를 `deviceRelease`로 돌려준다. 서버는 죽은 소켓을 30초 핑으로만 알아채므로, 클라이언트가 1~5초 만에 다시 붙어 가져간 크기를 30~60초 뒤에 돌려줘 버린다. 소유는 deviceId 단위로 기록된다.
3. **미러 그리드**: 포커스 칸만 크기를 가져가고 나머지는 CSS `scale()`로 보여 준다. 그래서 흐리고 마우스 좌표가 틀어진다. 원격의 `view` 요청이 호스트 그리드를 바꾸면 호스트 패인 크기가 변하고, `desktopResize`가 크기를 회수한다.
4. `SessionScreen` 터미널 effect가 `wide`에 의존한다(`SessionScreen.tsx:460`). 그래서 레이아웃이 바뀌면 터미널을 통째로 다시 만든다.
5. **자동 맞춤 타이밍이 어긋난다.** 디바운스가 150ms(데스크톱은 40ms)이고 창 resize와 ResizeObserver가 타이머 하나를 같이 쓴다. 재연결 때는 다시 재지 않는다. 시작 크기 상수가 실제 CSS와 어긋난다.
6. 원격 창 위치·크기를 기억하지 않는다. e2e는 창 크기 변경을 다루지 않는다.
7. **접고 펼 때 페이지가 다시 로드된다.** `AndroidManifest.xml`의 `SessionActivity` `configChanges`가 `orientation|screenSize|keyboardHidden`뿐이고 `smallestScreenSize|screenLayout`이 없다. 그래서 접고 펼 때 액티비티가 다시 만들어지고 페이지가 다시 로드된다.

---

## 설계

### 1. 구조: 공통 코어 하나, 앱 둘

진입점은 `/mobile/` 하나로 유지한다. 구버전 클라이언트도 같은 주소를 연다. `main.tsx`가 로드 시점에 한 번만 앱을 고르고, 이후 폭이 바뀌어도 바꾸지 않는다.

1. URL에 `?ui=desk|phone`이 있으면 그대로 따른다. 테스트·디버그용이다.
2. 셸이 있으면:
   - `platform?.() === "desktop"`이면 **DeskApp**.
   - `isForeground`가 있으면(Android, DeX 포함) **PhoneApp**.
   - `platform`도 `isForeground`도 없으면 구 데스크톱 preload이거나 0.3.0 전의 Android 셸이다. 3번처럼 `(pointer: fine)`으로 가른다(마우스면 **DeskApp**, 아니면 **PhoneApp**).
3. 셸이 없으면 `matchMedia("(pointer: fine)")`이 참일 때 **DeskApp**(PC 브라우저), 아니면 **PhoneApp**.

각 앱은 `React.lazy`로 나눈다. 두 앱 모두 `window.__mcwSessionViewingV2 = true`를 유지한다(구 APK의 `legacy-viewing.js`가 새 DOM을 긁지 않게).

```
src/renderer/src/mobile/          (경로 유지 — 빌드 입력·서빙 경로 그대로)
  main.tsx              앱 고르기
  core/                 두 앱 공용
    use-remote-connection.ts   RemoteClient 수명, sessions/catalog/refusal/hostId/labels/theme
    terminal-view.tsx          xterm 하나 = 세션 하나. attach·replay·data·size·exit, 크기 정책 연결
    size-policy.ts             (auto-fit.ts 대체) own / yielded / pinned 상태기계
    terminal-fit.ts            ResizeObserver + rAF 합치기 + 40ms 꼬리 디바운스, DPI 변화 감지, 측정 동결
  list/SessionList.tsx         촘촘한 목록 하나 (variant: phone | rail | desk)
  desk/   DeskApp, DeskHeader, PaneHeader, shortcuts, desk.css
  phone/  PhoneApp, BottomBar, ComposerPanel, Drawer, pinch, phone.css
```

**재사용**(옮기거나 그대로 import):
- `src/shared/remote-client.ts`, `mobile/session-list-model.ts`, `mobile/session-groups.ts`
- `terminal-input.ts`(`encodeComposerInput`, `createReplayGate`, `clipboardKeyAction`, `phoneQuickKeys`)
- `touch-scroll.ts`, `use-session-viewing.ts`, `use-session-drawer.ts`(`useOverlayEntry`)
- `shell-bridge.ts`(`platform` 추가), `color-scheme.ts`, `phone-prefs.ts`, `BottomSheet`, `PairScreen`
- 스타일만 바꿔 쓰는 것: `NewSessionForm`, `SessionMenu`, `HostMenu`
- `src/renderer/src/renderer-typography.ts`(PC 터미널 13px/1.25), `theme-colors.css` 토큰

**없애는 것**:
- `MirrorGrid.tsx`, `pane-grid.ts`, `ProjectTree.tsx`, `SessionScreen.tsx`, `SessionDrawer.tsx`, `SessionGroups.tsx`(목록으로 흡수)
- `wide-layout.ts`의 미디어 쿼리(해시 도우미는 남김), `auto-fit.ts`, 옛 `mobile.css`·`phone.css`
- 호스트의 `view` 경로 전체: `RemoteViewAction`과 `view` 메시지·파서, hub `case "view"`, gateway `requestView`, runtime `mirror:view-requested`, `App.tsx` `applyViewRequest`와 그 수신부
- `RemoteMirror`는 `theme`·`labels`만 남긴다. 함께 줄일 곳: `src/renderer/src/app/remote-mirror.ts` `buildRemoteMirror`, `ipc.ts` `validateRemoteMirror`, `remote-types.ts` 파서

### 2. 터미널 크기 규칙

**상태 셋**
- **own**: 이 화면이 크기를 정한다.
- **yielded**: 다른 쪽이 가졌다. PTY 크기로 그리고 넘치면 자른다. 얇은 안내 "호스트가 크기 사용 중 — 누르거나 입력하면 가져옴"을 띄운다.
- **pinned**: "호스트 크기 유지"를 켰다. PTY 크기로 그리고 가로로 스크롤한다. 기기에 기억한다.

**규칙**
- **열면 own**이다. 목록 클릭, 단축키, "대기 N", 알림 링크, 방금 만든 세션 모두 해당한다. `attached` 뒤 재서 `resize`를 보낸다. pinned를 켜 둔 경우는 예외다.
- **yielded에서 다시 가져오는 계기**: 터미널에서의 키 입력(`keydown`이다. `onData`가 아니다), 입력창 전송, 빠른 키·승인 키, 선택 영역이 없을 때의 클릭·탭, PC 창 크기 변경, 안내 줄 누르기. 이때 `resize`를 입력보다 먼저 보낸다.
  - `onData`는 xterm의 자동 응답·마우스·휠 보고도 실어 나르므로 계기로 쓰지 않는다.
- 다른 쪽의 `size`·`attached`가 소유자를 바꾸면 own → yielded로 간다. yielded 동안은 자동 재측정을 멈춘다.
- **측정 경로는 `terminal-fit.ts` 하나다.**
  - 쓰는 신호: ResizeObserver, 글자 크기 변경, `matchMedia('(resolution: Ndppx)')` 변화, attach 직후.
  - 처리: rAF로 합치고 40ms 꼬리 디바운스를 건다.
  - 중복 생략: own일 때 마지막으로 보낸 크기와만 비교해서 생략한다. 가져오기(claim)는 PTY가 이미 같은 크기여도 항상 보낸다.
- **재연결**: own이면 다시 재서 보낸다. yielded면 그대로 둔다. 손대지 않았는데 조용히 가져오는 일은 없다.
- **떠날 때**:
  - 폰: 세션 화면을 떠나면(다른 세션, 목록, 뒤로) own일 때 `releaseSize` → `detach`. 지금과 같다.
  - PC: 세션을 바꾸면 `detach{keepSize: true}`로 크기를 쥔 채 떼어 낸다. 창을 닫으면(연결 종료) 전부 돌려준다.
  - 호스트: **메인 창이 포커스를 얻으면** 그 창에 보이는 세션(`setExposedSessions`로 이미 아는 것) 중 기기가 쥔 것을 되찾는다. 사용자가 호스트 PC로 돌아왔다는 신호다.
  - 호스트: 포커스된 메인 창에서 **세션을 고르면**(`terminals:select`) 기기가 쥔 그 세션의 크기를 되찾는다. 여는 것도 손대는 것이다. 보이는 패인이 바뀐 것(`set-visible-sessions`)만으로는 되찾지 않는다 — 자동으로도 바뀌기 때문이다.
- **터미널은 세션 id로만 다시 만든다.** 접기·펴기, PC 창 크기 변경, 최대화를 해도 같은 xterm 인스턴스를 쓴다. React 트리에서 터미널 위치를 고정하고, 배치는 CSS grid 영역으로만 바꾼다.
- **폰의 높이 변화로 PTY를 흔들지 않는다.**
  - 아래 막대는 높이가 늘 28px이다(승인 모드도 같다).
  - ⌨ 입력 패널이 열린 동안, 그리고 소프트 키보드가 올라온 동안에는 측정을 동결한다. 터미널을 아래 맞춤으로 잘라 보여 준다(최근 줄이 보이게).
  - 접기·펴기처럼 폭이 바뀌는 변화만 `resize`로 이어진다.
- **새 세션 시작 크기**: 지금 보이는 터미널의 측정값을 쓰고, 없으면 실제 레이아웃 요소를 DOM에서 재서 어림한다. 상수는 쓰지 않는다.
- CSS `scale()`로 축소해 보여 주는 칸은 없다.

**서버 쪽 수정**(1단계 재현으로 원인을 확인한 뒤에만):
- `ipc.ts` `terminals:write`의 "사람 입력" 판정에서 터미널 질의 응답을 뺀다: DA `\e[?…c`·`\e[>…c`, CPR `\e[n;mR`, DSR, OSC 10/11/12 색 응답. 마우스·휠 보고는 사람 동작이므로 남긴다.
- hub `drop()`: 같은 기기의 다른 살아 있는 연결이 그 세션에 붙어 있으면 돌려주지 않는다. 아니면 소유를 연결 단위로 기록한다.
- hub: `detach`에 선택 필드 `keepSize`를 추가한다.
- 메인 창 포커스 회수: `runtime.ts`의 메인 창 `focus` 이벤트 → `size-arbiter`에 보이는 세션 목록을 넘겨 회수.
- 호스트 선택 회수: `ipc.ts` `terminals:select` → `onSessionOpened` → `size-arbiter.desktopOpened`(메인 창에 포커스가 있을 때만).
- 돌려줄 때 호스트 크기 기록이 없는 세션(호스트 화면에 한 번도 안 뜬 것)은 원격 크기로 남는다. 이건 구현자가 판단한다(기본 크기로 되돌리거나 그대로 둠).

### 3. 원격 PC 화면 (DeskApp)

```
┌ 회사PC ● 연결됨 · 대기 2 ──────────── ◧ + ⋯ ┐  머리줄 28px
│ ▾ multi-cli-work       │● claude-2 · mcw/main ⋯│  칸 머리줄 24px
│  ◐ claude-2 ui-fix 승인│                       │
│  ● claude-1 main  작업 │  터미널 13px/1.25     │
│ ▾ bolt                 │                       │
│  ○ pwsh-1        끝남  │                       │
└────────────────────────┴───────────────────────┘
```
- **머리줄(28px)**:
  - 호스트 이름, 연결 점, "대기 N"(누르면 다음 대기 세션)
  - ◧ 목록 접기(버튼만. Ctrl+B는 readline·Claude Code 키라 가로채지 않는다)
  - `+` 새 세션, `⋯` 메뉴(호스트 목록으로 / 연결 해제)
- **목록(기본 220px)**: `SessionList variant="desk"`.
  - 폴더별로 묶고, 접힘은 호스트별로 기억한다.
  - 행은 24px 한 줄: 점, 이름, 브랜치, 상태, 마지막 활동 시각(`updatedAt`).
  - 숨김 선반은 아래에 접어 둔다.
- **터미널은 1개.** 칸 머리줄(24px):
  - 점, 이름(두 번 눌러 이름 바꾸기), 폴더·브랜치, 상태, yielded 안내.
  - `⋯` 메뉴: 이름 바꾸기, 경로 복사, 호스트 크기 유지, 중지/재시작, 삭제(화면 안에서 한 번 더 확인).
- **입력창과 빠른 키 줄은 없다.** 복사·붙여넣기는 지금 규칙(`clipboardKeyAction`) 그대로다.
- **단축키**(호스트 키맵과 같은 키):
  - Ctrl+Tab / Ctrl+Shift+Tab: 다음·이전 세션
  - Ctrl+1..9: n번째 세션
  - Ctrl+F: 검색(`@xterm/addon-search`)
  - Ctrl+= / Ctrl+− / Ctrl+0: 글자 크기(기억)
- **새 세션**: 머리줄 `+`에서 작은 대화상자를 연다. 폴더·워크트리·에이전트를 고르고, catalog가 워크트리를 이미 준다.
- **창(클라이언트 main)**:
  - `remote-windows.ts`가 호스트별 위치·크기·최대화를 `userData/remote-windows.json`에 저장하고 복원한다. 화면 작업 영역 밖이면 버린다.
  - 최소 크기는 800×500이다. 구 호스트의 옛 UI는 760px 아래에서 폰 배치가 되므로 그 위로 잡는다.
  - `remote-shell.ts`에 `platform: () => "desktop"`을 더한다. `bridgeVersion`은 1 그대로 두고, 웹은 메서드가 있는지로 감지한다.

### 4. 폰 화면 (PhoneApp)

**접은 화면(475×489, narrow)**
```
│ 터미널 (기본 12px, 핀치로 9~16)                │
│ Do you want to proceed?                       │
│ ❯ 1. Yes  2. Yes, always  3. No               │
├────────────────────────────────────────────────┤
│ ☰ ● claude-2 · mcw/ui-fix      대기2  ⌨  ⋯    │ 평소 28px
│ ☰ ◐ [1] [2] [3] [Esc] [⏎]                ⋯    │ 승인 대기 28px
```
- **크롬은 아래 막대 하나(28px)다.** 지금은 위·아래 합쳐 약 80px이다.
  - 평소: ☰ 서랍, 점, 이름, 폴더/브랜치(흐리게, 말줄임), "대기 N"(누르면 다음 대기 세션), ⌨, `⋯` 세션 메뉴.
  - `awaiting-approval`일 때: 같은 자리가 승인 키(1·2·3·Esc·⏎)로 바뀐다. 높이는 그대로다.
- ⌨는 막대 위에 키 줄과 입력창 패널을 연다. 기본은 닫힘이고, 다시 누르거나 뒤로가기로 닫는다. 패널과 키보드가 떠 있는 동안 측정을 동결한다(§2).
- **글자 크기**: 기본 12px(사용자 요청으로 11px에서 올림, 2026-12-07), 단계는 9~16이다. 두 손가락 핀치로 바꾸고 `phone-prefs`에 기억한다. 한 손가락 스크롤(`touch-scroll.ts`)과 겹치지 않게 한다. 세션 메뉴에도 같은 조절을 둔다.
- yielded 안내는 터미널 위에 얇은 한 줄로 띄우고, 탭하면 가져온다.
- **목록은 하나다.** 세션이 없을 때 첫 화면이 목록이고, 세션 안에서 ☰를 누르면 같은 목록이 서랍으로 열린다.

**편 화면(932×492, rail)**
- 왼쪽에 `SessionList variant="rail"`(~190px, 접기 가능)을 늘 둔다. 위 한 줄에 호스트, 연결, 대기 N, `+`, `⋯`이 있다.
- 오른쪽은 터미널과 아래 막대(☰ 없음)다.
- 접고 펴도 같은 xterm 인스턴스를 쓴다. 폭 변화만 `resize`로 이어진다.

**목록 행(폰 28px, 레일 26px)**
- 점, 이름(13px), 브랜치(11px 흐리게), 짧은 상태, 마지막 활동 시각.
- 대기 세션은 왼쪽 색 띠로 표시한다. 그룹 안 순서는 호스트 순서 그대로 두고 대기 세션을 위로 빼지 않는다(2026-10-26 사용자 결정).
- 폴더 머리줄은 22px이고 접힘을 기억한다.
- 머리줄의 "대기 N"을 누르면 대기 세션만 보는 필터가 된다. 지금의 40px "전체/대기" 토글을 대체한다.

**시트**: 세션 메뉴와 새 세션 시트는 행 40px, 글자 14px로 줄인다. 접은 화면에서 스크롤 없이 들어가게 한다.

**Android 셸(APK 수정)**
- `AndroidManifest.xml`의 `SessionActivity` `configChanges`에 `smallestScreenSize|screenLayout`을 더한다. 기존 `orientation|screenSize|keyboardHidden`은 유지한다.
- 셸 버전(`android/version.properties`)을 올려 셸 자체 업데이트 안내가 뜨게 한다.
- 브리지 계약은 그대로 둔다. safe-area와 키보드 인셋 처리(`SessionActivity.kt:52-55`)는 새 CSS에서도 유지한다.
- 실기기 확인(접고 펼 때 다시 로드되지 않는지)은 사용자와 함께 한다.

### 5. 버전 호환

| 조합 | 결과 |
|---|---|
| 새 호스트 + 구 클라이언트 PC | 새 UI. preload에 `platform`도 `isForeground`도 없어서 마우스로 가르고, PC라 DeskApp이 뜬다. 창 크기 기억은 없다 |
| 구 호스트 + 새 클라이언트 PC | 옛 UI(호스트 번들)가 뜬다. 창 크기 기억은 동작한다. 최소 800px이라 옛 UI도 넓은 배치를 유지한다 |
| 새 호스트 + 구 APK | 새 PhoneApp(0.3.0 전 셸은 `isForeground`가 없어도 마우스가 없어서). 브리지 계약은 같다. 접고 펼 때 다시 로드되는 문제만 남는다 |

### 6. 범위 밖

- 원격 PC 분할 화면, 여러 호스트 통합 목록, 파일·Git 패널
- 호스트 데스크톱 메인 UI 변경. 남는 변경은 `view` 경로 제거, `RemoteMirror` 축소, 메인 창 포커스·선택 회수뿐이고, "원격에서 크기 사용 중" 표시는 유지한다
- Android 네이티브 UI·알림·페어링(configChanges 한 줄과 셸 버전만 바꾼다)
- 릴리스. 사용자가 "배포 ㄱ"할 때만 한다

---

## 단계

**1. 크기 버그 재현.** 실패하는 테스트를 먼저 만든다. 앱 하나를 호스트이자 클라이언트로 띄운다(`e2e/remote-window.spec.ts`의 `MULTI_CLI_WORK_REMOTE_BIND=127.0.0.1` 구성). 재현할 것:
- 원격 창 `setContentSize`·최대화·복원 뒤 cols/rows가 칸에 맞는가. 리사이즈 중 re-attach가 0회인가.
- 호스트 xterm이 질의 응답만 보냈을 때 크기를 회수하는가(원인 1). 가짜 에이전트가 `\e[c`나 `\e]11;?\a`를 출력하게 한다.
- 소켓을 끊고 다시 붙은 뒤 늦은 `drop`이 새 소유를 되돌리는가(원인 2). hub 단위 테스트로 한다.
- 창을 닫았다 열면 크기·위치가 복원되는가.

원인이 확인된 것만 서버를 고친다(§2 "서버 쪽 수정").

**2. 공통 코어**: `core/size-policy.ts`, `core/terminal-fit.ts`, `core/terminal-view.tsx`, `core/use-remote-connection.ts`, `list/SessionList.tsx`. 단위 테스트로 확인할 것:
- 상태 전이(열면 own, keydown이면 claim, onData는 claim 아님)
- claim 때 `resize`가 입력보다 먼저 가는지
- claim은 같은 크기여도 보내는지
- 재연결 규칙, 동결 중 측정 없음

**3. DeskApp + 클라이언트 main**:
- `desk/*`, 단축키, 검색, hub `detach{keepSize}`, 메인 창 포커스 회수
- `remote-windows.ts` 창 기억·최소 크기, `remote-shell.ts`의 `platform`
- 1단계 e2e를 통과시킨다
- e2e 정리:
  - `remote-window.spec.ts`: ProjectTree·MirrorGrid 부분(314-344행)을 새 세션 대화상자(워크트리 선택)로 다시 쓴다.
  - `remote-copy.spec.ts`: `scale(` 검사 후반부를 지운다.
  - `remote-visual.spec.ts`: 미러 비교를 DeskApp 캡처로 바꾼다.

**4. PhoneApp + APK**:
- `phone/*`: 아래 막대, 승인 모드, ⌨ 패널과 측정 동결, 핀치, 서랍=목록
- `AndroidManifest.xml` configChanges, 셸 버전
- `e2e/mobile.spec.ts`를 `?ui=phone`으로 새 화면에 맞춘다. Electron 창은 `pointer: fine`이라 이 오버라이드가 필요하다.
- 475×489·932×492에서 확인한다. 접기·펴기(창 폭 변경) 때 re-attach가 없는지 본다.
- 중간 점검: 스크래치패드 vite 하네스를 LAN·Tailscale로 띄워 사용자의 폴드에 실제 화면을 띄워 피드백을 받는다.
- Kotlin 테스트와 APK 빌드를 확인한다.

**5. 정리**:
- 옛 컴포넌트·CSS 삭제
- 호스트 `view` 경로 제거와 `RemoteMirror` 축소(`App.tsx`, `remote-mirror.ts`, `ipc.ts`, `remote-types.ts`, hub, runtime)
- README와 `docs/installation.md`의 모바일·원격 절 수정

## 검증

- **단위**: `npx vitest run --pool=threads <파일>`. 전체는 `npx vitest run --pool=threads --maxWorkers=2`.
- **타입·빌드**: `npm run typecheck`, `npm run build`.
- **e2e**: `npm run build` 뒤 `npx playwright test e2e/mobile.spec.ts e2e/remote-window.spec.ts e2e/remote-copy.spec.ts e2e/remote-visual.spec.ts`와 1단계 새 시나리오를 돌린다. 호스트 메인 창이 그대로인지 `e2e/desktop.spec.ts`도 돌린다.
- **Android**: Kotlin 단위 테스트와 APK 빌드(`android/`의 gradle).
- **수동(사용자 협조)**:
  - 폴드 접음·펼침에서 새 APK로 다시 로드되지 않는지, 아래 막대 승인 모드가 맞는지 본다.
  - Tailscale로 묶인 두 PC에서 원격 창 리사이즈·최대화, 호스트 입력 회수, 호스트 창 포커스 회수를 본다.
  - 물리 기기 확인을 못 했으면 못 했다고 보고한다.
