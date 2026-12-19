# 폰 네이티브 개편 1단계: PC 데이터 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PC가 폰에 세션의 마지막 요청·답, 승인 요청 내용을 보내고, 폰이 터미널에 붙지 않고 보낸 답(허용·거절·글)을 안전하게 처리한다.

**Architecture:** 원격 프로토콜(번호 1 그대로)에 메시지와 선택 필드를 더하고 capability 세 개(`turns-v1`, `pending-v1`, `answer-v1`)로 알린다. 턴 내용은 기존 `HandoffService` 기록에서, 승인 내용은 Claude 상태 훅이 상태 파일에 더 적는 두 필드에서 얻는다. 답은 `RemoteSessionHub`가 대기 세대(`attention.generation`)를 확인한 뒤 PTY에 쓴다.

**Tech Stack:** TypeScript, Electron main, vitest, PowerShell·Python 훅 스크립트(문자열로 내장).

**Spec:** `docs/superpowers/specs/2026-12-19-phone-native-rebuild-design.md` ("PC 쪽 추가" 절)

## Global Constraints

- `REMOTE_PROTOCOL_VERSION`은 1 그대로다. 서버 메시지와 필드는 더하기만 하고, 모르는 필드·type을 무시하는 옛 클라이언트(v1.80.0 웹 폰 화면, 셸 0.3.1)가 그대로 동작해야 한다.
- 이 단계는 화면을 바꾸지 않는다. `src/renderer/`와 `android/`는 건드리지 않는다.
- 훅 실행 시간 증가는 중앙값 50ms 이내(턴 기록 설계의 반목표). 훅 실패가 상태 파일 쓰기나 종료 코드를 바꾸지 않는다.
- 미리보기 300자, 승인 요약 500자, 글 답 4,000자. 길이는 UTF-16 코드 단위로 세고 서로게이트 쌍을 쪼개지 않는다.
- 카드 답 키: 허용 `1`, 거절 `\x1b`. Task 1이 실기로 확인한 조합에만 `answerable: true`를 준다.
- 테스트: `npx vitest run <파일> --pool=threads`. 전체는 `--pool=threads --maxWorkers=2`.
- 커밋은 로컬 main에만 한다(푸시·배포 없음). 커밋 전 팀 보드를 확인한다.

## Review Focus

1. **폰이 카드를 본 뒤 승인 창이 다른 것으로 바뀜** → 옛 세대의 `answer`는 키를 넣지 않고 `stale`을 돌려준다. (Task 5)
2. **연결이 끊겨 같은 답을 다시 보냄** → 같은 기기의 같은 `requestId`는 한 번만 키를 넣고 처음 결과를 다시 준다. (Task 5)
3. **AskUserQuestion·ExitPlanMode처럼 `1`이 "허용"이 아닌 창** → `answerable: false`이고 `answer`는 `unsupported`다. (Task 3, 5)
4. **명령에 줄바꿈·제어 문자·이모지·아주 긴 한 줄** → 요약은 제어 문자를 공백으로 바꾸고 500자에서 쌍을 쪼개지 않고 자른다. 상태 파일 검증에 걸려 상태 전이가 사라지지 않는다. (Task 2, 3)
5. **턴 기록이 없는 세션(셸, 새 세션, 훅이 없는 CLI)** → `turn` 필드 없이 목록이 나가고, `turn` 요청에는 빈 내용을 답한다. (Task 4)

---

### Task 1: 승인 창 실기 확인 (스파이크)

코드 없이 사실을 확정한다. 결과가 Task 3·5의 상수를 정한다.

**Files:**
- Modify: `docs/superpowers/specs/2026-12-19-phone-native-rebuild-design.md` ("PC 쪽 추가" 아래에 "실기 확인 (날짜)" 표 추가)

**Interfaces:**
- Produces: 확인표. 열은 CLI·버전 / 창 종류 / 훅 이벤트와 `tool_name` / `1` 결과 / `Esc` 결과.

- [ ] **Step 1: 격리 인스턴스 준비**

`exploratory-playwright-harness` 메모 방식으로 띄운다(`MULTI_CLI_WORK_*`, `CODEX_HOME`, `HM_HOME` 격리). 임시 git 폴더를 프로젝트로 쓴다.

- [ ] **Step 2: Claude 확인**

`provider-status/<id>.json`과 훅 stdin을 임시로 덤프해 아래를 표에 적는다.
- Bash 명령 승인(선택지 3개), 파일 수정 승인, 선택지가 2개뿐인 창(예: 같은 명령을 다시 묻지 않는 경우가 없는 도구) 각각에서 `PermissionRequest` 페이로드에 `tool_name`, `tool_input`이 있는지와 그 모양.
- 각 창에서 `1` 한 글자로 허용되는지, `Esc`로 거절되고 세션이 입력 대기로 돌아오는지.
- AskUserQuestion과 ExitPlanMode가 어떤 이벤트·`tool_name`으로 오는지.

- [ ] **Step 3: Codex 확인**

명령 승인 창과 패치 승인 창에서 `1`·`y`·`Enter`·`Esc`가 각각 무엇을 하는지, 훅이 승인 시점에 어떤 이벤트를 주는지(`tool_name` 포함 여부) 적는다. 상태는 OSC 9로 잡힌다(`terminal-session-manager.ts`의 `applyOsc9Notifications`).

- [ ] **Step 4: 표를 설계 문서에 적고 커밋**

`1`=허용, `Esc`=거절이 확인된 (CLI, 창 종류)만 "카드에서 답할 수 있음"으로 적는다. 확인되지 않은 조합은 "터미널에서"로 적는다. 임시 덤프 코드는 남기지 않는다.

```bash
git add docs/superpowers/specs/2026-12-19-phone-native-rebuild-design.md
git commit -m "docs: record live approval prompt behaviour for card answers"
```

---

### Task 2: 프로토콜 타입과 파서

**Files:**
- Modify: `src/shared/remote-types.ts`
- Test: `src/shared/remote-types.test.ts`

**Interfaces:**
- Produces:

```ts
export const REMOTE_TURNS_CAPABILITY = "turns-v1";
export const REMOTE_PENDING_CAPABILITY = "pending-v1";
export const REMOTE_ANSWER_CAPABILITY = "answer-v1";
export const REMOTE_TURN_PREVIEW_MAX = 300;
export const REMOTE_PENDING_SUMMARY_MAX = 500;
export const REMOTE_ANSWER_TEXT_MAX = 4000;

/** 목록에 싣는 미리보기. 본문이 없으면 그 필드가 없다. */
export interface RemoteTurnPreview { prompt?: string; promptAt?: string; reply?: string; replyAt?: string; replyMatchesPrompt: boolean }
/** turn 요청의 답. 기록이 없으면 둘 다 null. */
export interface RemoteTurn { prompt: { text: string; at: string; truncated: boolean } | null; reply: { text: string; at: string; truncated: boolean } | null; replyMatchesPrompt: boolean }
export interface RemotePending { tool: string | null; summary: string | null; answerable: boolean }
export type RemoteAnswerAction = "approve" | "deny" | "text";
export type RemoteAnswerResult = "sent" | "stale" | "unsupported" | "failed";
/** 코드 단위로 자르되 서로게이트 쌍을 쪼개지 않는다. */
export function clipText(text: string, limit: number): string;
```

  - `RemoteSessionSummary`에 `turn?: RemoteTurnPreview`, `pending?: RemotePending`.
  - 서버 `status` 메시지에 `pending?: RemotePending | null`(null은 "이제 없음").
  - 클라이언트 메시지 `{ type: "turn"; sessionId }`, `{ type: "answer"; sessionId; generation: number; action: RemoteAnswerAction; text?: string; requestId: string }`.
  - 서버 메시지 `{ type: "turn"; sessionId; turn: RemoteTurn }`, `{ type: "answered"; requestId: string; sessionId: string; result: RemoteAnswerResult; message?: string }`.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it("parses turn and answer", () => {
  expect(parseRemoteClientMessage('{"type":"turn","sessionId":"s1"}')).toEqual({ type: "turn", sessionId: "s1" });
  const base = { type: "answer", sessionId: "s1", generation: 3, requestId: "abcd1234" };
  expect(parseRemoteClientMessage(JSON.stringify({ ...base, action: "approve" }))).toEqual({ ...base, action: "approve" });
  expect(parseRemoteClientMessage(JSON.stringify({ ...base, action: "text", text: "A로" }))).toEqual({ ...base, action: "text", text: "A로" });
});
it("rejects malformed answers", () => {
  const base = { type: "answer", sessionId: "s1", generation: 3, requestId: "abcd1234" };
  for (const bad of [
    { ...base, action: "always" }, { ...base, action: "text" }, { ...base, action: "text", text: "" },
    { ...base, action: "text", text: "x".repeat(4001) }, { ...base, action: "approve", generation: -1 },
    { ...base, action: "approve", generation: 1.5 }, { ...base, action: "approve", requestId: "short" },
    { ...base, action: "approve", text: "extra" },
  ]) expect(parseRemoteClientMessage(JSON.stringify(bad))).toBeNull();
});
it("clips without splitting a surrogate pair", () => {
  expect(clipText("ab😀", 3)).toBe("ab");
  expect(clipText("abc", 3)).toBe("abc");
});
```

- [ ] **Step 2: 실패 확인** — `npx vitest run src/shared/remote-types.test.ts --pool=threads` → FAIL(`clipText` 없음, `turn` null).

- [ ] **Step 3: 구현** — 위 Interfaces대로. `requestId`는 기존 `REQUEST_ID_PATTERN`, `generation`은 `seen`과 같은 검사. `action`이 `text`가 아닌데 `text`가 있으면 거절한다.

- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS. `npm run typecheck` → 오류 없음.

- [ ] **Step 5: 커밋** — `git commit -m "feat(remote): add turn, pending and answer messages to the protocol"`

---

### Task 3: 훅이 승인 내용을 남기고 main이 기억한다

**Files:**
- Modify: `src/main/providers/claude-integration.ts` (`CLAUDE_STATUS_HOOK`, `CLAUDE_STATUS_HOOK_PYTHON`의 상태 페이로드)
- Modify: `src/main/providers/provider-status.ts` (`ProviderStatusEvent`, `parseProviderStatusEvent`)
- Create: `src/main/remote/pending-requests.ts`
- Test: `src/main/providers/claude-integration.test.ts`, `src/main/providers/provider-status.test.ts`, `src/main/remote/pending-requests.test.ts`

**Interfaces:**
- Consumes: Task 1의 확인표, Task 2의 `RemotePending`, `REMOTE_PENDING_SUMMARY_MAX`, `clipText`.
- Produces:

```ts
// provider-status.ts
interface ProviderStatusEvent { /* 기존 */ pendingSummary?: string }  // toolName은 이미 있다

// pending-requests.ts
export class PendingRequests {
  /** 상태 감시기의 모든 이벤트를 받는다. PermissionRequest면 기억하고, 같은 세션의 다른 이벤트면 지운다. */
  note(event: ProviderStatusEvent): void;
  get(sessionId: string, kind: string): RemotePending | null;
  forget(sessionId: string): void;
}
/** Task 1에서 `1`=허용·`Esc`=거절이 확인된 것만. */
export function answerable(kind: string, tool: string | null): boolean;
```

- 훅은 `PermissionRequest`일 때만 상태 페이로드에 `toolName`과 `pendingSummary`를 더한다. `pendingSummary`는 `tool_input`에서 `command`, `file_path`, `path`, `url`, `pattern`, `description` 순으로 처음 나오는 문자열이다. 제어 문자(`[\x00-\x1f\x7f]`)를 공백으로 바꾸고 500 코드 단위로 자른다(서로게이트 쌍 보존). 없으면 필드를 넣지 않는다. ps1과 python 두 훅이 같은 결과를 낸다.
- `parseProviderStatusEvent`는 `pendingSummary`가 문자열이 아니거나 비었거나 500자를 넘거나 제어 문자가 있으면 **필드만 버린다**(던지지 않는다. 상태 전이는 살아야 한다).
- `answerable`: `AskUserQuestion`, `ExitPlanMode`는 항상 false. 나머지는 Task 1의 표대로. `tool`이 null이면 false. Codex는 표에서 확인된 경우에만 true(확인 전 기본값 false).
- `get`은 기억한 것이 없으면 null을 돌려준다(허브가 `answerable: false`인 빈 pending을 만든다, Task 4).
- 아래 테스트의 `answerable: true`(Claude의 Bash)는 Task 1에서 확인됐을 때의 기댓값이다. 확인되지 않았으면 false로 바꾸고 사용자에게 알린다.

- [ ] **Step 1: 실패하는 테스트 작성**

`provider-status.test.ts`:
```ts
it("keeps a valid pendingSummary and drops an invalid one without throwing", () => {
  const base = { sessionId: "s1", status: "awaiting-approval", event: "PermissionRequest", at: "2026-12-19T00:00:00.000Z" };
  expect(parseProviderStatusEvent({ ...base, pendingSummary: "npm run build" }).pendingSummary).toBe("npm run build");
  for (const bad of ["", "x".repeat(501), "a\nb", 3]) expect(parseProviderStatusEvent({ ...base, pendingSummary: bad }).pendingSummary).toBeUndefined();
});
```

`pending-requests.test.ts`:
```ts
const event = (name: string, extra = {}) => ({ sessionId: "s1", status: "working" as const, event: name, at: "2026-12-19T00:00:00.000Z", ...extra });
it("remembers a permission request until the next event", () => {
  const pending = new PendingRequests();
  pending.note(event("PermissionRequest", { toolName: "Bash", pendingSummary: "npm test" }));
  expect(pending.get("s1", "claude")).toEqual({ tool: "Bash", summary: "npm test", answerable: true });
  pending.note(event("PostToolUse"));
  expect(pending.get("s1", "claude")).toBeNull();
});
it("never offers card answers for choice dialogs", () => {
  expect(answerable("claude", "AskUserQuestion")).toBe(false);
  expect(answerable("claude", "ExitPlanMode")).toBe(false);
  expect(answerable("claude", null)).toBe(false);
  expect(answerable("powershell", "Bash")).toBe(false);
});
```

`claude-integration.test.ts`: 기존 훅 실행 테스트 형식을 따라, `PermissionRequest` 입력 `{tool_name:"Bash", tool_input:{command:"echo 한글 😀\nsecond"}}`로 훅을 돌리면 상태 파일에 `toolName: "Bash"`, `pendingSummary: "echo 한글 😀 second"`가 있고, `tool_input`이 없으면 `pendingSummary`가 없으며, 501자 명령은 500자로 잘리는지 확인한다. ps1과 python 각각(플랫폼 조건은 기존 테스트를 따른다).

- [ ] **Step 2: 실패 확인** — 세 테스트 파일을 `--pool=threads`로 실행 → FAIL.

- [ ] **Step 3: 구현** — 훅 두 벌, 파서, `PendingRequests`.

- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS.

- [ ] **Step 5: 훅 시간 측정** — 격리 인스턴스에서 `PermissionRequest` 훅을 10회 돌려 중앙값을 수정 전과 비교한다. 증가 50ms 이내. 넘으면 요약 추출을 줄인다.

- [ ] **Step 6: 커밋** — `git commit -m "feat(hooks): record what a permission request asks for"`

---

### Task 4: 허브가 턴과 승인 내용을 보낸다

**Files:**
- Modify: `src/main/handoff/handoff-service.ts` (`record(sessionId)` 추가)
- Modify: `src/main/remote/remote-session-hub.ts`
- Modify: `src/main/runtime.ts` (게이트웨이 연결, 상태 감시기에 `PendingRequests.note`, `handoff.onChange`에서 목록 다시 보내기)
- Test: `src/main/remote/remote-session-hub.test.ts`, `src/main/handoff/handoff-service.test.ts`

**Interfaces:**
- Consumes: Task 2의 타입, Task 3의 `PendingRequests`.
- Produces:

```ts
// handoff-service.ts
record(sessionId: string): LocalSessionRecord | null;

// RemoteHubGateway (모두 선택)
turn?(sessionId: string): RemoteTurn | null;
pending?(sessionId: string, kind: string): RemotePending | null;

// RemoteSessionHub
/** 턴 기록이 바뀌었다. 붙어 있는 화면에 목록을 다시 보낸다(1초에 한 번으로 모은다). */
turnsChanged(): void;
```

- capability: `gateway.turn`이 있으면 `turns-v1`, `gateway.pending`이 있으면 `pending-v1`.
- 목록(`summaries`), `created`, `workspace`의 각 요약에:
  - `turn`: `gateway.turn(id)`에서 본문을 `clipText(…, 300)`으로 자른 미리보기. 요청·답이 모두 없으면 필드를 넣지 않는다.
  - `pending`: 상태가 `awaiting-approval`일 때만. `gateway.pending(id, kind) ?? { tool: null, summary: null, answerable: false }`.
- `status` 메시지: 새 상태가 `awaiting-approval`이면 위와 같은 `pending`, 직전 상태가 `awaiting-approval`이었고 지금은 아니면 `pending: null`, 그 밖에는 필드 없음. 직전 상태는 허브가 세션별로 기억한다.
- `turn` 요청: 세션이 없으면 기존 `requireSession` 오류. 있으면 `{ type: "turn", sessionId, turn: gateway.turn(id) ?? { prompt: null, reply: null, replyMatchesPrompt: false } }`. 붙어 있지 않아도 된다.
- `removed` 때 `PendingRequests.forget`이 불리도록 runtime에서 코디네이터 이벤트에 건다.
- runtime의 `turn` 게이트웨이는 `handoff.record(id)`의 `lastPrompt`·`lastReply`·`replyMatchesPrompt`를 옮긴다. `handoff`가 허브보다 먼저 만들어지므로 `onChange`는 `let remoteHub` 바인딩을 통해 `turnsChanged()`를 부른다(기존 `crossPc` 바인딩과 같은 방식).

- [ ] **Step 1: 실패하는 테스트 작성** (`remote-session-hub.test.ts`의 기존 가짜 게이트웨이·연결 도우미를 쓴다)

```ts
it("advertises turns and pending only when the gateway provides them", async () => { /* welcome.capabilities에 turns-v1·pending-v1 유무 */ });
it("puts a clipped turn preview and the pending request on the session list", async () => {
  // gateway.turn → prompt 400자, reply null / 세션 상태 awaiting-approval / gateway.pending → {tool:"Bash",summary:"npm test",answerable:true}
  // sessions[0].turn.prompt.length === 300, sessions[0].turn.reply === undefined, sessions[0].pending.tool === "Bash"
});
it("sends an unanswerable pending when nothing was recorded", async () => { /* gateway.pending → null ⇒ {tool:null,summary:null,answerable:false} */ });
it("omits turn for a session without a record", async () => { /* gateway.turn → null ⇒ 'turn' in sessions[0] === false */ });
it("clears pending on the status after an approval wait", async () => {
  // status awaiting-approval → message.pending 객체, 이어서 working → message.pending === null, 이어서 awaiting-input → 'pending' in message === false
});
it("answers a turn request with the full text, attached or not", async () => { /* 12,000자 reply가 그대로 */ });
it("coalesces turnsChanged into one list per second", async () => { /* vi.useFakeTimers: 세 번 호출 → sessions 한 번 */ });
```

`handoff-service.test.ts`: `record("없는 id")`는 null, 기록이 있는 세션은 그 레코드.

- [ ] **Step 2: 실패 확인** — 두 파일 실행 → FAIL.

- [ ] **Step 3: 구현** — 위 Interfaces대로. `dispose`에서 `turnsChanged` 타이머를 지운다.

- [ ] **Step 4: 통과 확인** — 두 파일 PASS, `npm run typecheck` 통과.

- [ ] **Step 5: 커밋** — `git commit -m "feat(remote): send the last turn and the pending request to paired devices"`

---

### Task 5: 카드 답 처리 (`answer`)

**Files:**
- Modify: `src/main/remote/remote-session-hub.ts`
- Modify: `src/main/runtime.ts` (capability를 켜는 옵션)
- Test: `src/main/remote/remote-session-hub.test.ts`

**Interfaces:**
- Consumes: Task 2의 `answer`·`answered`, Task 4의 `gateway.pending`, 기존 `gateway.write`, `options.attention`, `submitTerminalInput`·`promptAsTerminalInput`(`src/shared/fan-out.ts`).
- Produces: `RemoteHubOptions.answers?: { sleep?: (ms: number) => Promise<void> }`. 이 옵션과 `attention`이 모두 있을 때 `answer-v1`을 알린다. runtime은 `answers: {}`를 넘긴다.

처리 순서(모두 `ordered` 안에서, 상태 이벤트와 같은 줄에 선다):
1. `(deviceId, requestId)`가 이미 처리됐으면 저장된 결과를 다시 보내고 끝낸다. 기억은 최근 200건.
2. 세션이 없거나 돌고 있지 않으면 `stale`.
3. `attention.current(sessionId).generation !== message.generation`이면 `stale`.
4. `approve`·`deny`: 상태가 `awaiting-approval`이 아니면 `stale`. `gateway.pending(id, kind)?.answerable`이 true가 아니면 `unsupported`. 아니면 `gateway.write(id, "1")` 또는 `"\x1b"`.
5. `text`: 상태가 `awaiting-input`이 아니면 `stale`. 아니면 `submitTerminalInput(write, promptAsTerminalInput(text), sleep)`.
6. 쓰기가 던지면 `failed`와 오류 문구. 성공하면 `sent`.
7. 결과를 기억하고 `{ type: "answered", requestId, sessionId, result, message? }`를 **보낸 연결에만** 보낸다. 연결이 닫혔으면 보내지 않는다(결과는 기억에 남아 재시도가 받는다).

`text`의 300ms 대기 동안 `ordered` 줄이 막히지 않게, 5의 쓰기는 줄 밖에서 하고 1~3의 판정과 "처리 중" 표시만 줄 안에서 한다. 같은 `requestId`가 처리 중에 다시 오면 첫 처리의 결과를 기다려 같은 답을 준다.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
const approve = (extra = {}) => ({ type: "answer", sessionId: "s1", generation: 1, action: "approve", requestId: "req-00001", ...extra });
it("writes 1 for approve and Esc for deny when the wait is current", async () => { /* writes === ["1"], answered.result === "sent"; deny → ["\x1b"] */ });
it("does not write for an older generation", async () => { /* generation 0 → writes === [], result "stale" */ });
it("does not write when the session is no longer awaiting approval", async () => { /* status working → "stale" */ });
it("refuses approve when the pending request is not answerable", async () => { /* pending.answerable false → "unsupported", writes === [] */ });
it("writes a text answer in two writes with the Enter last", async () => { /* status awaiting-input, text "A로" → writes === ["A로", "\r"] */ });
it("refuses text while awaiting approval", async () => { /* → "stale" */ });
it("handles a repeated requestId once", async () => { /* 같은 메시지 두 번 → writes.length === 1, answered 두 번 모두 "sent" */ });
it("treats the same requestId from another device as a new request", async () => { /* 기기 둘 → writes.length === 2 */ });
it("reports a write failure as failed", async () => { /* gateway.write가 던짐 → "failed", message 있음 */ });
it("answers without being attached", async () => { /* attach 없이도 "sent" */ });
it("does not advertise answer-v1 without the attention store", async () => {});
```

- [ ] **Step 2: 실패 확인** → FAIL.

- [ ] **Step 3: 구현** — 위 순서대로.

- [ ] **Step 4: 통과 확인** — PASS, `npm run typecheck` 통과.

- [ ] **Step 5: 커밋** — `git commit -m "feat(remote): answer a waiting session from a card"`

---

### Task 6: 끝까지 확인과 문서

**Files:**
- Modify: `e2e/mobile.spec.ts` (원격 프로토콜을 직접 말하는 테스트 하나 추가)
- Modify: `README.md` 또는 `docs/development.md`의 원격 프로토콜 설명(있는 쪽), 설계 문서의 상태 줄

- [ ] **Step 1: e2e 추가** — 기존 `mobile.spec.ts`의 페어링 도우미로 토큰을 얻고, 테스트 안에서 WebSocket으로 `hello`를 보내 `welcome.capabilities`에 세 capability가 있는지, fake claude 세션에 프롬프트를 넣은 뒤 `sessions`의 `turn.prompt`가 그 글인지, `turn` 요청이 전문을 주는지 확인한다. (fake CLI는 승인 창을 그리지 않으므로 `answer`의 `text`만 e2e로 본다: 입력 대기 세션에 `answer text`를 보내면 `answered.result === "sent"`이고 터미널 출력에 그 글의 실행 결과가 나온다. 에코가 아니라 결과를 기다린다.)

- [ ] **Step 2: 실행** — `npx playwright test e2e/mobile.spec.ts` → 통과.

- [ ] **Step 3: 전체 단위 테스트와 빌드** — `npx vitest run --pool=threads --maxWorkers=2`, `npm run typecheck`, `npm run build` → 모두 통과. 실패가 있으면 숫자와 함께 적는다.

- [ ] **Step 4: 실기 확인** — 격리 인스턴스의 실제 Claude 세션에서 승인 창을 띄우고, 스크래치패드 스크립트로 `answer approve`를 보내 명령이 실행되는지, `answer deny`가 거절하는지, 창이 바뀐 뒤의 옛 세대 답이 `stale`인지 본다. Task 1에서 Codex가 확인됐다면 Codex도 본다.

- [ ] **Step 5: 문서와 커밋** — 프로토콜 설명에 세 capability와 메시지를 적고, 설계 문서 상태 줄에 "1단계 구현됨(날짜)"을 더한다. `git commit -m "test(remote): cover turns and card answers end to end; docs"`
