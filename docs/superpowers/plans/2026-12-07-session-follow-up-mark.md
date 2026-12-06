# 세션 표시(이어서 할 🔒 / 끝냄 ✓) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **실행 시점.** 이 계획은 원격 화면 재구성(`docs/superpowers/plans/2026-12-06-remote-ui-rebuild.md`의 Task 14~17)과 그 최종 리뷰가 끝난 뒤에 시작한다.
> - Task 1~10은 호스트 쪽이라 재구성과 무관하다. 다만 재구성 Task 17이 `App.tsx`·`remote-types.ts`·`remote-session-hub.ts`·`runtime.ts`·`ipc.ts`를 고치므로, 이 계획은 줄 번호 대신 심볼 이름으로 가리킨다.
> - Task 11(원격 표시)은 맨 마지막이고, 재구성이 만든 새 파일(`mobile/list/SessionList.tsx`, `mobile/session-groups.ts`, `mobile/desk/PaneHeader.tsx`, `mobile/phone/BottomBar.tsx`)만 고친다. 옛 화면(`MobileApp`·`SessionGroups.tsx` 등)은 Task 17에서 지워졌다. **Task 11을 시작하기 전에 이 파일들이 아래 가정과 같은 모양인지 다시 확인한다**(Task 11 Step 1).

**Goal:** 세션마다 사람이 "이어서 할 🔒" / "끝냄 ✓" 표시를 붙이고, 앱을 다시 열었을 때 🔒는 앞에 모이고 ✓는 숨김 선반으로 치워지게 한다.

**Architecture:**
- 표시는 main이 소유하고 `userData/session-marks.json`(json-store 규약: 잠금·원자적 쓰기·`.bak`)에 둔다. `state.json`에는 넣지 않는다. `TerminalCoordinator`가 시작할 때 읽어 세션 view의 선택 키 `followUp`으로 붙이고, 바꿀 때마다 `follow-up` 터미널 이벤트로 렌더러와 원격 허브에 알린다.
- "✓ 세션은 숨김 선반에만 있다" 규칙은 렌더러가 지킨다: 표시가 ✓가 되면 작업공간·폴더 그리드에서 빼고, 폴더 그리드 자동 덧붙임과 시작 복원에서 뺀다. 사람이 ✓ 패인을 다시 꺼내면(호스트든 원격 "숨김 해제"든) main이 `setSlotViews`에서 그것을 알아보고 ✓를 지운다.
- 원격은 보기만 한다: 목록 항목 `RemoteSessionSummary.followUp`을 아이콘으로 그리고, 묶음 안에서 🔒만 위로 올린다.

**Tech Stack:** Electron 43, React 18, TypeScript 5, lucide-react 1.18(`Lock`, `CircleCheck`, `Eraser`), vitest(jsdom/node), proper-lockfile(json-store).

**Spec:** `docs/superpowers/specs/2026-12-07-session-follow-up-mark-design.md`

## Global Constraints

- 표시 값은 `"continue"`(이어서 할 🔒)와 `"done"`(끝냄 ✓) 둘뿐이다. 표시가 없으면 키 자체가 없다(`followUp: undefined`를 싣지 않는다).
- 파일: Electron `userData/session-marks.json`. 형식 `{ schemaVersion: 1, updatedAt, marks: { [sessionId]: "continue" | "done" } }`. 쓰기는 `src/main/storage/json-store.ts`로만 한다.
- `PersistedTerminalSession`·`app-state.ts`의 `SESSION_KEYS`·`parseSession`은 바꾸지 않는다. 표시는 `state.json`에 절대 들어가지 않는다(옛 빌드 롤백 시 앱이 시작하지 못하는 것을 막기 위해서다).
- IPC 채널은 `terminals:set-follow-up`이고 인자는 객체 하나 `{ sessionId, followUp: "continue" | "done" | null }`다.
- 메뉴 문구: "이어서 할 세션으로 표시", "끝냄으로 표시", "표시 지우기". 홈 묶음 제목: "이어서 할 세션". 삭제 확인 제목: "이어서 할 세션입니다. 삭제할까요?".
- 아이콘: 🔒는 lucide `Lock`, ✓는 lucide `CircleCheck`. 🔒는 강조색(`--accent`), ✓는 흐리게(`--muted`).
- 표시 때문에 그리드(작업공간·폴더 그리드)의 패인 순서를 바꾸지 않는다. 앞에 모으는 것은 사이드바 폴더 목록, 홈, 원격 목록뿐이다.
- 하지 않는 것: 앱을 닫을 때 묻기, ✓를 붙일 때 CLI 중지, 앱을 열 때 🔒 세션 한꺼번에 띄우기, 폰·원격의 표시 버튼, 메모·마감·우선순위.
- 확인 창은 `useConfirmDialog`(`src/renderer/src/confirm-dialog.tsx`)를 쓴다. `window.confirm`은 쓰지 않는다.
- UI 문구와 주석은 한국어, 식별자·테스트 이름·커밋 메시지는 영어다.
- 커밋은 로컬 `main`에만 한다. 브랜치·워크트리·push·태그를 만들지 않는다. 커밋 직전에 `mcp__jk__board_read`로 릴리스 보류를 확인하고, `git add`에는 이 태스크가 고친 경로만 적는다(같은 레포에서 다른 세션이 일할 수 있다).
- 커밋 메시지 끝: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
- 테스트: `npx vitest run --pool=threads <파일...>`. 전체는 `--maxWorkers=2`를 더한다. 커밋 전마다 `npm run typecheck`.

## Review Focus

각 줄의 테스트는 표시한 태스크에 들어 있다.

1. **`session-marks.json`이 깨졌거나 새 빌드가 쓴 모양(`schemaVersion` 2)일 때**: 앱은 그대로 시작하고 세션은 표시 없이 뜬다. 표시를 붙이면 오류 줄에 이유가 보이고 파일은 덮어쓰지 않는다. → Task 1, Task 2, Task 7
2. **표시한 세션을 재개할 때**(수동 재개, 🔒의 자동 재개): 새 PTY로 바뀌어도 표시가 남는다. → Task 2
3. **표시한 세션을 지울 때**(폴더·워크트리 정리 포함, 표시 파일 쓰기가 실패해도): 세션은 지워지고 표시는 다시 살아나지 않는다. 앱이 꺼진 사이 남은 표시는 다음 시작 때 버린다. → Task 1, Task 2
4. **✓ 패인을 원격 "숨김 해제"나 끌기로 다시 꺼낼 때**: 사람이 둔 자리에 그대로 있고(렌더러가 숨김으로 되돌리지 않는다) ✓만 지워진다. → Task 3, Task 8
5. **✓ 세션으로 바로 가기**(사이드바 행, 홈, 알림 `navigation.onSessionRequested`, 빠른 열기): 폴더 그리드가 아니라 숨김 선반에서 연다. 폴더 그리드에 놓으면 Task 3 규칙이 ✓를 몰래 지우기 때문이다. → Task 8

---

## 파일 구조

```
src/shared/follow-up.ts                      (신규) SessionFollowUp 타입, isSessionFollowUp, followUpFirst
src/shared/api-types.ts                      TerminalSessionView.followUp?, SetFollowUpInput, terminals.setFollowUp
src/shared/terminal-types.ts                 TerminalEvent에 "follow-up"
src/shared/remote-types.ts                   RemoteSessionSummary.followUp?
src/main/state/session-marks.ts              (신규) SessionMarksStore — session-marks.json
src/main/terminal/terminal-coordinator.ts    표시 소유·이벤트·재개 시 유지·삭제 시 정리·자동 재개 건너뜀·되꺼냄 감지
src/main/ipc-validation.ts / ipc-gateways.ts / ipc.ts / src/preload/index.ts   terminals:set-follow-up
src/main/runtime.ts                          SessionMarksStore 연결
src/main/remote/remote-session-hub.ts        요약에 followUp, follow-up 이벤트에 목록 재전송
docs/local-data.md                           session-marks.json 행

src/renderer/src/
  follow-up-shelves.ts       (신규) ✓ 패인의 자리 규칙(순수 함수)
  FollowUpMark.tsx           (신규) 🔒/✓ 아이콘 하나
  HomeFollowUp.tsx           (신규) 홈 "이어서 할 세션" 묶음
  app/restore-plan.ts        시작 복원에서 ✓ 처리
  app/session-actions.ts     setSessionFollowUp, 🔒 삭제 확인
  app/use-terminal-events.ts follow-up 이벤트
  App.tsx, PaneRows.tsx, pane-items.tsx, ProjectSidebar.tsx, PaneHeader.tsx, WorkspaceGrid.tsx,
  SessionContextMenu.tsx, HomeDashboard.tsx, index.css
  mobile/session-groups.ts, mobile/list/SessionList.tsx, mobile/list/session-list.css,
  mobile/desk/PaneHeader.tsx, mobile/phone/BottomBar.tsx      (Task 11)
```

---

## Phase A — main: 표시 데이터

### Task 1: 표시 저장소와 공용 타입

**Files:**
- Create: `src/shared/follow-up.ts`, `src/shared/follow-up.test.ts`
- Create: `src/main/state/session-marks.ts`, `src/main/state/session-marks.test.ts`
- Modify: `src/shared/api-types.ts`(`TerminalSessionView`), `src/shared/terminal-types.ts`(`TerminalEvent`), `docs/local-data.md`(실행 상태 표)

**Interfaces:**
- Produces:
```ts
// src/shared/follow-up.ts
export type SessionFollowUp = "continue" | "done";
export function isSessionFollowUp(value: unknown): value is SessionFollowUp;
/** 🔒 항목을 앞으로, 나머지는 받은 순서 그대로(안정 분할). 입력은 바꾸지 않는다. */
export function followUpFirst<T extends { followUp?: SessionFollowUp }>(items: readonly T[]): T[];

// src/shared/api-types.ts — TerminalSessionView에 추가
followUp?: SessionFollowUp;

// src/shared/terminal-types.ts — TerminalEvent에 추가
| { type: "follow-up"; sessionId: string; session: TerminalSessionView }

// src/main/state/session-marks.ts
export class SessionMarksStore {
  constructor(filePath: string, now?: () => string); // now 기본값: () => new Date().toISOString()
  /** knownIds에 없는 세션의 표시는 버리고, 버린 것이 있으면 줄인 파일을 쓴다(쓰기 실패는 삼킨다). */
  load(knownIds: ReadonlySet<string>): Promise<Record<string, SessionFollowUp>>;
  /** null이면 그 세션의 키를 지운다. updatedAt을 now()로 바꾼다. */
  set(sessionId: string, followUp: SessionFollowUp | null): Promise<void>;
}
```

- [ ] **Step 1: 실패하는 테스트**

`src/shared/follow-up.test.ts`:
- `it("puts 🔒 items first and keeps every other item in its order")`: `[{id:"a"}, {id:"b", followUp:"done"}, {id:"c", followUp:"continue"}, {id:"d", followUp:"continue"}]` → id 순서 `["c", "d", "a", "b"]`.
- `it("recognizes only continue and done")`: `"continue"`, `"done"` → true. `null`, `undefined`, `"Done"`, `"later"` → false.

`src/main/state/session-marks.test.ts` (`// @vitest-environment node`, 준비는 `mobile-attention-store.test.ts`처럼 `mkdtemp` 안의 `session-marks.json`. `now`는 호출마다 `2026-12-07T09:00:00.000Z`, `…T09:01…`처럼 1분씩 늘리는 가짜):
- `it("writes marks in the agreed shape and reads them back after a restart")`: `set("a","continue")`, `set("b","done")`, `set("b", null)` 뒤 파일 JSON이 `{ schemaVersion: 1, updatedAt: <세 번째 now>, marks: { a: "continue" } }`와 같다. 새 store의 `load(new Set(["a"]))`가 `{ a: "continue" }`.
- `it("drops marks of sessions that no longer exist and saves the pruned file")`: `a`, `gone`을 표시 → `load(new Set(["a"]))`가 `{ a: "continue" }`이고 파일의 `marks`도 `{ a: "continue" }`.
- `it("does not rewrite the file when there is nothing to prune")`: `set("a","continue")` 뒤 `load(new Set(["a"]))` → 파일 `updatedAt`이 첫 쓰기 값 그대로다.
- `it("loads nothing from a missing file without creating it")`: `load` → `{}`, 파일 없음.
- `it("serializes overlapping writes")`: `Promise.all([set a, set b, set c])` 뒤 `load(new Set(["a","b","c"]))`에 셋 다 있다.
- `it("falls back to the backup read-only and refuses to overwrite a damaged file")` ★RF1: `set a` → `set b`(이때 `.bak`에 `{a}`가 생긴다) → 파일에 `"broken"`을 쓴다 → `load(new Set(["a","b"]))`는 `{ a: "continue" }`로 풀린다(백업) → `set("c","done")`은 reject → 파일 내용은 여전히 `"broken"`.
- `it("skips values it does not know and refuses another schema")`: 파일 `{schemaVersion:1, updatedAt:"x", marks:{a:"continue", b:"later"}}` → `load(new Set(["a","b"]))`가 `{ a: "continue" }`. 파일 `{schemaVersion:2, updatedAt:"x", marks:{}}`(백업 없음) → `load`가 reject.

- [ ] **Step 2: 실행해 실패 확인** — `npx vitest run --pool=threads src/shared/follow-up.test.ts src/main/state/session-marks.test.ts`. 예상: 모듈 없음으로 FAIL.

- [ ] **Step 3: 구현**
  - `SessionMarksStore`는 `MobileAttentionStore`(`src/main/remote/mobile-attention-store.ts`)의 모양을 따른다: 자체 오류 클래스, `JsonStoreSpec`, `serial()` 큐, `readJsonStore`/`updateJsonStore`. `label: "session marks"`, `displayName: "세션 표시(session-marks.json)"`.
  - parse 규칙: 객체가 아니거나, `schemaVersion !== 1`이거나, `updatedAt`이 문자열이 아니거나, `marks`가 평범한 객체가 아니면 내용 오류로 던진다. `marks` 안에서 값이 `isSessionFollowUp`이 아닌 항목은 버린다. 모르는 최상위 키는 무시한다.
  - `empty()`는 `{ schemaVersion: 1, updatedAt: new Date(0).toISOString(), marks: {} }`.
  - `load`: 읽은 표시 가운데 `knownIds`에 있는 것만 돌려준다. 버릴 것이 있을 때만 `updateJsonStore`로 줄이고, 그 쓰기의 실패(읽기 전용 백업 등)는 삼킨다. 읽기 자체가 실패하면 reject한다.
  - `followUpFirst`는 `filter` 두 번(🔒, 나머지)으로 이어 붙인다.
  - `TerminalSessionView.followUp?`에 한국어 주석: 표시가 없으면 키가 없고, `state.json`에는 쓰지 않는다(`session-marks.json`).
  - `docs/local-data.md` "실행 상태" 표에 한 줄: `| \`session-marks.json\` | 세션에 붙인 표시(이어서 할 🔒 / 끝냄 ✓). \`state.json\`과 따로 둬서 옛 버전으로 되돌려도 표시만 잃는다. 지워진 세션의 표시는 다음 시작 때 버린다 |`

- [ ] **Step 4: 통과 확인** — 같은 명령, 그리고 `npm run typecheck`. 예상: PASS. (`follow-up` 이벤트는 아직 아무도 보내지 않는다. 렌더러 `applyEvent`는 모르는 이벤트를 그대로 둔다.)

- [ ] **Step 5: 커밋** — `git add src/shared/follow-up.ts src/shared/follow-up.test.ts src/main/state/session-marks.ts src/main/state/session-marks.test.ts src/shared/api-types.ts src/shared/terminal-types.ts docs/local-data.md` → `feat: add the session marks store`

### Task 2: 코디네이터가 표시를 소유한다

**Files:**
- Modify: `src/main/terminal/terminal-coordinator.ts`
- Test: `src/main/terminal/terminal-coordinator.test.ts`

**Interfaces:**
- Consumes: `SessionFollowUp`(Task 1). `SessionMarksStore`는 아래 게이트웨이 모양을 그대로 만족한다.
- Produces:
```ts
export interface SessionMarksGateway {
  load(knownIds: ReadonlySet<string>): Promise<Record<string, SessionFollowUp>>;
  set(sessionId: string, followUp: SessionFollowUp | null): Promise<void>;
}
// TerminalCoordinatorOptions에 추가 — 없으면 표시는 메모리에만 산다(테스트용)
marks?: SessionMarksGateway;
// TerminalCoordinator
setFollowUp(sessionId: string, followUp: SessionFollowUp | null): Promise<TerminalSessionView>;
// 표시가 바뀌면 publish({ type: "follow-up", sessionId, session: { ...view } })
// list()·attach()·attachForRenderer()·create/resume이 돌려주는 view에 followUp이 실린다(있을 때만)
```

- [ ] **Step 1: 실패하는 테스트**

테스트 파일의 `coordinator()` 도우미에 마지막 선택 인자 `marks?: SessionMarksGateway`를 더해 옵션으로 넘긴다. 같은 파일에 메모리 가짜를 둔다:
```ts
function memoryMarks(initial: Record<string, SessionFollowUp> = {}) {
  const marks = { ...initial };
  return {
    marks,
    load: vi.fn(async (known: ReadonlySet<string>) => Object.fromEntries(Object.entries(marks).filter(([id]) => known.has(id)))),
    set: vi.fn(async (id: string, followUp: SessionFollowUp | null) => { if (followUp) marks[id] = followUp; else delete marks[id]; }),
  };
}
```
`describe("follow-up marks")`:
- `it("loads marks for known sessions at startup")`: 첫 인스턴스가 `session-1`을 만들고 `flush()`·`shutdown()`. 두 번째 인스턴스에 `memoryMarks({ "session-1": "continue", gone: "done" })` → `list()[0].followUp === "continue"`, `load`가 `"session-1"`을 담은 Set으로 불렸다.
- `it("starts without marks when the marks file cannot be read")` ★RF1: `load`가 reject하는 가짜 → `initialize()`가 resolve하고 `list()[0]`에 `followUp` 키가 없다(`not.toHaveProperty("followUp")`).
- `it("sets and clears a mark, keeps it out of state.json and tells listeners")`: `create` 뒤 이벤트를 모은다. `setFollowUp("session-1","done")`의 결과가 `followUp: "done"`, `marks.set`이 `("session-1","done")`로 불렸고, 이벤트 `{ type: "follow-up", sessionId: "session-1", session: expect.objectContaining({ followUp: "done" }) }`가 나갔다. `updatedAt`은 바뀌지 않았다. 이어서 `rename("session-1", "빌드")`로 view를 다시 저장하게 한 뒤에도 상태 파일 원문에 `"followUp"` 문자열이 없다. 이어서 `setFollowUp("session-1", null)` → `list()[0]`에 `followUp` 키가 없고 `marks.set`이 `("session-1", null)`.
- `it("rejects a mark for an unknown session and leaves the store alone")`: `setFollowUp("nope","done")` → `/Unknown terminal session/`, `marks.set` 안 불림.
- `it("keeps the mark when its store write fails")`: `set`이 reject → `setFollowUp`도 reject, `list()[0].followUp`은 그대로(없음), `follow-up` 이벤트 없음.
- `it("keeps a mark when the session is resumed")` ★RF2: powershell 세션에 `"continue"` → `exit` 이벤트·`flush` → `resume` → `list()[0].followUp === "continue"`이고, 재개가 내보낸 `created` 이벤트의 `session.followUp`도 `"continue"`.
- `it("drops the mark when the session is removed")` ★RF3: `"done"` → `remove("session-1")` → `marks.set`의 마지막 호출이 `("session-1", null)`.
- `it("removes a session even when its mark cannot be cleared")` ★RF3: `set`이 `null`에서만 reject하는 가짜 → `remove`가 resolve하고 `removed` 이벤트가 나간다.
- `it("does not auto-resume a session marked done, but still resumes it by hand")`: 첫 인스턴스에서 claude 세션을 만들고 `shutdown()`(interrupted 표시). 두 번째 인스턴스에 `memoryMarks({ "session-1": "done" })` → `attachForRenderer("session-1")`가 `session.status === "exited"`, `worker.create` 안 불림. 이어서 `resume({ sessionId: "session-1", cols: 80, rows: 24 })` → `worker.create` 한 번.

- [ ] **Step 2: 실행해 실패 확인** — `npx vitest run --pool=threads src/main/terminal/terminal-coordinator.test.ts -t "follow-up marks"`. 예상: `setFollowUp`이 없어 FAIL.

- [ ] **Step 3: 구현**
  - 표시는 `this.views`의 view 객체에 선택 키로 둔다. 없앨 때는 `delete view.followUp`이다.
  - `initialize()`: view를 다 만든 뒤 `marks.load(new Set(this.views.keys()))`의 결과를 붙인다. 실패하면 `reportAsyncError("Session marks load failed", error)`만 하고 계속한다.
  - `launch()`: 새 view를 만들 때, 같은 `sessionId`의 이전 view에 `followUp`이 있으면 옮긴다. 재개·자동 재개는 같은 id를 쓰고 분기·새 세션은 새 id라 표시가 없다.
  - `persistedSession()`은 고치지 않는다. 키를 하나씩 고르므로 표시가 `state.json`에 새지 않는다.
  - `setFollowUp`: 모르는 id면 `Unknown terminal session: <id>`. 저장소 쓰기를 먼저 기다리고(실패하면 그대로 reject), 그 뒤 그 id의 **지금** view에 반영한다. `updatedAt`은 건드리지 않는다. 지워진 세션이면 발행하지 않는다. 사본을 돌려준다.
  - `remove()`: `updateAppState` 다음, `removed` 발행 전에 `marks?.set(id, null)`을 부르고, 실패는 `reportAsyncError("Session mark cleanup failed", error)`로만 남긴다.
  - `maybeAutoResume()`: `view.followUp === "done"`이면 `null`을 돌려준다. 이유를 한국어 주석으로 둔다(끝낸 세션은 처음 봐도 다시 띄우지 않는다. 수동 재개는 그대로).

- [ ] **Step 4: 통과 확인** — `npx vitest run --pool=threads src/main/terminal/terminal-coordinator.test.ts`(파일 전체), `npm run typecheck`. 예상: PASS.

- [ ] **Step 5: 커밋** — `feat: let the terminal coordinator own session marks`

### Task 3: ✓ 패인을 다시 꺼내면 ✓를 지운다

**Files:**
- Modify: `src/main/terminal/terminal-coordinator.ts`(`setSlotViews`)
- Test: `src/main/terminal/terminal-coordinator.test.ts`

**Interfaces:**
- Consumes: `setFollowUp`, `SessionMarksGateway`, 테스트의 `memoryMarks`(Task 2).
- Produces: 동작만. `setSlotViews(input)`가 배치를 저장한 뒤, 사람이 다시 꺼낸 ✓ 세션의 표시를 지우고 `follow-up` 이벤트를 낸다. 모듈 안 비공개 함수:
```ts
/** 지난 저장본과 비교해, 숨김에서 작업공간으로 나왔거나 어느 폴더 그리드에도 없다가 새로 놓인 ✓ 세션. */
function doneSessionsPutBack(
  previous: Pick<AppStateV1, "folderViews" | "hiddenPanes">,
  next: { folderViews: Record<string, SlotViewState>; workspace: SlotViewState },
  done: ReadonlySet<string>,
): string[];
```

- [ ] **Step 1: 실패하는 테스트** (`describe("follow-up marks")`에 더한다. `empty = { layoutId: "auto", slots: [] }`)
- `it("clears ✓ when a done session is put back on 작업공간")` ★RF4: `create` → `setFollowUp("session-1","done")` → `setSlotViews({ folderViews: {}, workspace: empty, hiddenPanes: { layoutId: "auto", slots: ["session-1"] } })` → 아직 `"done"` → `setSlotViews({ folderViews: {}, workspace: { layoutId: "auto", slots: ["session-1"] }, hiddenPanes: empty })` → `list()[0]`에 `followUp` 없음, `marks.set` 마지막 호출 `("session-1", null)`, `follow-up` 이벤트가 나갔다.
- `it("clears ✓ when a done session lands on a folder grid it was not on")` ★RF4: ✓, 숨김 `["session-1"]`, `folderViews: {}` 저장 → 같은 숨김에 `folderViews: { "project-1": { layoutId: "auto", slots: ["session-1"] } }` 저장 → 표시 없음.
- `it("keeps ✓ while the session is put away")`: 표시 없이 `workspace: ["session-1"]`, `folderViews: { "project-1": ["session-1"] }` 저장 → `"done"` → `hiddenPanes: ["session-1"]`, `workspace: []`, `folderViews: { "project-1": [] }` 저장 → 같은 것을 한 번 더 저장 → 아직 `"done"`이고 `marks.set`은 `"done"` 한 번만 불렸다.
- `it("leaves 🔒 alone when the session moves between shelves")`: `"continue"`로 숨김 → 작업공간 → 여전히 `"continue"`.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/main/terminal/terminal-coordinator.test.ts -t "follow-up marks"`. 예상: 처음 두 사례 FAIL.

- [ ] **Step 3: 구현**
  - `setSlotViews`의 `updateAppState` 갱신 함수 안에서 그 시점의 `current`(잠금 아래에서 읽은 지난 저장본)를 붙잡는다.
  - 비교에는 `known()`으로 거른 다음 값(`folderViews`, `shelf(input.workspace)`)을 쓴다. 지난 저장본에 `hiddenPanes`·`folderViews` 키가 없으면 빈 것으로 본다.
  - 저장이 끝난 뒤 `doneSessionsPutBack(…, ✓인 view의 id 집합)`의 id마다 `setFollowUp(id, null)`을 기다린다. 실패는 `reportAsyncError("Follow-up clear failed", error)`로만 남기고 `setSlotViews`는 그대로 resolve한다.
  - 한국어 주석: 폴더 그리드 조건은 "새로 놓임"만 본다. 표시를 붙이는 순간에는 세션이 이미 그리드에 있으니, 렌더러가 치우기 전에 도착한 저장이 ✓를 지우지 않는다.

- [ ] **Step 4: 통과 확인** — 파일 전체, `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: clear the done mark when a session is put back on a grid`

### Task 4: IPC, preload, runtime, 원격 요약

**Files:**
- Modify: `src/shared/api-types.ts`, `src/main/ipc-validation.ts`, `src/main/ipc-gateways.ts`(`TerminalCoordinatorGateway`), `src/main/ipc.ts`, `src/preload/index.ts`, `src/main/runtime.ts`, `src/shared/remote-types.ts`, `src/main/remote/remote-session-hub.ts`
- Test: `src/main/ipc.test.ts`, `src/main/remote/remote-session-hub.test.ts`, `src/renderer/src/App.test.tsx`(가짜 API만)

**Interfaces:**
- Consumes: `TerminalCoordinator.setFollowUp`(Task 2), `SessionMarksStore`(Task 1).
- Produces:
```ts
// api-types
export interface SetFollowUpInput { sessionId: string; followUp: SessionFollowUp | null }
// MultiCliWorkApi.terminals
setFollowUp(input: SetFollowUpInput): Promise<TerminalSessionView>;
// ipc-validation
export function followUpInput(value: unknown): SetFollowUpInput;
// ipc-gateways TerminalCoordinatorGateway
setFollowUp(sessionId: string, followUp: SessionFollowUp | null): Promise<unknown>;
// remote-types RemoteSessionSummary
followUp?: SessionFollowUp;
```

- [ ] **Step 1: 실패하는 테스트**

`ipc.test.ts`(가짜 `coordinator`에 `setFollowUp: vi.fn(async (sessionId, followUp) => ({ id: sessionId, followUp }))`을 더한다):
- `it("passes a follow-up mark through and rejects any other shape")`:
  - `{ sessionId: "session-1", followUp: "continue" }` → `coordinator.setFollowUp("session-1", "continue")`. `followUp: null` → `("session-1", null)`.
  - reject: `{ sessionId: "session-1", followUp: "later" }` → `/continue, done or null/`, `{ sessionId: "", followUp: null }` → `/non-empty/`, `{ sessionId: "s", followUp: null, extra: 1 }` → `/unknown fields/`, `"session-1"` → `/must be an object/`. 이때 `setFollowUp`은 두 번만 불렸다.

`remote-session-hub.test.ts`:
- `it("carries each session's mark in the list")`: `gateway.list`가 `[view("s1", { followUp: "continue" }), view("s2")]` → 접속 직후 `sessions` 메시지에서 `s1.followUp === "continue"`이고 `s2`에는 `followUp` 키가 없다.
- `it("sends the list again when a mark changes")`: 기존 "renamed" 사례와 같은 모양으로 `{ type: "follow-up", sessionId: "s1", session: view("s1", { followUp: "done" }) }`를 보내면 `sessions` 메시지가 하나 늘고 그 안의 `s1.followUp === "done"`.

`App.test.tsx`의 `createApi()` → `terminals`에 가짜를 더한다(타입 검사용, 이후 태스크가 쓴다):
```ts
setFollowUp: vi.fn().mockImplementation(async ({ sessionId, followUp }: SetFollowUpInput) => {
  const { followUp: _previous, ...known } = [...sessions, created, toolSession].find((session) => session.id === sessionId)!;
  return followUp ? { ...known, followUp } : known;
}),
```

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/main/ipc.test.ts src/main/remote/remote-session-hub.test.ts`. 예상: 핸들러 없음·`followUp` 없음으로 FAIL.

- [ ] **Step 3: 구현**
  - `followUpInput`: `exactObject(value, ["sessionId", "followUp"], "Follow-up input")`, `nonEmptyString(sessionId, "Session id")`, `followUp`이 `null`도 `isSessionFollowUp`도 아니면 `"Follow-up must be continue, done or null"`.
  - `ipc.ts`: `ipc.handle("terminals:set-follow-up", (_event, input: unknown) => { const { sessionId, followUp } = followUpInput(input); return dependencies.coordinator.setFollowUp(sessionId, followUp); })`.
  - `preload/index.ts` `terminals`: `setFollowUp: (input) => ipcRenderer.invoke("terminals:set-follow-up", input)`.
  - `runtime.ts`: `new TerminalCoordinator({ …, marks: new SessionMarksStore(path.join(userData, "session-marks.json")) })`.
  - `toSessionSummary`: `...(view.followUp ? { followUp: view.followUp } : {})`.
  - 허브 `forward()`: `case "renamed":` 옆에 `case "follow-up":`을 둬 `broadcastSessions()`.

- [ ] **Step 4: 통과 확인** — 같은 명령과 `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: expose session marks over IPC and to remote screens`

---

## Phase B — 호스트 화면

### Task 5: ✓ 패인의 자리 규칙(순수 함수)과 시작 복원

**Files:**
- Create: `src/renderer/src/follow-up-shelves.ts`, `src/renderer/src/follow-up-shelves.test.ts`
- Modify: `src/renderer/src/app/restore-plan.ts`
- Test: `src/renderer/src/app/restore-plan.test.ts`

**Interfaces:**
- Consumes: `removeSession`, `appendSession`(`slot-view.ts`), `Shelves`(`shelves.ts`).
- Produces:
```ts
export function doneSessionIds(sessions: readonly TerminalSessionView[]): Set<string>;
/** 작업공간에 있는 ✓ 패인을 숨김 끝으로 옮긴다. 옮길 것이 없으면 받은 객체를 그대로 돌려준다. */
export function settleDoneOnShelves(shelves: Shelves, done: ReadonlySet<string>): Shelves;
/** 모든 폴더 그리드에서 ids를 뺀다. 바뀐 그리드가 없으면 받은 객체를, 안 바뀐 그리드는 같은 객체를 돌려준다. */
export function dropFromFolderViews(
  views: Record<string, SlotViewState>,
  ids: ReadonlySet<string>,
): Record<string, SlotViewState>;
/** 폴더 그리드가 따라잡을 세션: matches에 맞고 ✓가 아닌 것, 최근 활동 순. */
export function folderCatchUpIds(
  sessions: readonly TerminalSessionView[],
  matches: (session: TerminalSessionView) => boolean,
): string[];
```

- [ ] **Step 1: 실패하는 테스트**

`follow-up-shelves.test.ts`:
- `it("moves done panes from 작업공간 to the end of 숨김")`: active `[a,b,c]`, hidden `[d]`, done `{b}` → active `[a,c]`, hidden `[d,b]`(레이아웃 `"auto"`).
- `it("returns the same shelves when no done pane is on 작업공간")`: done `{d}`(이미 숨김)와 done `{x}`(어디에도 없음) 모두 `toBe(input)`.
- `it("takes ids out of every folder grid and keeps untouched grids")`: `{ p: [a,b], q: [c] }`, `{b}` → `p.slots` `[a]`, `result.q`가 `toBe(input.q)`. `{z}` → `toBe(input)`.
- `it("catches folder grids up on recent sessions without done ones")`: 세 세션(updatedAt 1시·3시·2시, 2시 것이 ✓, 1시 것이 🔒) → `["3시", "1시"]`.

`restore-plan.test.ts`(`session()` 도우미에 선택 인자 `followUp`을 더한다):
- `it("keeps a done session on 숨김 and off every folder grid")`: `state.workspace` `[a-new, a-old]`, `state.folderViews.alpha` `[a-new, a-old]`, `a-old`가 ✓ → `plan.shelves.active.slots` `["a-new"]`, `plan.shelves.hidden.slots` `["a-old"]`, `plan.folderViews.alpha.slots`에 `"a-old"` 없음.
- `it("does not reopen on a done session")`: 저장된 선택이 `alpha`/`a-new`이고 `a-new`가 ✓ → `selectedSessionId: null`, `activeView: "detail"`(지워진 세션과 같다). 저장된 선택이 없을 때도 첫 폴더의 ✓ 세션은 고르지 않고 `"a-old"`를 고른다.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/follow-up-shelves.test.ts src/renderer/src/app/restore-plan.test.ts`.

- [ ] **Step 3: 구현**
  - `planRestore`: `recentIds`를 `folderCatchUpIds`로 바꾼다. 마지막에 돌려줄 `shelves`·`folderViews`를 `settleDoneOnShelves`·`dropFromFolderViews`에 통과시킨다. 선택을 되살릴 때, 그리고 첫 폴더의 최근 세션을 고를 때 ✓ 세션은 없는 것으로 본다.

- [ ] **Step 4: 통과 확인** — 같은 명령, `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: keep done sessions on the hidden shelf when restoring`

### Task 6: 호스트에 표시 보이기 — 행, 숨김 행, 패인 머리줄의 ✓

**Files:**
- Create: `src/renderer/src/FollowUpMark.tsx`
- Modify:
  - `src/renderer/src/PaneRows.tsx`(`SessionRow`), `src/renderer/src/pane-items.tsx`(`PaneRow` 세션 변형)
  - `src/renderer/src/ProjectSidebar.tsx`(`renderShelfPane`), `src/renderer/src/App.tsx`(`shelfPaneRows`)
  - `src/renderer/src/PaneHeader.tsx`, `src/renderer/src/app/use-terminal-events.ts`, `src/renderer/src/index.css`
- Test: `src/renderer/src/PaneRows.test.tsx`, `src/renderer/src/PaneHeader.test.tsx`, `src/renderer/src/App.test.tsx`

**Interfaces:**
- Produces:
```ts
export function FollowUpMark(props: { followUp: SessionFollowUp | undefined; size?: number }): JSX.Element | null; // size 기본 12
// PaneRow 세션 변형에 followUp?: SessionFollowUp
```
  - continue → `<span className="follow-up-mark follow-up-continue" title="이어서 할 세션" aria-hidden="true">` 안에 `Lock`.
  - done → 클래스 `follow-up-mark follow-up-done`, `title="끝낸 세션"`, `CircleCheck`.
  - 없음 → `null`.

- [ ] **Step 1: 실패하는 테스트**
- `PaneRows.test.tsx` `it("shows 🔒 or ✓ beside a marked session's name and nothing otherwise")`: `followUp: "continue"` → `getByTitle("이어서 할 세션")`에 `follow-up-continue` 클래스. `"done"` → `getByTitle("끝낸 세션")`에 `follow-up-done`. 표시 없음 → 둘 다 없음. 세 경우 모두 행 버튼의 접근성 이름은 `"배포 준비 세션 열기"` 그대로다.
- `PaneHeader.test.tsx` `it("shows ✓ beside a done session's name only")`: `"done"` → `getByTitle("끝낸 세션")`. `"continue"` → `queryByTitle("이어서 할 세션")`이 null(🔒는 Task 7의 버튼이 보인다).
- `App.test.tsx` `it("follows a mark set elsewhere into the sidebar and the pane header")`: 기본 화면에서 `harness.emit({ type: "follow-up", sessionId: claudeSession.id, session: { ...claudeSession, followUp: "done" } })` → 사이드바 `group "Atlas 패인"` 안에 `title "끝낸 세션"`, `region "Claude Code"` 안에도 있다. `followUp` 없는 세션으로 다시 보내면 둘 다 사라진다.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/PaneRows.test.tsx src/renderer/src/PaneHeader.test.tsx src/renderer/src/App.test.tsx -t "mark"`.

- [ ] **Step 3: 구현**
  - `SessionRow`·`renderShelfPane`은 `.session-name` 바로 뒤에 `FollowUpMark`를 둔다. `shelfPaneRows`의 세션 줄에 `followUp`을 싣는다.
  - `PaneHeader`는 `.pane-title`(이름 바꾸는 중이 아닐 때) 뒤에 `session.followUp === "done"`일 때만 `FollowUpMark`를 둔다.
  - `use-terminal-events`: `follow-up`을 `created`·`renamed`와 같이 `replaceSession`으로 처리한다.
  - `index.css`: `.follow-up-mark`(inline-flex, 줄어들지 않음), `.follow-up-continue { color: var(--accent) }`, `.follow-up-done { color: var(--muted); opacity: .6 }`.

- [ ] **Step 4: 통과 확인** — 세 파일 전체, `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: show session marks in the sidebar and pane header`

### Task 7: 표시 붙이기 — 우클릭 메뉴 세 항목과 패인의 🔒 버튼

이 앱의 호스트 패인 머리줄에는 ⋯ 버튼이 없다. 패인의 메뉴는 머리줄 우클릭으로 여는 `SessionContextMenu`이고, 사이드바 세션 행의 우클릭과 같은 컴포넌트다. 그래서 세 항목은 `SessionContextMenu`에 한 번 넣고, 새 ⋯ 버튼은 만들지 않는다.

**Files:**
- Modify: `src/renderer/src/SessionContextMenu.tsx`, `src/renderer/src/PaneHeader.tsx`, `src/renderer/src/WorkspaceGrid.tsx`, `src/renderer/src/app/session-actions.ts`, `src/renderer/src/App.tsx`, `src/renderer/src/index.css`
- Test: `src/renderer/src/SessionContextMenu.test.tsx`, `src/renderer/src/PaneHeader.test.tsx`, `src/renderer/src/WorkspaceGrid.test.tsx`(기본 props만), `src/renderer/src/App.test.tsx`

**Interfaces:**
- Consumes: `terminals.setFollowUp`(Task 4), `FollowUpMark`(Task 6).
- Produces:
```ts
// SessionContextMenuProps
followUp: SessionFollowUp | undefined;
onSetFollowUp(followUp: SessionFollowUp | null): void;
// PaneHeaderProps
onToggleFollowUp(): void;
// WorkspaceGrid props
onToggleFollowUp(session: TerminalSessionView): void;
// createSessionActions(...)가 돌려주는 것에 추가
setSessionFollowUp(sessionId: string, followUp: SessionFollowUp | null): Promise<void>;
```

- [ ] **Step 1: 실패하는 테스트**
- `SessionContextMenu.test.tsx`(`renderMenu` 기본값에 `followUp: undefined`, `onSetFollowUp: vi.fn()`):
  - `it("offers the three marks and disables the one already set")`:
    - `followUp: "continue"`: 메뉴 항목 "이어서 할 세션으로 표시"가 disabled다. "끝냄으로 표시"를 누르면 `onSetFollowUp("done")`과 `onClose`가 불린다.
    - 표시 없음: "표시 지우기"가 disabled다. "이어서 할 세션으로 표시" → `onSetFollowUp("continue")`.
    - `"done"`: "표시 지우기" → `onSetFollowUp(null)`.
  - 기존 `it("gives every item an icon …")`이 새 항목에도 통과해야 한다(각 항목의 첫 자식이 svg).
- `PaneHeader.test.tsx` `it("keeps the 🔒 button on every pane and reflects the mark")`: 표시 없음 → 버튼 "이어서 할 세션"의 `aria-pressed="false"`. `"continue"` → `"true"`이고 클래스 `active`. 누르면 `onToggleFollowUp` 한 번. `renderHeader`가 이 spy를 받게 넓힌다.
- `App.test.tsx`:
  - `it("marks a session from the sidebar menu and clears it from the pane's 🔒 button")`: 사이드바 `"Claude Code 세션 열기"`에 contextMenu → 메뉴 항목 "이어서 할 세션으로 표시" → `setFollowUp`이 `{ sessionId: claudeSession.id, followUp: "continue" }`로 불렸다. `region "Claude Code"`의 버튼 "이어서 할 세션"이 `aria-pressed="true"`다. 그 버튼을 누르면 `{ …, followUp: null }`, 그리고 `"false"`.
  - `it("shows why a mark could not be saved")` ★RF1: `setFollowUp`이 `new Error("세션 표시를 저장하지 못했습니다")`로 reject → `role="alert"`에 그 문구가 보인다.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/SessionContextMenu.test.tsx src/renderer/src/PaneHeader.test.tsx src/renderer/src/WorkspaceGrid.test.tsx src/renderer/src/App.test.tsx -t "mark"`.

- [ ] **Step 3: 구현**
  - 메뉴: 숨김 토글 위에 구분선으로 묶은 세 항목을 둔다. 아이콘은 `Lock`, `CircleCheck`, `Eraser`다. 지금 상태와 같은 항목은 disabled이고, 표시가 없으면 "표시 지우기"가 disabled다.
  - 🔒 버튼은 `.pane-actions`의 첫 버튼이다.
    - 클래스는 `icon-button follow-up-toggle`이고, 🔒이면 `active`를 더한다.
    - `aria-label="이어서 할 세션"`, `aria-pressed`.
    - title: 켜져 있으면 "이어서 할 세션 — 누르면 표시를 지웁니다", 꺼져 있으면 "이어서 할 세션으로 표시".
  - `setSessionFollowUp`: App의 `renameSession`과 같은 꼴이다. 오류 줄을 비우고, IPC를 기다려 `replaceSession`하고, 실패하면 `setActionError(errorMessage(error))`. `pendingAction`은 켜지 않는다.
  - App 연결:
    - 메뉴의 `followUp`은 `sessionMenu.session`(우클릭한 때의 사본)이 아니라 `sessions`의 최신 값에서 읽는다.
    - 그리드의 `onToggleFollowUp(session)`은 최신 값이 `"continue"`이면 `null`, 아니면 `"continue"`를 보낸다. ✓ 세션에서 누르면 🔒가 된다.
  - `index.css`: `.follow-up-toggle { color: var(--muted); opacity: .55 }`, `.follow-up-toggle.active { color: var(--accent); opacity: 1 }`.

- [ ] **Step 4: 통과 확인** — 네 파일 전체, `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: mark sessions from the context menu and the pane lock button`

### Task 8: ✓ 세션은 작업공간과 폴더 그리드를 떠난다

**Files:**
- Modify: `src/renderer/src/App.tsx`, `src/renderer/src/app/session-actions.ts`
- Test: `src/renderer/src/App.test.tsx`

**Interfaces:**
- Consumes: Task 5의 네 함수, `setSessionFollowUp`(Task 7), `movePaneToShelf`·`revealShelfPane`·`updateFolderView`(App 기존).
- Produces: `SessionContext`에 `onLeaveDone(session: TerminalSessionView): void`. `setSessionFollowUp`이 부른다. 조건은 호출 시점 `sessions` 상태에서 그 세션이 ✓이고, 새 값이 `"done"`이 아닐 때다.

- [ ] **Step 1: 실패하는 테스트** (`App.test.tsx`, `describe("done sessions")`)

공통 준비: `doneClaude = { ...claudeSession, followUp: "done" }`. 저장본은 `workspace [ps]`, `hiddenPanes [claude]`, `folderViews { [atlas.id]: [ps] }`이고 레이아웃은 모두 `"auto"`다.
- `it("moves a session marked done to 숨김 and out of its folder grid")`:
  - 준비: 기본 세션들, 저장본 `workspace [ps, claude]`, `folderViews { [atlas.id]: [ps, claude] }`, `hiddenPanes []`.
  - 사이드바 우클릭 → "끝냄으로 표시".
  - `setSlotViews`의 마지막 호출: `workspace.slots [ps]`, `hiddenPanes.slots [claude]`, `folderViews[atlas.id].slots [ps]`.
- `it("files a done session that no shelf lists yet under 숨김")`: `doneClaude`, 저장본 `workspace [ps]`, `hiddenPanes []` → 마지막 `hiddenPanes.slots [claude]`, `workspace.slots [ps]`.
- `it("leaves a done session out when its folder grid catches up")`: 공통 준비. 버튼 "숨김 열기 (패인 1개)"를 눌렀다가 사이드바 "Atlas 폴더 선택"으로 돌아온다 → 마지막 `folderViews[atlas.id].slots`에 claude 없음.
- `it("opens a done session on 숨김 instead of its folder grid")` ★RF5: 공통 준비.
  - 사이드바 `"Claude Code 세션 열기"`를 누른다 → `region "Claude Code"`가 보인다. 마지막 `folderViews[atlas.id].slots`는 `[ps]` 그대로이고, `setFollowUp`은 안 불렸다.
  - `act(() => harness.requestSession(claudeSession.id))`도 같은 결과다.
- `it("brings a session back to 작업공간 and its folder grid when its ✓ is cleared")`: 공통 준비. 우클릭 → "표시 지우기".
  - `setFollowUp({ sessionId: claude, followUp: null })`이 불렸다.
  - 마지막 `setSlotViews`: `workspace.slots`에 claude가 있고, `hiddenPanes.slots`는 `[]`, `folderViews[atlas.id].slots`에 claude가 있다.
- `it("lets a remote unhide put a done session back without moving it again")` ★RF4: 공통 준비.
  - `act(() => harness.requestShelfMove(claudeSession.id, "active"))` → `workspace.slots [ps, claude]`.
  - 50ms를 기다려도 마지막 호출은 그대로다.
  - 이어서 `followUp` 없는 claude로 `follow-up` 이벤트를 보낸다 → 그래도 그대로다.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/App.test.tsx -t "done sessions"`.

- [ ] **Step 3: 구현** (모두 `App.tsx`. `onLeaveDone`만 `session-actions.ts`를 거친다)
  - ✓ 세션 id를 정렬해 이은 문자열 키를 둔다. 그 키가 바뀔 때만(복원 뒤) `setShelves(c => settleDoneOnShelves(c, done))`, `setFolderViews(c => dropFromFolderViews(c, done))`를 한다.
    - 키에만 반응하는 이유를 한국어 주석으로 남긴다. 사람이 ✓ 패인을 꺼낸 자리를 되돌리지 않기 위해서다. 그 ✓는 main이 지운다(Task 3).
    - 포커스가 떠난 패인에 있었고 지금 화면이 숨김이 아니면 포커스를 비운다(`movePaneToShelf`와 같은 규칙).
  - 작업공간 따라잡기 효과("작업공간 shows everything the app is holding…" 주석이 붙은 `useEffect`): 어느 선반에도 없는 패인 가운데 ✓는 `hidden`에, 나머지는 지금처럼 `active`에 덧붙인다.
  - `folderSessionIds`의 몸통을 `folderCatchUpIds(sessionsRef.current, matches)`로 바꾼다.
  - `revealSession`: ✓ 세션이면 `revealShelfPane("hidden", session.id)`, 아니면 지금처럼 `revealPane`. 사이드바·홈·알림·빠른 열기가 모두 이 함수를 지난다.
  - `onLeaveDone(session)`:
    - `movePaneToShelf("active", session.id)`를 부른다.
    - `folderViewKeyOf(session.projectId, session.worktreeId ?? null)` 그리드가 이미 있으면 `appendSession`으로 덧붙인다. 없으면 다음 따라잡기에 맡긴다.

- [ ] **Step 4: 통과 확인** — `App.test.tsx` 전체, `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: put done sessions away and keep them off folder grids`

### Task 9: 사이드바에서 🔒 먼저, 🔒 세션 삭제는 한 번 더 묻기

**Files:**
- Modify: `src/renderer/src/ProjectSidebar.tsx`, `src/renderer/src/app/session-actions.ts`, `src/renderer/src/App.tsx`
- Test: `src/renderer/src/App.test.tsx`

**Interfaces:**
- Consumes: `followUpFirst`(Task 1), `useConfirmDialog`의 `confirm`(App 기존).
- Produces: `SessionContext`에 `confirm(request: ConfirmRequest): Promise<boolean>`.

- [ ] **Step 1: 실패하는 테스트** (`App.test.tsx`)
- `it("lists 🔒 sessions first in their folder without moving any pane")`:
  - 준비: 세션 `[ps, { ...claudeSession, followUp: "continue" }]`, 저장본 `workspace [ps, claude]`.
  - `group "Atlas 패인"` 안 `/ 세션 열기$/` 버튼의 이름 순서가 `["Claude Code 세션 열기", "PowerShell 세션 열기"]`다.
  - `setSlotViews` 마지막 `workspace.slots`는 `[ps, claude]` 그대로다.
- `it("asks once more before deleting a 🔒 session")`:
  - `region "Claude Code"`의 "세션 제거"를 누르면 `dialog "이어서 할 세션입니다. 삭제할까요?"`가 뜬다.
  - "취소" → `terminals.remove`가 안 불렸다.
  - 다시 머리줄 우클릭 → 메뉴 항목 "제거" → 같은 창 → "삭제" → `remove(claudeSession.id)`.
- 기존 사례("Removal takes effect on the click itself — no confirmation dialog")가 표시 없는 세션에서 그대로 통과한다.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/App.test.tsx -t "🔒"`.

- [ ] **Step 3: 구현**
  - `ProjectSidebar`: `projectSessions`를 `followUpFirst(… .sort(byCreation))`로 만든다. 루트·worktree 목록은 이것을 거르기만 하므로 순서가 따라온다. 한국어 주석: 위 세션 패널은 급한 순서를 지킨다.
  - `removeSessionById`: 최신 `sessions`에서 그 세션을 다시 읽는다. `"continue"`이면 `confirm({ title: "이어서 할 세션입니다. 삭제할까요?", confirmLabel: "삭제", danger: true })`가 false일 때 아무것도 하지 않는다. 패인 휴지통, 우클릭 "제거", 명령 팔레트(`session.remove`) 셋 다 이 함수를 지난다. 폴더·워크트리 삭제, PR 리뷰 종료는 건드리지 않는다.

- [ ] **Step 4: 통과 확인** — `App.test.tsx` 전체, `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: lift locked sessions in the sidebar and confirm their removal`

### Task 10: 홈 "이어서 할 세션" 묶음

**Files:**
- Create: `src/renderer/src/HomeFollowUp.tsx`
- Modify: `src/renderer/src/HomeDashboard.tsx`, `src/renderer/src/App.tsx`(`worktrees` 전달), `src/renderer/src/index.css`
- Test: `src/renderer/src/HomeDashboard.test.tsx`

**Interfaces:**
- Consumes: `FollowUpMark`(Task 6), `sessionLabel`·`projectName`·`relativeTime`(`session-labels.ts`).
- Produces:
```ts
export function HomeFollowUp(props: {
  sessions: readonly TerminalSessionView[];
  projects: readonly SharedProject[];
  worktrees: readonly SharedWorktree[];
  agents: readonly AgentView[];
  onSelectSession(session: TerminalSessionView): void;
}): JSX.Element | null;
// HomeDashboardProps
worktrees?: SharedWorktree[]; // 기본 []
```

- [ ] **Step 1: 실패하는 테스트** (`HomeDashboard.test.tsx`의 `baseProps()`)
- `it("puts 🔒 sessions at the top in both views and goes to one on click")`:
  - 준비: `a`(🔒, atlas, 워크트리 `w1`=`feat/x`, 더 최근), `b`(🔒, 더 오래됨), `c`(표시 없음).
  - 카드 보기:
    - `region "이어서 할 세션"`이 있고, 문서 순서에서 `region "세션 모니터"`보다 앞이다.
    - 행 순서는 `[a, b]`이고 `c`는 없다.
    - `a` 행 텍스트에 `"Atlas"`, `"feat/x"`, `/전$/`이 있다.
    - `a` 행을 누르면 `onSelectSession(a)`.
  - 흐름 보기(`localStorage[HOME_VIEW_KEY] = "flow"`)에도 같은 region이 있다.
- `it("draws no follow-up group without 🔒 sessions")`: ✓와 표시 없음만 있으면 `region "이어서 할 세션"`이 없다.
- `it("marks 🔒 sessions in the session monitor")`: 모니터 행 안에 `title "이어서 할 세션"`이 있다.

- [ ] **Step 2: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/HomeDashboard.test.tsx`.

- [ ] **Step 3: 구현**
  - `HomeFollowUp`의 구조:
    - `<section className="home-follow-up" aria-label="이어서 할 세션"><h2>이어서 할 세션</h2><ul>…`
    - 🔒 세션을 `updatedAt` 내림차순으로 그린다. 없으면 `null`이다.
    - 행 버튼의 접근성 이름은 `` `${label} 이어서 하기` ``이다.
    - 행 내용: `Lock` 표시, 이름, 폴더(`projectName`, 폴더 없는 세션은 "도구")·브랜치(`worktreeId`로 찾은 `branch`), `relativeTime(updatedAt)`.
    - 누르면 `onSelectSession`이다. App의 `selectSession`으로 이어져 첫 attach에서 기존 자동 재개가 돈다.
  - `HomeDashboard`: `<section className="home-dashboard">`의 첫 자식(`ControlOverview` 앞)으로 두어 카드·흐름 두 보기에서 같이 보이게 한다. 세션 모니터 행의 `.monitor-name` 뒤에 `FollowUpMark`를 둔다(🔒만 보인다. ✓ 세션은 숨김에 있어도 모니터에는 남고, ✓ 표시가 흐리게 붙는다).
  - `index.css`: `.home-follow-up` 카드 배치는 기존 `.home-card` 간격을 따른다. 한 행은 한 줄이고 넘치면 말줄임이다.

- [ ] **Step 4: 통과 확인** — 같은 명령, `npm run typecheck`.

- [ ] **Step 5: 커밋** — `feat: gather follow-up sessions at the top of home`

---

## Phase C — 원격 화면 (재구성 뒤, 마지막)

### Task 11: 원격 목록·칸 머리줄·아래 막대에 표시, 묶음 안 🔒 먼저

**Files:**
- Modify: `src/renderer/src/mobile/session-groups.ts`, `src/renderer/src/mobile/list/SessionList.tsx`, `src/renderer/src/mobile/list/session-list.css`
- Modify: `src/renderer/src/mobile/desk/PaneHeader.tsx`, `src/renderer/src/mobile/phone/BottomBar.tsx`
- Modify: `docs/superpowers/specs/2026-12-07-session-follow-up-mark-design.md`(상태 줄)
- Test: `src/renderer/src/mobile/session-groups.test.ts`, `src/renderer/src/mobile/list/SessionList.test.tsx`, `src/renderer/src/mobile/phone/BottomBar.test.tsx`
- Create test: `src/renderer/src/mobile/desk/PaneHeader.test.tsx`

**Interfaces:**
- Consumes: `RemoteSessionSummary.followUp`(Task 4), `followUpFirst`(Task 1), `FollowUpMark`(Task 6).
- Produces: 동작만. `groupSessionsByPath`의 각 경로 묶음 안 순서가 🔒 먼저다. `listOrder`(Ctrl+Tab·Ctrl+숫자)는 그 함수를 그대로 쓰므로 따라온다.

- [ ] **Step 1: 재구성 뒤 모양 확인(드리프트)**
  - `git log --oneline -5 -- src/renderer/src/mobile` 그리고 위 다섯 파일을 읽는다.
  - 이 태스크의 가정:
    - (a) `SessionList`는 `groupSessionsByPath(shown)`으로 그리고, `listOrder`도 그 함수를 쓴다.
    - (b) 숨김 세션은 맨 아래 접힌 "숨김 N" 칸에 따로 있다.
    - (c) 행 이름은 `.sl-name`, 데스크 칸 머리줄 이름은 `.d-pane-name`, 폰 막대 이름은 `.p-bar-name`이다.
  - 다르면 같은 뜻으로 옮긴다: 폴더·경로 묶음 순서는 그대로, 묶음 안에서만 🔒 먼저, 아이콘은 이름 바로 뒤.
  - `MobileApp.tsx`·`SessionGroups.tsx`가 아직 있으면 Task 17이 안 끝난 것이다. 멈추고 보고한다.

- [ ] **Step 2: 실패하는 테스트**
- `session-groups.test.ts` `it("lifts 🔒 sessions to the top of their path group and keeps folders in host order")`: 입력 `[x(p2), a(p1), c(p1, continue)]`(같은 cwd) → 묶음 순서 `[p2, p1]`, p1 경로 묶음 `[c, a]`.
- `SessionList.test.tsx`:
  - `it("lifts 🔒 rows within their folder and Ctrl+Tab follows")`: 같은 폴더 `[a(working), b(awaiting-approval), c(continue)]` → `.sl-row` 순서 `c, a, b`, `b`에 `sl-waiting`, `listOrder` → `["c","a","b"]`.
  - `it("shows 🔒 and ✓ on rows, including the 숨김 shelf")`:
    - `a(continue)`의 행에 `title "이어서 할 세션"`이 있다.
    - `d(hidden, done)`은 "숨김 1"을 펼치면 행에 `title "끝낸 세션"`이 있다.
- `desk/PaneHeader.test.tsx`(신규): `it("shows the session's mark beside its name")`: `followUp: "continue"` → `title "이어서 할 세션"`. 없음 → 없음. 필요한 props는 모두 `vi.fn()`이다. `mode: "own"`, `owner: null`, `pinned: false`.
- `BottomBar.test.tsx` `it("shows the session's mark beside its name, not over the approval keys")`: `"done"` → 막대 안 `title "끝낸 세션"`. 승인 대기(`approval`)에서는 이름 자리를 키가 쓰므로 표시도 없다.

- [ ] **Step 3: 실패 확인** — `npx vitest run --pool=threads src/renderer/src/mobile/session-groups.test.ts src/renderer/src/mobile/list src/renderer/src/mobile/desk/PaneHeader.test.tsx src/renderer/src/mobile/phone/BottomBar.test.tsx`.

- [ ] **Step 4: 구현**
  - `groupSessionsByPath`: 다 모은 뒤 각 `path.sessions`를 `followUpFirst`로 바꾼다. 함수 위 주석을 고친다. 상태 변화로는 줄이 움직이지 않지만, 사람이 붙인 🔒은 묶음 맨 위로 올린다.
  - `FollowUpMark`(`../../FollowUpMark`)를 `.sl-name`·`.d-pane-name`·`.p-bar-name` 바로 뒤에 둔다. 원격에서 누를 수 있는 표시 버튼은 만들지 않는다.
  - `session-list.css`(두 앱 모두 이 파일을 읽는다)에 호스트 `index.css`와 같은 `.follow-up-mark`·`.follow-up-continue`·`.follow-up-done` 규칙을 둔다.
  - 스펙 3번째 줄을 `상태: 구현됨 · <오늘 날짜>`로 바꾼다.

- [ ] **Step 5: 통과 확인**
  - 같은 명령.
  - 전체: `npx vitest run --pool=threads --maxWorkers=2`, `npm run typecheck`.
  - 예상: 모두 PASS.

- [ ] **Step 6: 커밋** — `feat: show session marks on remote screens and lift locked rows`

---

## 실행 순서와 확인 지점

1. Phase A(Task 1~4) 뒤:
   - `npx vitest run --pool=threads src/main src/shared`, `npm run typecheck`.
   - 표시는 아직 화면에 없지만 main은 완성이다. ✓는 자동 재개를 건너뛰고, 표시는 `session-marks.json`에 남는다.
2. Phase B(Task 5~10) 뒤:
   - `npx vitest run --pool=threads --maxWorkers=2 src/renderer/src --exclude "src/renderer/src/mobile/**"`, `npm run typecheck`.
   - 사용자에게 호스트 수동 확인을 부탁한다: 🔒/✓ 붙이기, 앱을 다시 열었을 때 홈 묶음과 숨김.
3. Phase C(Task 11) 뒤: 전체 스위트와 typecheck. 릴리스는 사용자의 "배포 ㄱ"을 기다린다.
