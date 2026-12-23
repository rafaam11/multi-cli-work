# 작업대 1단계: 세션 제어권 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 세션마다 입력하는 사람을 한 명으로 정하고, 로컬의 나와 원격 기기가 서로 제어권을 가져올 수 있게 하며, 기기를 `보기 전용`으로 둘 수 있게 한다.

**Architecture:** main의 `SessionControl` 하나가 모든 세션의 제어권을 판정한다. 로컬 IPC와 `RemoteSessionHub`는 사람의 변경 명령을 실행하기 전에 여기에 묻고, 화면은 받은 상태만 표시한다. 원격 프로토콜은 번호 1을 유지하고 capability `control-v1`과 메시지·선택 필드를 더한다.

**Tech Stack:** TypeScript, Electron, React, vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-12-22-assistant-workbench-design.md` ("1. 제어권" 절)

## Global Constraints

- 사람의 자동 해제 시간은 무입력 5분(`300_000`ms)이다.
- 보기는 제어권·역할과 관계없이 항상 된다.
- `isHumanTerminalInput(data)`가 false인 입력(포커스 보고, 터미널 질의 응답)은 제어권을 얻지도, 막히지도 않는다. 단, 보기 전용 기기에서 온 것은 버린다.
- 승인 카드 답(`approve`·`deny`·`choose`·`plan`)은 제어권 없이 된다. 글 답(`text`)은 새 지시이므로 터미널 입력과 같은 규칙을 따른다.
- `REMOTE_PROTOCOL_VERSION`은 1이다. 서버 메시지와 필드는 더하기만 한다. `android/`는 바꾸지 않는다.
- 역할 필드가 없는 기존 기기는 `control`로 읽는다. 파일을 미리 고쳐 쓰지 않는다.
- MCW 자신이 넣는 입력(전달 큐, PR 리뷰, `gh auth login`, 핸드오프)은 1단계에서 막지 않는다. 전달 큐의 기존 `typing` 보류도 그대로다. 비서 작업만 제어권을 따르며 연결은 2단계에서 한다.
- 화면 크기 중재(`size-arbiter.ts`)의 규칙은 바꾸지 않는다. `가져오기`를 누르면 크기도 함께 가져온다.
- 테스트: `npx vitest run <파일> --pool=threads`. 전체는 `--pool=threads --maxWorkers=2`.
- **커밋하지 않는다.** 과제마다 `git diff --stat`으로 범위만 확인한다. 커밋은 사용자가 지시할 때 한다.

## Review Focus

1. **막힌 원격 화면에서 키를 누름** → PTY에 아무것도 들어가지 않고, 화면 크기도 빼앗지 않는다. (Task 3, 5)
2. **보기로 바꾼 기기가 이미 연결되어 있음** → 다음 명령부터 바로 거절되고, 잡고 있던 제어권도 풀린다. (Task 2, 3)
3. **폰 연결이 잠깐 끊겼다 돌아옴** → 5분 안이면 제어권이 그대로다. 연결이 끊긴 채 5분이 지나면 풀린다. (Task 1, 3)
4. **제어 중인 세션이 끝나거나 지워짐** → 띠가 남지 않고, 다시 시작한 세션은 주인 없이 시작한다. (Task 1, 3)
5. **폴더째 삭제할 때 그 안의 세션을 폰이 제어 중** → 아무 세션도 지우지 않고 이유를 알린다. (Task 3)

## 파일 구조

| 파일 | 책임 |
|---|---|
| `src/shared/session-control.ts` (신규) | 제어권 타입, 거절 문구, 화면에 쓸 이름 |
| `src/shared/human-input.ts` (이동) | `isHumanTerminalInput`. 원격 화면도 쓰므로 `src/main/terminal/`에서 옮긴다 |
| `src/main/session-control/session-control.ts` (신규) | 판정과 자동 해제 |
| `src/main/session-control/control-events.ts` (신규) | 기기 이름을 붙여 화면에 알림 |
| `src/renderer/src/app/use-session-control.ts` (신규) | PC 화면의 제어권 상태 구독 |
| `src/renderer/src/ControlBand.tsx` (신규) | PC·원격·폰이 함께 쓰는 띠 |

---

### Task 1: 제어권 판정

**Files:**
- Create: `src/shared/session-control.ts`, `src/main/session-control/session-control.ts`
- Test: `src/main/session-control/session-control.test.ts`

**Interfaces:**
- Produces (`src/shared/session-control.ts`):

```ts
export type HumanController = { kind: "local" } | { kind: "remote"; deviceId: string };
export type SessionController = HumanController | { kind: "assistant"; jobId: string };
/** 화면용. remote에는 기기 이름이 붙는다. */
export type SessionControlHolder =
  | { kind: "local" }
  | { kind: "remote"; deviceId: string; name: string }
  | { kind: "assistant"; jobId: string };
export interface SessionControlView { sessionId: string; holder: SessionControlHolder | null }
export const CONTROL_REFUSED = "다른 곳에서 제어 중입니다. 제어권을 가져온 뒤 다시 하세요.";
export const VIEW_ONLY_REFUSED = "보기 전용 기기입니다. PC의 설정에서 바꿀 수 있습니다.";
/** Electron이 앞에 붙이는 문구가 있어도 알아본다. */
export function isControlRefusal(error: unknown): boolean;
```

- Produces (`SessionControl`):

```ts
export const HUMAN_IDLE_MS = 300_000;
export class SessionControl {
  constructor(options?: { idleMs?: number }); // setTimeout/clearTimeout, Date.now 사용
  holder(sessionId: string): SessionController | null;
  entries(): Array<[string, SessionController]>;
  /** 입력: 비었으면 얻고, 내 것이면 시간을 갱신한다. 남의 것이면 false. */
  input(sessionId: string, by: HumanController): boolean;
  /** 중지·삭제·이름 변경: 비었거나 내 것이면 true. 얻지는 않는다. */
  allows(sessionId: string, by: HumanController): boolean;
  claim(sessionId: string, by: HumanController): void;
  releaseDevice(deviceId: string): void;
  /** 비서가 맡는다. 사람이 갖고 있거나, 사람이 가져간 뒤 돌려주지 않았으면 false. */
  assign(sessionId: string, jobId: string): boolean;
  /** 비서에게 돌려주기. 가져온 적이 없거나 다른 사람이 제어 중이면 false. */
  handBack(sessionId: string, by: HumanController): boolean;
  assistantMayWrite(sessionId: string, jobId: string): boolean;
  /** 프로세스가 끝남: 사람의 제어권만 푼다. 돌려줄 비서 기록은 남긴다. */
  exited(sessionId: string): void;
  forget(sessionId: string): void;
  onChange(listener: (sessionId: string, holder: SessionController | null) => void): () => void;
  dispose(): void;
}
```

- [ ] **Step 1: 실패하는 테스트 작성** (`vi.useFakeTimers()`)

```ts
const local = { kind: "local" } as const;
const phone = { kind: "remote", deviceId: "phone" } as const;

it("먼저 입력한 사람이 갖고 다른 사람의 입력은 막는다", () => {
  expect(control.input("s", phone)).toBe(true);
  expect(control.input("s", local)).toBe(false);
  expect(control.holder("s")).toEqual(phone);
});
it("동시에 가져오면 마지막 한 명만 갖는다", () => {
  control.claim("s", local);
  control.claim("s", phone);
  expect(control.input("s", local)).toBe(false);
  expect(control.input("s", phone)).toBe(true);
});
it("마지막 입력에서 5분 뒤에 풀린다", () => {
  control.input("s", phone);
  vi.advanceTimersByTime(299_999);
  control.input("s", phone);
  vi.advanceTimersByTime(299_999);
  expect(control.holder("s")).toEqual(phone);
  vi.advanceTimersByTime(1);
  expect(control.holder("s")).toBeNull();
  expect(changes.at(-1)).toEqual(["s", null]);
});
it("중지 권한 확인은 제어권을 얻지 않는다", () => {
  expect(control.allows("s", local)).toBe(true);
  expect(control.holder("s")).toBeNull();
});
it("사람이 가져간 뒤에는 5분이 지나도 비서가 다시 들어오지 못한다", () => {
  expect(control.assign("s", "job")).toBe(true);
  expect(control.input("s", local)).toBe(false);
  control.claim("s", local);
  vi.advanceTimersByTime(300_000);
  expect(control.holder("s")).toBeNull();
  expect(control.assistantMayWrite("s", "job")).toBe(false);
  expect(control.assign("s", "job")).toBe(false);
  expect(control.handBack("s", local)).toBe(true);
  expect(control.assistantMayWrite("s", "job")).toBe(true);
});
it("비서의 제어권은 5분이 지나도 유지된다", () => {
  control.assign("s", "job");
  vi.advanceTimersByTime(600_000);
  expect(control.assistantMayWrite("s", "job")).toBe(true);
});
it("다른 사람이 제어 중이면 비서에게 돌려줄 수 없다", () => {
  control.assign("s", "job");
  control.claim("s", phone);
  expect(control.handBack("s", local)).toBe(false);
});
it("기기 해제는 그 기기의 세션만 푼다", () => {
  control.claim("a", phone);
  control.claim("b", local);
  control.releaseDevice("phone");
  expect(control.entries()).toEqual([["b", local]]);
});
it("끝난 세션은 사람의 제어권을 풀고, 지운 세션은 비서 기록까지 지운다", () => {
  control.assign("s", "job");
  control.claim("s", local);
  control.exited("s");
  expect(control.holder("s")).toBeNull();
  expect(control.assign("s", "job")).toBe(false);
  control.forget("s");
  expect(control.assign("s", "job2")).toBe(true);
});
it("같은 사람이 계속 입력해도 알림은 한 번이다", () => {
  control.input("s", local);
  control.input("s", local);
  expect(changes).toEqual([["s", local]]);
});
```

- [ ] **Step 2: 실패 확인** — `npx vitest run src/main/session-control --pool=threads`. Expected: 모듈 없음으로 FAIL.
- [ ] **Step 3: 두 파일 구현.** 세션별 타이머는 `unref()`해 앱 종료를 막지 않게 한다.
- [ ] **Step 4: 통과 확인** — 같은 명령, PASS. `git diff --stat` 확인.

---

### Task 2: 기기 역할

**Files:**
- Modify: `src/shared/remote-types.ts`(`RemoteDeviceInfo`), `src/main/remote/device-store.ts`, `src/main/remote/remote-access.ts:82-93`, `src/main/ipc-gateways.ts`(`RemoteGateway`), `src/main/ipc.ts:958`, `src/preload/index.ts:395`, `src/shared/api-types.ts:705`, `src/main/runtime.ts`(`RemoteAccess` 조립), `src/renderer/src/RemoteSettings.tsx:160-172`
- Test: 같은 폴더의 `device-store.test.ts`, `remote-access.test.ts`, `src/main/ipc.test.ts`, `src/renderer/src/RemoteSettings.test.tsx`

**Interfaces:**
- Consumes: `SessionControl.releaseDevice`
- Produces:
  - `type RemoteDeviceRole = "control" | "view"` (`src/shared/remote-types.ts`), `RemoteDevice.role`, `RemoteDeviceInfo.role`
  - `RemoteDeviceStore.setRole(deviceId: string, role: RemoteDeviceRole): Promise<void>`. 없는 기기면 `"기기를 찾을 수 없습니다"`로 실패한다.
  - `RemoteAccess.setDeviceRole(deviceId, role): Promise<void>`. 저장한 뒤 `hub.setDeviceRole(deviceId, role)`을 부른다.
  - `RemoteSessionHub.setDeviceRole(deviceId: string, role: RemoteDeviceRole): void`. 열린 연결의 `client.device.role`을 바꾼다. 명령 거절은 Task 3에서 붙인다.
  - IPC `remote:set-device-role`(deviceId, role), `window.multiCliWork.remote.setDeviceRole(deviceId, role): Promise<void>`

- [ ] **Step 1: 실패하는 테스트 작성**
  - device-store: role 없는 파일을 읽으면 `role === "control"`. `setRole("d1","view")` 뒤 새 인스턴스의 `list()`와 `verify()`가 `"view"`를 준다. 알 수 없는 role 값(`"admin"`)은 `"view"`로 읽는다(권한을 넓히지 않는 쪽).
  - remote-access: `setDeviceRole`은 저장 → hub 순서로 부르고, 저장이 실패하면 hub를 부르지 않는다. `view`로 바꾸거나 `revokeDevice`를 하면 `releaseDevice(deviceId)`를 부른다.
  - ipc: role이 `"control"`·`"view"`가 아니면 거절한다.
  - RemoteSettings: 기기 두 대가 `role="table"` 하나에 행 두 개로 보인다. `폰 권한` 선택을 `보기 전용`으로 바꾸면 `setDeviceRole("phone","view")`를 부른다. 실패하면 원래 값으로 돌아가고 오류를 보인다.
- [ ] **Step 2: 실패 확인** — 네 테스트 파일 실행, 새 테스트만 FAIL.
- [ ] **Step 3: 구현.** 표의 열은 `기기 | 마지막 연결 | 권한 | (연결 해제)`, 권한 선택지는 `제어 가능`·`보기 전용`이다. `RemoteAccess`는 `releaseControl(deviceId): void` 옵션을 받고, runtime이 `SessionControl.releaseDevice`를 넘긴다.
- [ ] **Step 4: 통과 확인** — 네 파일 PASS, `npm run typecheck` 오류 없음. `git diff --stat` 확인.

---

### Task 3: 변경 명령 검사

**Files:**
- Create: `src/main/session-control/control-events.ts`
- Move: `src/main/terminal/human-input.ts`와 테스트 → `src/shared/human-input.ts`
- Modify: `src/main/ipc.ts`(`projects:remove`, `terminals:write`, `stop`, `resume`, `remove`, `rename`), `src/main/ipc-gateways.ts`, `src/main/runtime.ts`(636행 부근 조립, 878행 부근 알림, 1024행 hub 옵션), `src/shared/remote-types.ts`, `src/main/remote/remote-session-hub.ts`, `src/preload/index.ts`, `src/shared/api-types.ts`
- Test: `control-events.test.ts`, `ipc.test.ts`, `remote-session-hub.test.ts`, `src/shared/remote-types.test.ts`

**Interfaces:**
- Consumes: Task 1의 `SessionControl`, Task 2의 `client.device.role`
- Produces:
  - `viewOfControl(sessionId, holder, deviceName: (id: string) => Promise<string | null>): Promise<SessionControlView>` (`control-events.ts`). 이름이 없으면 `UNKNOWN_DEVICE_NAME`.
  - `watchControl({ control, deviceName, send }): () => void` (`control-events.ts`). 이름을 찾는 사이 바뀐 소식은 버린다(`watchSizeOwners`와 같은 방식).
  - IPC `terminals:controls`, `terminals:claim-control`(sessionId), 이벤트 `terminals:control`. preload는 `terminals.controls(): Promise<SessionControlView[]>`, `terminals.claimControl(id): Promise<void>`, `terminals.onControl(cb): () => void`.
  - `REMOTE_CONTROL_CAPABILITY = "control-v1"`
  - 클라이언트 메시지 `{ type: "claim-control"; sessionId: string }`
  - 서버 메시지 `{ type: "control"; sessionId: string; holder: SessionControlHolder | null }`와 `{ type: "role"; role: RemoteDeviceRole }`
  - `welcome.role?: RemoteDeviceRole`, `RemoteSessionSummary.control?: SessionControlHolder`
  - `RemoteErrorCode`에 `"controlled"` 추가. 보기 전용 거절은 기존 `"failed"`를 쓴다.
  - hub 옵션 `control?: Pick<SessionControl, "input" | "allows" | "claim" | "holder" | "onChange">`. 없으면 지금처럼 동작하고 capability도 알리지 않는다.

명령별 규칙:

| 명령 | 보기 전용 기기 | 다른 사람이 제어 중 | 비어 있음 |
|---|---|---|---|
| `write`(사람 입력), `answer`의 `text` | 거절 | 거절 | 얻고 실행 |
| `write`(자동 응답) | 조용히 버림 | 실행 | 실행 |
| `stop` `resume` `remove` `rename` | 거절 | 거절 | 실행 |
| `answer`의 나머지, `create`, `shelf`, `assistants-send` | 거절 | 실행 | 실행 |
| `resize` `releaseSize` | 조용히 버림 | 실행 | 실행 |
| `claim-control` | 거절 | 가져옴 | 가져옴 |
| 붙기·목록·읽음 표시·흐름 구독 등 | 실행 | 실행 | 실행 |

- [ ] **Step 1: 로컬 IPC의 실패하는 테스트 작성** (`ipc.test.ts`)
  - 폰이 제어 중일 때 `terminals:write("s","a")`는 `CONTROL_REFUSED`로 거절되고 `sizes.desktopInput`, `humanInput.note`, `coordinator.write`가 모두 불리지 않는다.
  - 같은 상황에서 `"\x1b[I"`(포커스 보고)는 `coordinator.write`에 닿고 제어권은 폰에 남는다.
  - `stop`·`resume`·`remove`·`rename`은 폰이 제어 중이면 거절되고, 비어 있으면 실행된다.
  - `projects:remove`: 폴더의 세션 둘 중 하나를 폰이 제어 중이면 거절되고 `removeProjectSessions`가 불리지 않는다.
  - `terminals:claim-control`은 `control.claim(id, { kind: "local" })` 뒤에 `sizes.desktopInput(id)`를 부른다. 크기 되찾기가 실패해도 제어권은 로컬에 있다. 없는 세션이면 거절한다.
- [ ] **Step 2: 원격 hub의 실패하는 테스트 작성** (`remote-session-hub.test.ts`)
  - 보기 전용 기기로 위 표의 변경 명령을 `it.each`로 모두 보내 gateway의 변경 함수가 하나도 불리지 않음을 확인한다. `parseRemoteClientMessage`가 받는 type 목록을 표의 분류와 대조해, 새 명령이 분류 없이 추가되면 타입 오류가 나도록 `Record<RemoteClientMessage["type"], CommandAccess>`를 쓴다.
  - 연결된 기기에 `setDeviceRole(..., "view")`를 부르면 `role` 메시지가 가고 다음 `write`가 거절된다.
  - 로컬이 제어 중일 때 폰의 `write`는 `error/controlled`를 받는다. `claim-control` 뒤에는 통과하고, 모든 인증된 연결이 `control` 메시지를 받는다.
  - 로컬이 제어 중이어도 `answer/approve`는 `sent`다. `answer/text`는 `{ result: "failed", message: CONTROL_REFUSED }`이고, 가져온 뒤 같은 세대로 다시 보내면 `sent`다(거절이 세대를 써 버리지 않는다).
  - 연결을 끊었다가 같은 기기로 다시 붙으면 목록의 `control`이 그 기기다.
  - `control` 옵션이 없으면 capability와 `role`, `control` 필드가 없다.
- [ ] **Step 3: 나머지 실패하는 테스트 작성** — `claim-control` 파서(빈 sessionId 거절)와 `watchControl`(이름 조회가 늦으면 옛 소식 버림).
- [ ] **Step 4: 실패 확인** — 네 파일 실행, 새 테스트만 FAIL.
- [ ] **Step 5: 구현.** hub의 검사는 `handle`의 `switch` 앞 한 곳에서 `CommandAccess`(`"read" | "input" | "manage" | "act" | "silent" | "claim"`)로 한다. `write`의 자동 응답과 `answer`의 `action`만 그 안에서 나눈다. runtime은 세션의 `removed` 이벤트에서 `forget`, 종료 상태(`exited`·`error`)에서 `exited`를 부르고, 앱 종료 때 `dispose`를 부른다.
- [ ] **Step 6: 통과 확인** — 네 파일과 `src/shared/human-input.test.ts` PASS, `npm run typecheck` 오류 없음. `git diff --stat` 확인.

---

### Task 4: PC 화면

**Files:**
- Create: `src/renderer/src/ControlBand.tsx`, `src/renderer/src/app/use-session-control.ts`
- Modify: `src/renderer/src/App.tsx:176,2531`, `src/renderer/src/WorkspaceGrid.tsx:40,123,369`, `src/renderer/src/PaneHeader.tsx:295`, `src/renderer/src/TerminalPane.tsx:242,327`, 패인 스타일이 있는 CSS
- Test: `ControlBand.test.tsx`, `use-session-control.test.tsx`, `TerminalPane.test.tsx`, `WorkspaceGrid.test.tsx`

**Interfaces:**
- Consumes: Task 3의 preload API, `isControlRefusal`
- Produces:
  - `useSessionControl(): Readonly<Record<string, SessionControlHolder>>`
  - `ControlBand({ holder, self, viewOnly?, onClaim }: { holder: SessionControlHolder | null; self: HumanController; viewOnly?: boolean; onClaim(): void })`

띠의 문구:

| 상태 | 문구 | 버튼 |
|---|---|---|
| 비어 있음 또는 내가 제어 중 | 띠 없음 | - |
| 원격 기기 | `원격(폰)이 제어 중` | `가져오기` |
| PC | `PC에서 제어 중` | `가져오기` |
| 비서 | `비서가 작업 중` | `가져오기` |
| 보기 전용 기기 | `보기 전용` | 없음 |

- [ ] **Step 1: 실패하는 테스트 작성**
  - ControlBand: 표의 다섯 상태. 같은 `deviceId`면 띠가 없고 다른 `deviceId`면 있다. 띠는 `role="status"`다.
  - use-session-control: 처음 목록을 받은 뒤 `holder: null` 이벤트가 오면 항목이 빠진다. 목록보다 먼저 온 이벤트를 늦게 온 목록이 덮지 않는다.
  - WorkspaceGrid: 폰이 제어 중인 세션의 패인에만 띠가 보이고, `가져오기`가 `claimControl(sessionId)`을 부른 뒤 터미널에 포커스를 둔다. 띠가 보이는 동안 `크기 되찾기`는 숨긴다.
  - TerminalPane: `CONTROL_REFUSED` 거절은 오류로 표시하지 않고, 다른 오류는 지금처럼 표시한다.
- [ ] **Step 2: 실패 확인** — 네 파일 실행, 새 테스트만 FAIL.
- [ ] **Step 3: 구현.** 띠는 터미널 위에 한 줄로 두되 터미널 높이를 바꾸지 않게 겹쳐 띄운다(높이가 바뀌면 PTY 크기도 바뀐다). 여러 세션에 보내기와 검토 메모 보내기는 기존 `setActionError`로 거절을 알린다.
- [ ] **Step 4: 통과 확인** — 네 파일 PASS, `npm run typecheck` 오류 없음. `git diff --stat` 확인.

---

### Task 5: 원격 창과 폰 화면

**Files:**
- Modify: `src/renderer/src/mobile/core/RemoteRoot.tsx`, `src/renderer/src/mobile/core/TerminalView.tsx:349,546`, `src/renderer/src/mobile/desk/DeskApp.tsx`, `src/renderer/src/mobile/desk/PaneHeader.tsx`, `src/renderer/src/mobile/phone/PhoneApp.tsx`, `src/renderer/src/mobile/phone/BottomBar.tsx`, 세션 메뉴와 `SessionList`의 보관 버튼, `src/shared/remote-session-list.ts`(`applySessionMessage`), `desk.css`, `phone.css`
- Test: 위 파일들의 기존 테스트

**Interfaces:**
- Consumes: Task 3의 `welcome.role`, `role`·`control` 메시지, `claim-control`; Task 4의 `ControlBand`
- Produces:
  - `RemoteConnection.controlCapable: boolean`, `RemoteConnection.role: RemoteDeviceRole`(모르면 `"control"`)
  - `TerminalViewProps.blocked?: boolean`. true면 사람 입력을 보내지 않고 크기도 가져오지 않는다. 자동 응답은 보낸다.

- [ ] **Step 1: 실패하는 테스트 작성**
  - RemoteRoot: `control` 메시지가 해당 세션의 `control`만 바꾸고, `role` 메시지가 `role`을 바꾼다. `error/controlled`는 알림을 띄우지 않는다. `welcome`에 `control-v1`이 없으면 `controlCapable`이 false다.
  - TerminalView: `blocked`이고 크기를 양보한 상태에서 `send("a")`와 `onData("a")`는 `write`도 `resize`도 보내지 않는다. `onData("\x1b[I")`는 보낸다.
  - DeskApp·PhoneApp: PC가 제어 중이면 띠가 보이고, `가져오기`가 `claim-control`을 보낸 뒤 `terminalRef.claim()`을 부른다. 폰은 띠가 보이는 동안 크기 안내를 숨긴다.
  - 보기 전용: 띠에 `보기 전용`이 보인다. 새 세션·중지·다시 시작·삭제·이름 변경·보관·입력 패널·키 버튼·우편 쓰기가 없거나 비활성이다. 터미널은 `pinned`로 그린다. 세션 열기와 스크롤은 된다.
- [ ] **Step 2: 실패 확인** — 해당 테스트 파일 실행, 새 테스트만 FAIL.
- [ ] **Step 3: 구현.** `blocked`는 `role === "view" || (control이 있고 내 deviceId가 아님)`이다. 폰의 띠는 기존 `p-line` 자리에 두고, 우선순위는 연결 상태 → 제어권 → 크기 안내다.
- [ ] **Step 4: 통과 확인** — `npx vitest run src/renderer/src/mobile --pool=threads` PASS, `npm run typecheck` 오류 없음. `git diff --stat` 확인.

---

### Task 6: 전체 검증

**Files:**
- Create: `e2e/session-control.spec.ts` (`e2e/remote-size.spec.ts`의 격리 실행·페어링 방식 사용)
- Modify: `docs/superpowers/specs/2026-12-22-assistant-workbench-design.md` ("진행 순서" 1단계에 결과 기록)

- [ ] **Step 1: e2e 작성** (`@smoke`) — 한 세션을 PC와 원격 창에서 연다.
  1. 원격 창에서 `echo REMOTE_ONE`을 실행하면 PC에 `원격(...)이 제어 중` 띠가 보인다.
  2. PC에서 친 `echo LOCAL_BLOCKED`는 터미널에 나타나지 않는다.
  3. PC에서 `가져오기`를 누르면 PC의 `echo LOCAL_TWO`가 실행되고 원격 창에 `PC에서 제어 중` 띠가 보인다.
  4. PC 설정에서 그 기기를 `보기 전용`으로 바꾸면 원격 창이 다시 연결되지 않고도 `보기 전용`을 보이고, 거기서 친 글자는 들어가지 않는다.
- [ ] **Step 2: 전체 실행** — `npm run typecheck`, `npx vitest run --pool=threads --maxWorkers=2`, `npm run build`, `npm run test:e2e:smoke`. 이어서 `npx playwright test e2e/remote-size.spec.ts e2e/remote-window.spec.ts e2e/mobile.spec.ts`. Expected: 모두 통과. 실패가 있으면 `main`에서도 나는지 확인해 구분한다.
- [ ] **Step 3: 실기 확인** — PC와 실제 폰으로 같은 세션을 열어 제어권을 주고받는다. 폰 앱에서 PC가 제어 중인 세션의 승인 카드에 답한다. 글 답이 거절될 때 이유가 보이는지 본다. 폰은 사용자가 직접 확인해야 하므로 절차를 적어 요청한다.
- [ ] **Step 4: 결과 기록** — 실행한 명령과 결과, 실기에서 확인하지 못한 항목을 설계 문서에 적는다.

## 이 단계에서 하지 않는 것

- `비서에게 돌려주기` 버튼과 전달 큐 보류. 판정(`assign`·`handBack`·`assistantMayWrite`)은 Task 1에서 만들고 시험하지만, 비서 작업이 생기는 2~3단계에서 연결한다.
- Android 네이티브 화면의 제어권 표시. 네이티브 화면의 글 답은 거절 이유를 받고, 앱 안의 터미널 화면에서 가져올 수 있다.
- 제어권의 저장. 앱을 다시 시작하면 모두 비어 있다.
