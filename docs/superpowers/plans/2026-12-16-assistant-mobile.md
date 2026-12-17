# 폰에서 비서 답 보기와 우편 쓰기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 폰 화면(`/mobile/`)에서 비서들의 답을 보고, 여러 비서에게 우편을 한 번에 넣는다.

**Architecture:** PC 앱이 우편함을 읽고 쓰는 부분은 그대로 두고, 허브에 비서 원천(`RemoteAssistantFeed`)을 하나 더 꽂는다. 폰은 목록을 구독하고 요청 번호를 붙여 넣기를 부탁한다. 화면 부품은 PC의 `compose-store`, 우편 쓰기 칸, `SentMail`, `MailList`를 함께 쓰고 스타일만 폰용으로 새로 만든다.

**Tech Stack:** Electron 43, React 18, TypeScript 5, vitest 3, playwright. 새 패키지는 없다.

**Spec:** `docs/superpowers/specs/2026-12-16-assistant-mobile-design.md`

## Global Constraints

- 작업 폴더는 `D:\dev\multi-cli-work\.claude\worktrees\assistant-mail-compose`, 브랜치는 `feat/assistant-mobile`. push와 배포는 하지 않는다.
- `REMOTE_PROTOCOL_VERSION`은 1 그대로. 새 capability는 `assistants-v1`.
- APK(`android/`)는 고치지 않는다. 원격 PC 창(`DeskApp`)과 `jk` 도구에는 비서를 넣지 않는다.
- PC 화면의 모양과 동작은 바뀌지 않는다. 기존 테스트는 바뀐 함수 인자만 고쳐서 통과한다.
- 폰에는 승인 버튼, 답장 칸, 폴더 경로가 없다. 폰의 문구 복사는 처리 표시(`markMail`)를 바꾸지 않는다.
- 우편의 제목과 할 말은 로그에 남기지 않는다. 결과 기억에도 담지 않는다.
- 값: 결과 기억 200건, 답 기다리기 20초, 본문 합 500,000자, 보낸 일과 오간 일감 각 8건, 누르는 자리 44px, 레일 216px.
- 폰은 http로 열리므로 `crypto.randomUUID`와 `navigator.clipboard`에 기대지 않는다. 번호는 `crypto.getRandomValues`, 복사는 `copyText`.
- 단위 테스트는 `npx vitest run --testTimeout=30000 <파일>`로 돌린다.
- 실제 우편함에는 쓰지 않는다. 시험은 임시 폴더로만 한다.

### 정해진 문구

| 이름 | 문구 |
|---|---|
| `LOST` | 들어갔는지 확인하지 못했습니다. 그대로 다시 누르면 같은 우편이 두 통 들어가지 않습니다. |
| `LOST_EDITED` | 앞에서 누른 우편이 들어갔는지 확인하지 못했습니다. 고쳐서 넣으면 새 우편이 됩니다. 보낸 일에서 먼저 확인하세요. |
| `RESTARTED` | PC 앱이 다시 시작돼 앞의 우편이 들어갔는지 알 수 없습니다. 보낸 일에 없으면 다시 넣으세요. |
| `UNKNOWN` | 우편이 들어갔는지 알 수 없습니다. 보낸 일에 없으면 다시 넣으세요. |
| `NOT_SENT` | 연결이 끊겨 넣지 못했습니다. 다시 연결되면 누르세요. |
| `INVALID` | 우편 내용을 확인하지 못했습니다. 고쳐서 다시 넣으세요. |
| `EARLIER_OK` | 앞에서 누른 우편은 들어갔습니다. 지금 쓴 글은 그대로 있습니다. |
| `EARLIER_PART` | 앞에서 누른 우편은 일부만 들어갔습니다. 보낸 일에서 확인하세요. |
| `EARLIER_FAILED` | 앞에서 누른 우편은 들어가지 않았습니다. |
| `OMITTED` | 본문은 PC에서 볼 수 있습니다. |

## Review Focus

1. 다시 연결된 직후, 새 목록이 오기 전에 [우편 넣기]를 누른다. 옛 `run`이 나가면 "PC 앱이 다시 시작돼"라는 틀린 안내가 나온다. 새 목록이 올 때까지 버튼을 막는다. (Task 4)
2. 넣는 중에 이 기기의 연결이 해제되거나 화면이 사라진다. "넣는 중"에 멈추지 않고 `UNKNOWN`을 보인다. 기기 번호가 바뀌면 PC가 같은 요청을 알아보지 못하므로 `LOST`를 보이면 안 된다. (Task 4)
3. 폰에서 읽던 우편이 목록에서 빠지거나 보관으로 옮겨진다. 읽던 글이 사라지지 않는다. (Task 5)
4. 비서 보기를 연 채 PC 설정에서 비서를 끈다. 빈 목록 대신 꺼졌다는 문구를 보이고 넣기를 막는다. (Task 5)
5. 우편을 쓰다가 폴드를 접거나 편다. 쓰던 글과 열린 화면이 그대로다. (Task 5)

---

### Task 1: 비서 화면 부품을 폰에서도 쓰게 나누기

PC의 `AssistantDetail.tsx`는 `window.multiCliWork`를 쓰므로 폰에서 불러올 수 없다. 우편 쓰기는 틀(`Panel`)을 뺀 칸과 버튼만 나눈다. 그러면 `Panel`은 옮기지 않아도 된다.

**Files:**
- Create: `src/renderer/src/orchestra/MailSections.tsx`, `src/renderer/src/orchestra/ComposeForm.tsx`
- Modify: `compose-store.ts`, `ComposeMail.tsx`, `SentMail.tsx`, `AssistantDetail.tsx`, `AssistantsView.tsx` (모두 `src/renderer/src/orchestra/`)
- Test: 같은 폴더의 `ComposeMail.test.tsx`, `SentMail.test.tsx`, `AssistantsView.test.tsx`

**Interfaces (Produces):**

```ts
// compose-store.ts
export type SendMail = (input: SendMailInput) => Promise<SendMailOutcome>;
export function draftInput(): SendMailInput;                    // 지금 글 그대로의 요청. to는 COMPOSE_ORDER 순, retry면 group 포함
export async function sendDraft(send: SendMail): Promise<boolean>;
export function applyOutcome(outcome: SendMailOutcome): boolean; // 모두 들어갔으면 글을 비우고 true, 일부면 retry를 남기고 false
export function applyFailure(reason: unknown): void;             // sending을 풀고 error에 이유

// ComposeForm.tsx
export function ComposeFields(): JSX.Element;
export function ComposeActions(props: { writable: boolean; send: SendMail; notice?: string | null; onSent(): void }): JSX.Element;

// ComposeMail.tsx: props에 send: SendMail 추가. Panel 안에 위 둘을 넣는다.
// SentMail.tsx: props에 추가. 실패하면 throw하고, 이유는 지금처럼 그 칸에 보인다.
onCopy(mail: AssistantMail, text: string, link: string | null): Promise<void>;
// MailSections.tsx
export function MailSections(props: { sections: AssistantMail["sections"] }): JSX.Element;
```

`notice`가 있으면 `role="alert"`에 `error`와 `retry` 대신 그것만 보인다. 넣는 중에는 셋 다 보이지 않는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`ComposeMail.test.tsx`:
```tsx
it("sends through the function it is given", async () => {
  const send = vi.fn<SendMail>().mockResolvedValue({ group: "20261216-153000", results: [{ to: "duet", file: "a.md", error: null }] });
  editDraft({ to: ["duet"], title: "제목", message: "할 말" });
  expect(await sendDraft(send)).toBe(true);
  expect(send).toHaveBeenCalledWith({ to: ["duet"], title: "제목", message: "할 말", urgent: false });
});
it("shows the notice instead of the last error", () => {
  applyFailure(new Error("앞 이유"));
  render(<ComposeActions writable send={vi.fn()} notice="알림" onSent={vi.fn()} />);
  expect(screen.getByRole("alert")).toHaveTextContent(/^알림$/);
});
```
`SentMail.test.tsx`: "leaves copying to the caller". 문구 복사를 누르면 `onCopy`가 `(mail, "우편함의 이 우편을 읽고 진행해 주세요.", null)`로 불린다. `onCopy`가 `new Error("복사 실패")`로 거절하면 그 글이 보인다.
기존 테스트의 `sendDraft()`는 `sendDraft((input) => window.multiCliWork.assistants.send(input))`로 바꾼다.

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run --testTimeout=30000 src/renderer/src/orchestra`. Expected: 새 테스트가 `ComposeActions` 없음과 `onCopy` 호출 0회로 실패한다.
- [ ] **Step 3: 위 시그니처대로 나눈다.** `AssistantsView.tsx`는 `send`로 `(input) => window.multiCliWork.assistants.send(input)`을, `onCopy`로 `copyAndOpen(mail, text, link)` 뒤 `markMail(mail, "replied")`를 넘긴다. `SentMail.tsx`에서는 `copyAndOpen`과 `markMail` import가 사라진다.
- [ ] **Step 4: 통과를 확인한다.** Run: `npx vitest run --testTimeout=30000 src/renderer/src/orchestra src/renderer/src/system-map && npm run typecheck`. Expected: 모두 통과.
- [ ] **Step 5: Commit.** `refactor: let the assistant screens run without the desktop bridge`

### Task 2: 주고받는 형식과 PC 쪽 비서 원천

**Files:**
- Create: `src/shared/remote-assistant-types.ts`, `src/main/remote/remote-assistant-feed.ts`, `src/main/remote/remote-assistant-feed.test.ts`
- Modify: `src/shared/remote-types.ts`
- Test: `src/shared/remote-types.test.ts`(없으면 만든다)

**Interfaces (Produces):**

```ts
// remote-assistant-types.ts
export const REMOTE_ASSISTANTS_CAPABILITY = "assistants-v1";
export const REMOTE_BODY_LIMIT = 500_000;
export interface RemoteAssistantSnapshot extends Omit<AssistantSnapshot, "folder"> { run: string }
export type RemoteSendResult = { ok: true; outcome: SendMailOutcome } | { ok: false; message: string };

// remote-types.ts: 클라이언트 → 서버
| { type: "assistants-subscribe" } | { type: "assistants-unsubscribe" }
| { type: "assistants-send"; requestId: string; run: string; mail: unknown }
// 서버 → 클라이언트
| { type: "assistants"; assistants: RemoteAssistantSnapshot }
| { type: "assistants-sent"; requestId: string; result: RemoteSendResult }

// remote-assistant-feed.ts
export interface RemoteAssistantFeedOptions {
  enabled(): boolean;
  snapshot(): AssistantSnapshot;
  send(input: SendMailInput): Promise<SendMailOutcome>;
  run?: string; // 기본은 node:crypto의 randomUUID()
}
export class RemoteAssistantFeed {
  enabled(): boolean;
  subscribe(listener: (snapshot: RemoteAssistantSnapshot) => void): () => void; // 바로 한 번 부른다
  changed(): void;                                                             // 구독자 모두에게 지금 목록
  send(deviceId: string, requestId: string, run: string, mail: unknown): Promise<RemoteSendResult>;
}
```

`assistants-send`는 `requestId`가 `/^[\w-]{8,64}$/`이고 `run`이 빈 글이 아니며 `mail`이 객체일 때만 받아들인다. `mail`의 속은 여기서 보지 않고 원천이 `sendMailInput`으로 검사한다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`remote-types.test.ts`: 세 메시지가 그대로 읽히고, `requestId`가 `"a b"`나 65자인 것, `run`이 `""`인 것, `mail`이 `"x"`인 것은 `null`이다.

`remote-assistant-feed.test.ts`(`run: "r1"`, `send`는 `vi.fn`):
```ts
it("leaves the folder out and adds the run", …)
  expect(received).toEqual({ state: "ready", writable: true, checkedAt, mails, broken: 0, run: "r1" });
it("drops the older bodies past the limit", …) // 본문 300,000자 우편 셋, movedAt이 다르고 배열 순서는 뒤섞음
  expect(byFile.new.sections).toEqual(original);
  expect(byFile.middle.sections).toEqual([{ heading: "본문", body: "본문은 PC에서 볼 수 있습니다." }]);
  expect(byFile.old.sections).toEqual(byFile.middle.sections);
it("keeps dropping after the first body that does not fit", …) // 300,000 / 300,000 / 10자. 10자도 뺀다
it("writes once for a repeated request", …)
  expect(await feed.send("d", ID, "r1", mail)).toEqual(await feed.send("d", ID, "r1", mail));
  expect(send).toHaveBeenCalledTimes(1);
it("shares the result while the first write is still running", …) // send가 끝나기 전에 두 번째 호출. 호출 1회, 두 답이 같다
it("tells devices apart", …)                                       // "d"와 "e"의 같은 번호. 호출 2회
it("does not write for another run", …)
  expect(await feed.send("d", ID, "r0", mail)).toEqual({ ok: false, message: RESTARTED });
it("forgets a request that failed as a whole", …)                  // 첫 send가 거절. 같은 번호의 다음 호출은 다시 쓴다
it("answers a bad mail as a failed send", …)                       // { ok: false, message: INVALID }, send 호출 0회
it("remembers the last 200 results", …)                            // 201건 뒤 첫 번호는 다시 쓰고 둘째 번호는 쓰지 않는다
it("remembers a send where every assistant failed", …)             // 거절이 아니라 results가 모두 failed. 다시 쓰지 않는다
```

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run --testTimeout=30000 src/shared/remote-types.test.ts src/main/remote/remote-assistant-feed.test.ts`. Expected: 파일과 메시지 형식이 없어 실패.
- [ ] **Step 3: 구현한다.** `send`의 순서는 기억한 결과 찾기, `run` 비교, `sendMailInput` 검사, 쓰기다. 기억은 ``Map<string, Promise<RemoteSendResult>>``이고 키는 `` `${deviceId} ${requestId}` ``이다. 기억하기 전에 `await`하지 않는다. 쓰기가 거절되면 그 키를 지우고 `{ ok: false, message }`를 돌려준다. 본문은 `movedAt`이 늦은 우편부터 더하고 목록의 순서는 바꾸지 않는다.
- [ ] **Step 4: 통과를 확인한다.** Step 2의 명령과 `npm run typecheck`. Expected: 모두 통과.
- [ ] **Step 5: Commit.** `feat: add the assistant feed for the phone`

### Task 3: 허브와 런타임 연결

**Files:**
- Modify: `src/main/remote/remote-session-hub.ts`, `src/main/runtime.ts:905-932,974`, `src/main/remote/remote-server.ts:30`
- Test: `src/main/remote/remote-session-hub.test.ts`, `src/main/remote/remote-server.test.ts`

**Interfaces:**
- Consumes: Task 2의 `RemoteAssistantFeed`, `REMOTE_ASSISTANTS_CAPABILITY`
- Produces: `RemoteHubOptions.assistants?: Pick<RemoteAssistantFeed, "enabled" | "subscribe" | "send">`. 테스트의 `setup`에는 세 번째 인자 `assistants`를 더한다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

허브(흐름 보기의 830행 테스트와 같은 형식):
```ts
it("announces assistants-v1 only while the mailbox is on", …) // enabled false면 capabilities에 없다
it("streams the assistants only while subscribed", …)          // 구독 두 번에 subscribe 1회, 해지 뒤 새 목록은 보내지 않음
it("stops the assistant stream on close, device removal and dispose", …) // 세 경우마다 해지 함수 1회
it("answers a send with its request id", …)
  expect(sent.at(-1)).toEqual({ type: "assistants-sent", requestId: ID, result: { ok: true, outcome } });
  expect(assistants.send).toHaveBeenCalledWith("d", ID, "r1", mail); // 기기 번호는 메시지가 아니라 연결에서 온다
it("handles later messages while a send is running", …)         // 끝나지 않는 send 뒤의 {"type":"list"}에 sessions가 온다
it("drops the answer of a closed connection", …)                // 닫힌 뒤 send가 끝나도 connection.send를 부르지 않는다
it("fails a send when the host has no assistants", …)
  expect(sent.at(-1)).toMatchObject({ type: "assistants-sent", result: { ok: false, message: "이 PC에서는 우편을 넣을 수 없습니다." } });
```
서버: `/mobile/assets/muse.webp`의 `content-type`이 `image/webp`다.

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run --testTimeout=30000 src/main/remote`. Expected: 새 테스트만 실패.
- [ ] **Step 3: 허브를 구현한다.** `Client`에 `assistantsUnsubscribe`를 두고, `stopFlow`를 부르는 네 곳(`disconnectDevice`, `dispose`, `drop`, 해지 메시지)에서 함께 푼다. 소스가 없거나 꺼져 있을 때의 구독은 `이 호스트는 비서 보기를 지원하지 않습니다`로 거절한다. 넣기는 `await`하지 않고 시작만 한다.
- [ ] **Step 4: 런타임을 잇는다.** `RemoteAssistantFeed`를 `mailbox`보다 먼저 만들고 `snapshot`과 `send`는 함수 안에서 `mailbox`와 `mailboxWriter`를 부른다. `mailbox`의 `onChange`에서 `sendToMainWindow` 바로 다음 줄, 일찍 return하는 조건보다 앞에서 `changed()`를 부른다. 905행 주석은 "Drive 발행에는 싣지 않는다. 등록된 폰에는 목록을 보내고 우편 넣기를 받는다(폴더 경로는 빼고). 원격 PC 창과 jk 도구에는 넣지 않는다."로 바꾼다.
- [ ] **Step 5: 통과를 확인한다.** Run: `npx vitest run --testTimeout=30000 src/main && npm run typecheck`. Expected: 모두 통과.
- [ ] **Step 6: Commit.** `feat: serve the assistant mailbox to paired phones`

### Task 4: 폰의 구독과 두 통 방지

**Files:**
- Create: `src/renderer/src/mobile/assistants/use-assistant-feed.ts`, `mail-sender.ts`, `use-mail-sender.ts`와 테스트 `use-assistant-feed.test.tsx`, `mail-sender.test.ts` (같은 폴더)
- Modify: `src/renderer/src/mobile/core/RemoteRoot.tsx:33,57,79,176`
- Test: `src/renderer/src/mobile/core/RemoteRoot.test.tsx:181`

**Interfaces:**
- Consumes: Task 1의 `SendMail`, `draftInput`, `applyOutcome`, `applyFailure`, `useCompose`. Task 2의 메시지 형식.
- Produces:

```ts
// RemoteRoot connection
assistantsCapable: boolean;
// use-assistant-feed.ts. ready는 연결이 열려 있고 그 연결에서 목록을 받았다는 뜻이다.
export function useAssistantFeed(client: RemoteClient, active: boolean): { snapshot: RemoteAssistantSnapshot | null; ready: boolean };
// mail-sender.ts
export interface MailSenderState { lost: { requestId: string; run: string; key: string } | null; earlier: string | null }
export class MailSender {
  constructor(client: Pick<RemoteClient, "state" | "send" | "onMessage" | "onState">, options: { onLateSent(): void; timeoutMs?: number });
  run: string | null;
  readonly send: SendMail;
  getState(): MailSenderState;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}
export const inputKey: (input: SendMailInput) => string; // to, title, message, urgent, group을 담은 JSON
export function noticeFor(state: MailSenderState, key: string): string | null; // lost면 LOST 또는 LOST_EDITED, 아니면 earlier
// use-mail-sender.ts
export function useMailSender(client: RemoteClient, run: string | null, onLateSent: () => void): { send: SendMail; notice: string | null };
```

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`RemoteRoot.test.tsx`: `assistantsCapable`은 처음에 false, capability 없는 welcome 뒤에도 false, `["assistants-v1"]` 뒤에 true.

`use-assistant-feed.test.tsx`:
```ts
it("subscribes while active and again after a reconnect", …)   // active 전 0회, 켜면 1회, 재연결 뒤 2회, 끄면 unsubscribe 1회
it("keeps the last list but is not ready until the new connection sends one", …)
  // 끊김: snapshot 그대로, ready false → 다시 open: ready false → 새 목록: ready true
```

`mail-sender.test.ts`(가짜 시계, 가짜 client):
```ts
it("resolves with the answer to its own request", …)            // 다른 requestId의 답은 무시한다
it("gives up after 20 seconds and reuses the number for the same mail", …)
  await expect(first).rejects.toThrow(LOST);
  expect(requests[1]).toEqual(requests[0]);                      // requestId와 run까지 같다
it("gives up at once when the connection drops", …)             // 시계를 돌리지 않아도 LOST
it("reuses the first run even when a new one is known", …)      // sender.run을 바꾼 뒤 같은 글. 보낸 run은 처음 것
it("uses a new number once the mail was edited", …)             // 고친 글. 새 requestId와 지금 run
it("uses a new number after a definite answer", …)              // ok:false를 받은 뒤 같은 글. 새 requestId
it("keeps the warning while the mail is being edited", …)
  expect(noticeFor(sender.getState(), sameKey)).toBe(LOST);
  expect(noticeFor(sender.getState(), otherKey)).toBe(LOST_EDITED);
it("applies a late answer to an unchanged mail", …)             // 글이 비고 onLateSent 1회, notice null
it("keeps an edited mail and reports the late answer", …)       // 글 그대로, onLateSent 0회, EARLIER_OK / EARLIER_PART / EARLIER_FAILED
it("says nothing was sent when the client refuses the message", …) // client.send false. NOT_SENT, lost는 null
it("keeps the warning when a retry could not leave the phone", …)  // lost가 있는 채 client.send false. lost 그대로
it("frees a running send when it is disposed", …)               // UNKNOWN으로 거절하고 compose-store의 sending이 false
it("does not promise a safe retry after it is disposed", …)     // lost가 있는 채 dispose. error가 UNKNOWN, 고친 글이면 건드리지 않음
it("makes numbers without randomUUID", …)                       // crypto.randomUUID를 지워도 /^[\w-]{8,64}$/에 맞는 번호
```

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run --testTimeout=30000 src/renderer/src/mobile/assistants src/renderer/src/mobile/core`. Expected: 파일이 없고 `assistantsCapable`이 undefined라 실패.
- [ ] **Step 3: 구현한다.** 구독은 `mobile/flow/use-remote-flow.ts`의 형식을 따른다. 늦은 답은 `inputKey(draftInput()) === lost.key`이면 `applyOutcome` 또는 `applyFailure`로 넘기고, 아니면 `earlier`에 문구만 둔다. 새 글로 넣기 시작하면 `lost`와 `earlier`를 비운다. `useMailSender`는 effect에서 `MailSender`를 만들고 정리 때 `dispose`한다.
- [ ] **Step 4: 통과를 확인한다.** Step 2의 명령과 `npm run typecheck`. Expected: 모두 통과.
- [ ] **Step 5: Commit.** `feat: send assistant mail from the phone without duplicates`

### Task 5: 폰 화면

**Files:**
- Create: `src/renderer/src/mobile/assistants/MobileAssistants.tsx`, `use-assistant-pages.ts`, `mobile-assistants.css`, `MobileAssistants.test.tsx`
- Modify: `src/renderer/src/mobile/use-session-drawer.ts:4`, `src/renderer/src/mobile/phone/PhoneApp.tsx:94,144,274,303,331,415`, `src/renderer/src/mobile/phone/phone.css:4,11,107`, `src/renderer/src/theme-colors.test.ts:19-25`
- Test: `src/renderer/src/mobile/phone/PhoneApp.test.tsx`, `src/renderer/src/mobile/desk/DeskApp.test.tsx`

**Interfaces:**
- Consumes: Task 1의 `ComposeFields`, `ComposeActions`, `SentMail`, `MailSections`. Task 4의 `useAssistantFeed`, `useMailSender`, `assistantsCapable`.
- Produces:

```ts
// OverlayName에 "assistants" | "assistants-compose" | "assistants-mail" 추가
// use-assistant-pages.ts
export function useAssistantPages(): {
  page: "list" | "compose" | "mail" | null; // null이면 닫힘
  open(): void; openCompose(): void; openMail(): void;
  back(): void;                             // 맨 위 한 단계만
  closeAll(next?: () => void): void;        // 맨 위부터 모두 닫고 next
};
// MobileAssistants.tsx
export function MobileAssistants(props: {
  snapshot: RemoteAssistantSnapshot | null; ready: boolean; reconnecting: boolean; now: number;
  page: "list" | "compose" | "mail"; send: SendMail; notice: string | null;
  onCompose(): void; onOpenMail(): void; onBack(): void;
}): JSX.Element;
```

화면은 `role="dialog"`, 이름 "비서"인 한 상자이고 그 안에서 세 쪽 중 하나만 보인다. 머리는 `← 비서 [우편 쓰기]`, `← 우편 쓰기`, `← 우편`이며 뒤로 단추의 이름은 "뒤로"다.

| 상태 | 목록 쪽 | 쓰기 |
|---|---|---|
| `snapshot === null` | 불러오는 중 | 막음 |
| `state === "off"` | PC 설정에서 비서 우편함이 꺼져 있습니다. | 막음 |
| `state === "missing"` | 우편함을 연결하면 보입니다. | 막음 |
| `ready`인데 `writable`이 false | 목록 + 비서들의 우편함이 아닌 것 같습니다 | 막음 |
| `reconnecting` | 마지막 목록 + PC와 다시 연결하는 중 | 쓰던 글은 두고 [우편 넣기]만 막음 |
| `broken > 0` | 목록 + 읽지 못한 파일 N개 | 그대로 |

"막음"은 [우편 쓰기]와 [우편 넣기]를 모두 비활성으로 둔다. `reconnecting`일 때는 [우편 쓰기]로 들어갈 수 있다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`MobileAssistants.test.tsx`(`window.multiCliWork`가 없는 채로 돌린다):
```tsx
it("says what is wrong instead of an empty list", …)     // 위 표의 문구와 버튼 상태를 줄마다 확인
it("shows the latest eight mails of everyone", …)         // 10통 중 최근 8통, 최근 것부터
it("copies the note without marking the mail", …)
  expect(copyText).toHaveBeenCalledWith(replyDraft(mail, "우편함의 이 우편을 읽고 진행해 주세요."));
  expect(screen.getByText("문구를 복사했습니다. 대화창에 붙여 넣어 보내면 됩니다.")).toBeVisible();
  expect(localStorage.length).toBe(0);
it("says so when the note could not be copied", …)        // copyText false. "문구를 복사하지 못했습니다."
it("reads a mail without approval or reply controls", …)  // 쪽 안의 단추는 "뒤로" 하나, textbox 없음
it("keeps the mail being read when it leaves the list", …) // mails를 []로 다시 그려도 본문이 보인다
it("moves focus to the back button on every page", …)
it("puts nothing in without a tap on the button", …)      // 제목 칸의 Enter로 send가 불리지 않는다
```
`PhoneApp.test.tsx`:
```tsx
it("offers the assistants only when the host does", …)    // capability 없으면 "비서" 단추가 없다
it("goes back one step at a time", …)                     // 쓰기 → 비서 보기 → 세션 목록, history.back() 세 번이 아니라 두 번
it("leaves the whole stack when another session opens", …) // 쓰기를 연 채 closeAll. history.state가 null
it("returns to the list after the mail went in", …)       // assistants-sent ok 뒤 비서 보기와 펼쳐진 묶음
it("keeps the draft when the fold opens or closes", …)    // fold(true), fold(false) 뒤에도 쓰기 쪽과 글이 그대로
it("subscribes while the view is open", …)                // 열면 assistants-subscribe, 닫으면 assistants-unsubscribe
```
`DeskApp.test.tsx`: `["assistants-v1"]`을 알려도 "비서" 단추가 없다.
`theme-colors.test.ts`의 원격 스타일 목록에 `mobile/assistants/mobile-assistants.css`를 더한다.

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run --testTimeout=30000 src/renderer/src/mobile src/renderer/src/theme-colors.test.ts`. Expected: 새 테스트만 실패.
- [ ] **Step 3: 뒤로가기 단계를 구현한다.** `useOverlayEntry`를 `"assistants"`, `"assistants-compose"`, `"assistants-mail"` 순서로 부른다. 순서가 바뀌면 위 화면의 닫기가 부른 다음 동작을 같은 `popstate`에서 아래 화면이 앞당겨 실행한다. `closeAll`은 쓰기, 읽기, 비서 보기 순으로 닫는다. `page`는 쓰기와 읽기를 먼저 보고, 셋 중 하나라도 열려 있으면 null이 아니다.
- [ ] **Step 4: 화면을 구현한다.** 목록은 `mailsFor(mails, null).slice(0, 8)`을 `MailList`에, 보낸 일은 `SentMail`에 넘기고 `links`는 네 비서 모두 null이다. 읽는 우편은 열 때의 것을 들고 있다가 목록에 같은 `file`이 있으면 새것으로 바꾼다. 초점은 `useModalFocus`를 쓰고 쪽이 바뀌면 뒤로 단추로 옮긴다.
- [ ] **Step 5: `PhoneApp`에 붙인다.** 흐름 단추 바로 뒤에 `assistantsCapable`일 때만 `aria-label="비서"` 단추(lucide `Mail`, 16px)를 두고 `fromList(pages.open)`을 부른다. `afterOverlays`의 맨 앞에 `pages.closeAll`을 둔다. `useAssistantFeed(client, pages.page !== null)`과 `useMailSender`는 `PhoneApp`에서 부른다. 화면을 닫아도 넣던 우편의 답을 받아야 하기 때문이다.
- [ ] **Step 6: 스타일을 쓴다.** 모든 규칙을 `.ma-screen` 아래에 두고 색은 `theme-colors.css`의 변수만 쓴다. `position: fixed; inset: 0; z-index: 35`와 안전 여백은 `.mf-screen`과 같다. 한 줄 배치, 가운데 최대 폭 640px, 단추와 체크 줄의 최소 높이 44px, 입력 글자 16px(폰이 화면을 확대하지 않게). `--phone-rail`은 216px로 바꾸고 190px를 적은 주석(`phone.css:4,107`, `PhoneApp.tsx:274,331`, `PhoneApp.test.tsx:801`)도 고친다.
- [ ] **Step 7: 통과를 확인한다.** Step 2의 명령과 `npm run typecheck`. Expected: 모두 통과.
- [ ] **Step 8: Commit.** `feat: show the assistants and compose mail on the phone`

### Task 6: 실제 앱 시험과 문서

**Files:**
- Modify: `e2e/mobile.spec.ts`, `docs/installation.md:47-84`, `docs/superpowers/specs/2026-12-16-assistant-mail-compose-design.md`

**Interfaces:** Consumes: Task 1~5 전부. Produces: 없음.

- [ ] **Step 1: e2e를 쓴다.** `beforeAll`에서 `tempRoot` 아래에 `_릴레이 규칙.md`가 있는 가짜 우편함을 만들고 `MULTI_CLI_WORK_ASSISTANT_MAILBOX`로 넘긴다(선례 `e2e/assistant-mailbox.spec.ts:49`). 시험 "sends mail from the phone and shows the answer":
  - 폰 창(475px)에서 비서 → 우편 쓰기 → 듀엣과 닷츠를 고르고 제목과 할 말을 넣고 우편 넣기
  - 우편함의 새 파일이 정확히 2개이고 각각 `from: jinmin`과 자기 `to`를 담는다
  - 폰이 비서 보기로 돌아와 방금 보낸 일이 펼쳐져 있고 화면 안에 보인다
  - `parent_task`가 듀엣 우편의 번호인 가짜 답장을 넣으면 폰에 "답 옴"과 본문이 보인다(PC에서 새로고침)
  - 932px에서 가로로 넘치는 것이 없고, 뒤로 한 번에 세션 목록이 보인다
- [ ] **Step 2: 돌린다.** Run: `npm run build && npx playwright test e2e/mobile.spec.ts e2e/assistant-mailbox.spec.ts`. Expected: 모두 통과. 새 시험이 구현 없이 통과하는 줄이 없는지는 `assistantsCapable`을 잠깐 false로 두어 실패하는 것으로 확인하고 되돌린다.
- [ ] **Step 3: 눈으로 본다.** 475px와 932px, 밝은 테마와 어두운 테마에서 비서 보기, 쓰기, 읽기를 scratchpad에 찍어 잘림, 겹침, 대비를 본다. 머리줄의 호스트 이름이 전처럼 보이는지도 본다.
- [ ] **Step 4: 문서를 고친다.** `installation.md`의 모바일 절에 비서 보기의 쓰는 법, PC 앱만 업데이트하면 된다는 것, 설정에서 비서를 켠 뒤에는 폰이 다시 연결해야 단추가 보인다는 것, 등록된 기기는 우편함을 읽고 넣을 수 있다는 것을 적는다. v1.79.0 설계 문서에는 폰에 쓰는 길을 열지 않는다는 결정이 이 설계로 바뀌었다는 한 줄을 단다.
- [ ] **Step 5: 전체를 돌린다.** Run: `npx vitest run --testTimeout=30000 && npm run typecheck && npm run build`. Expected: 모두 통과.
- [ ] **Step 6: Commit.** `test: cover the phone assistant view end to end`
