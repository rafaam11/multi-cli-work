# 단톡방 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 비서들에게 보낸 우편과 답을 주제별 방으로 묶어, PC와 폰에서 답에 이어 계속 지시한다.

**Architecture:** 방은 저장하지 않고 우편 목록에서 순수 함수로 다시 만든다. 이어 말하는 우편은 `parent_task`에 방의 첫 우편 번호를 적는다. 쓰기는 지금의 `sendMailInput` 검사와 `MailboxWriter` 한 길로만 하고, PC와 폰은 같은 방 목록과 말풍선 부품을 쓴다.

**Tech Stack:** Electron 43, React 18, TypeScript 5, vitest 3, playwright

**Spec:** `docs/superpowers/specs/2026-12-17-assistant-rooms-design.md`

## Global Constraints

- 앱은 새 우편을 만들기만 한다. 있는 우편은 고치거나 옮기거나 지우지 않는다. `_릴레이 규칙.md`가 있는 폴더에만 쓴다.
- 화면이 넘기는 값은 받는 비서, 제목, 할 말, 급함, 묶음 번호, 방 번호뿐이다. 경로, 보낸이, 파일 이름은 main이 정한다.
- 우편의 제목, 내용, 파일 이름은 로그에 남기지 않는다. 답장 본문은 일반 텍스트로만 그린다.
- 사용자가 [우편 넣기]를 눌렀을 때만 쓴다. 세션 안 CLI 에이전트와 원격 PC 창에는 쓰는 길을 열지 않는다.
- 방에서 승인하지 않는다. 다른 비서의 답은 우편에 싣지도 가리키지도 않는다.
- 답을 잇는 판정은 `answersTo` 하나다.
- 새 방의 첫 우편은 지금 우편과 글자 하나 다르지 않다.
- 화면 문구는 설계 문서의 문구를 그대로 쓴다. 폰에서 누르는 자리는 높이 44px 이상이다.
- 시험은 임시 폴더에서만 한다. 실제 우편함에 쓰거나 지우지 않는다.
- push, PR, 병합, 배포는 하지 않는다. 작업마다 `feat/assistant-rooms`에 커밋한다.

## Review Focus

1. 부분 실패 뒤 답이 먼저 온 채 다시 넣기: 두 통이 생기지 않는다(Task 5).
2. 이어 말하는 우편의 거절이 첫 파일을 쓴 뒤에 나는 경우: 없어야 한다. 폰의 중복 방지가 이 전제에 기댄다(Task 5).
3. 앱 창이 뒤에 있거나 말풍선이 화면 밖일 때 온 답: "내가 볼 것"에 남는다(Task 7).
4. 방 A에서 응답을 잃고 방 B에서 보낸 뒤 A로 돌아와 다시 누르기: A의 요청 번호를 그대로 쓴다(Task 2, 8).
5. 업데이트 직후 8일에서 30일 사이의 옛 우편이 한꺼번에 읽히는 경우: "내가 볼 것"과 무대에 쏟아지지 않는다(Task 1).

---

### Task 1: 내가 낀 우편은 30일

**Files:**
- Create: `src/shared/assistant-rooms.ts`, `src/shared/assistant-rooms.test.ts`
- Modify: `src/main/assistants/mailbox-reader.ts`, `src/renderer/src/orchestra/AssistantsView.tsx`, `src/renderer/src/mobile/assistants/MobileAssistants.tsx`
- Test: `src/main/assistants/mailbox-reader.test.ts`, `AssistantsView.test.tsx`, `MobileAssistants.test.tsx`

**Interfaces:**
- Produces: `RECENT_DAYS = 8`, `ROOM_DAYS = 30`, `keepsArchived(file: string, days: number, now: number): boolean`(이름의 날짜가 그 안인지. 지금 `MailboxReader`의 경계와 같다), `recentMails(mails: readonly AssistantMail[], now: number): AssistantMail[]`(보관되었고 8일이 지난 우편만 뺀다)

- [ ] **Step 1: 실패하는 테스트**
  - `assistant-rooms.test.ts`: 8일째 날은 남고 9일째 날은 빠진다. 보관되지 않은 우편은 60일이 지나도 남는다.
  - `mailbox-reader.test.ts`: 보관 폴더에서 `jinmin-to-duet`, `duet-to-jinmin`은 30일째까지 읽고 31일째부터 읽지 않는다. `pickle-to-dots`는 8일째까지만 읽는다.
  - 화면 두 곳: 20일 전에 보관된 내 우편이 "보낸 일"에는 있고 "오간 일감"과 무대에는 없다.
  - 보관된 20일 전 답장은 `attentionItems`에 나오지 않는다.
- [ ] **Step 2:** `npx vitest run src/shared/assistant-rooms.test.ts src/main/assistants/mailbox-reader.test.ts src/renderer/src/orchestra/AssistantsView.test.tsx src/renderer/src/mobile/assistants/MobileAssistants.test.tsx` → 새 테스트만 FAIL
- [ ] **Step 3:** 구현. 무대(`buildStage`), `replayEvents`, `mailsFor`에는 `recentMails`를 거친 목록을 넘기고 "보낸 일"과 "내가 볼 것", 우편 상세에는 전체 목록을 넘긴다.
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5:** `git commit -m "feat: keep my own mail for thirty days"`

### Task 2: 방마다 쓰던 글

**Files:**
- Modify: `src/renderer/src/orchestra/compose-store.ts`, `ComposeForm.tsx`, `ComposeMail.tsx`, `src/renderer/src/mobile/assistants/mail-sender.ts`, `use-mail-sender.ts`와 부르는 곳
- Test: `src/renderer/src/orchestra/ComposeMail.test.tsx`, `src/renderer/src/mobile/assistants/mail-sender.test.ts`

**Interfaces:**
- Produces:
  - `NEW_ROOM = "new"`, `type DraftKey = string`(`NEW_ROOM` 또는 방 번호)
  - `useCompose(key?: DraftKey): {draft, retry, error, sending, openGroup, justSent}`. `sending`은 어느 칸이든 보내는 중이면 true
  - `editDraft(patch, key?)`, `draftInput(key?)`, `applyOutcome(outcome, key?)`, `applyFailure(reason, key?)`, `sendDraft(send, key?)`. `key`를 빼면 `NEW_ROOM`
  - `startRoomDraft(room: string, start: {to: AssistantId[]; title: string}): void`. 그 방의 초안이 없을 때만 만든다
  - `ComposeFields`와 `ComposeActions`에 `draftKey?: DraftKey`
  - `MailSender.send(key?: DraftKey)`, `useMailSender(client, run, onLateSent) → {send(key?), noticeOf(key)}`. `MailSenderState.lost`와 `earlier`는 초안 열쇠마다 하나
- 이 작업에서는 `room`을 보내지 않는다. Task 8이 `inputKey`에 방 번호를 더한다.

- [ ] **Step 1: 실패하는 테스트**
  - 방 A에 쓴 글은 방 B와 새 방 칸에 나타나지 않고, A로 돌아오면 그대로다.
  - A를 보내는 동안 B의 `sendDraft`는 `send`를 부르지 않고 false를 준다. 새 방 칸도 고칠 수 없다.
  - A가 일부 실패하면 `retry`와 `error`는 A에만 있다.
  - 방에서 모두 들어가면 할 말은 비고 급함은 꺼지며 받는 비서와 제목은 남는다. 새 방 칸은 지금처럼 모두 빈다.
  - 폰: A를 잃고 B를 보낸 뒤 A에서 같은 글을 다시 보내면 첫 요청의 `requestId`를 쓴다. A의 안내는 B에서 보이지 않는다.
- [ ] **Step 2:** 두 파일 실행 → 새 테스트만 FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `npx vitest run src/renderer/src/orchestra src/renderer/src/mobile` → PASS
- [ ] **Step 5:** `git commit -m "feat: keep a separate draft for each room"`

### Task 3: 시험 우편의 답 확인

코드는 바꾸지 않는다. 앱이 읽는 코드(`MailboxReader`)로 실제 우편함을 **읽기만** 한다.

- [ ] **Step 1:** 묶음 번호 `20261217-120404`의 우편 세 통에 대해 답의 `parent_task`, 본문 문단 이름과 줄 수, 원래 우편의 `status`를 적는다.
- [ ] **Step 2:** 셋 다 번호가 맞으면 Task 4로 간다. 안 적거나 다르게 적은 비서가 있으면 묶는 방법을 고쳐 제안하고 사용자에게 묻는다. 답이 안 온 비서가 있으면 누구인지 알리고 기다릴지 묻는다.
- [ ] **Step 3:** 결과를 설계 문서의 "위험"에 한 줄로 적고 커밋한다.

### Task 4: 방 묶기와 이어 말하는 우편의 글

**Files:**
- Modify: `src/shared/assistant-rooms.ts`, `src/shared/assistant-compose.ts`, `src/shared/assistant-attention.ts`, `src/main/assistants/mail-parse.ts`
- Test: 각각의 `.test.ts`

**Interfaces:**
- Produces, `assistant-compose.ts`:
  - `roomIdOf(mail: Pick<AssistantMail, "from" | "taskId" | "parentTask">): string | null`(내 우편이 아니거나 묶음 번호가 없으면 null)
  - `groupTime(group: string): Date`
  - `interface FollowUp {parent: string; files: string[] | null}`(`files: null`은 이 방에서 처음 받는 비서)
  - `MailDraft.followUp?: FollowUp`, `sameMail(there: string, text: string): boolean`("관련 자료" 문단을 빼고 비교)
- Produces, `assistant-attention.ts`: `isFollowedUp(mail, mails): boolean`(같은 방 같은 비서에게 더 늦은 묶음이 있다)
- Produces, `assistant-rooms.ts`:

```ts
export interface RoomDelivery { assistant: AssistantId; mail: AssistantMail; replies: AssistantMail[]; followedUp: boolean }
export interface RoomSaying { kind: "mine"; group: string; message: string; urgent: boolean; sentAt: string; deliveries: RoomDelivery[] }
export interface RoomAnswer { kind: "answer"; assistant: AssistantId; mail: AssistantMail; saying: RoomSaying | null }
export interface Room {
  id: string; title: string; assistants: AssistantId[]; lastTo: AssistantId[];
  entries: (RoomSaying | RoomAnswer)[]; asked: number; answered: number; lastAt: string; lastAtExact: boolean; cut: boolean;
}
export function roomsOf(mails: readonly AssistantMail[]): Room[]
export function roomOfMail(mail: AssistantMail, rooms: readonly Room[]): Room | null
export function followUpFor(mails: readonly AssistantMail[], room: string, to: AssistantId, group: string | null): FollowUp | null
```

`followUpFor`는 방이 없으면 null이고, 다시 넣을 때의 자기 묶음(`group`)은 세지 않는다. 그래야 다시 넣어도 같은 글이 나온다.

- [ ] **Step 1: 실패하는 테스트**
  - 방 묶기: 이미 보낸 우편은 말 하나인 방이다. 첫 우편이 없어도 이어 말한 우편 둘이 한 방이고 `cut`이 true다. 손으로 쓴 우편과 비서가 먼저 보낸 우편은 방이 되지 않는다. 방 순서는 마지막 말이 늦은 것부터다.
  - 답: 번호가 맞으면 그 말의 답이다. 나중에 들어온 뮤즈가 듀엣 앞 첫 우편 번호를 적으면 방에 들어가되 `saying`이 null이고 `answered`에 세지 않는다. 방에 없던 비서가 그 번호를 적으면 들어가지 않는다. 번호가 빈 답도 들어가지 않는다.
  - 세기: 듀엣이 첫 말에 답했고 두 번째 말에는 답하지 않았으면 듀엣은 답하지 않은 것으로 센다. 답 없는 첫 말의 `followedUp`은 true다.
  - 순서: 날짜만 있는 답(`sentAtExact: false`)은 자기가 답한 내 말보다 앞에 오지 않는다. 시각이 같으면 내 말이 먼저다. `updatedAt`이 바뀌어도 순서가 같다.
  - 내 우편의 시각: `created`가 날짜뿐이어도 `parseMail`의 `sentAt`은 묶음 번호의 시각이고 `sentAtExact`는 true다.
  - 글: `followUp`이 없으면 지금의 전체 글과 같다(글자까지 고정한 기존 테스트). 있으면 네 자리가 설계 표와 같다. 파일이 25개면 최근 20개만 오래된 것부터 적는다. 다른 비서의 답 이름은 없다.
  - `followUpFor`: 첫 우편을 받은 비서는 자기 번호, 나중에 들어온 비서는 듀엣, 닷츠, 뮤즈, 피클 순으로 맨 앞의 첫 우편 번호다.
  - `sameMail`: "관련 자료"만 다르면 true, 할 말이 한 글자 다르면 false다. 할 말 안에 `## 관련 자료`라고 적은 줄은 문단으로 치지 않는다.
- [ ] **Step 2:** 네 파일 실행 → 새 테스트만 FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** 네 파일 실행 → PASS
- [ ] **Step 5:** `git commit -m "feat: group assistant mail into rooms"`

### Task 5: 방에 우편 넣기

**Files:**
- Modify: `src/shared/assistant-compose.ts`(`SendMailInput.room?: string`), `src/main/assistants/mailbox-writer.ts`, `src/main/ipc-validation.ts`
- Test: `mailbox-writer.test.ts`, `src/main/ipc-validation.test.ts`, `src/main/remote/remote-assistant-feed.test.ts`

**Interfaces:**
- Consumes: `followUpFor`, `sameMail`, `isMailGroup`
- Produces: `MailboxWriter.send(input: SendMailInput): Promise<SendMailOutcome>`. `room`이 있으면 이어 말하는 우편

- [ ] **Step 1: 실패하는 테스트**
  - 방 번호가 `20261217-1204`, `../x`, 숫자형이면 `sendMailInput`이 거절한다. 새 방의 다시 넣기(`group`만)는 지금처럼 통과한다.
  - 없는 방이면 "이 방의 우편을 찾지 못했습니다. 새 방에서 쓰세요."로 거절하고 `writeFile`이 한 번도 불리지 않는다. 연결 안 됨, 규칙 문서 없음, 폴더를 못 엶도 같다.
  - 첫 파일을 쓴 뒤의 실패는 던지지 않고 그 비서의 `error`로 돌려준다.
  - 두 비서에게 이어 말하면 두 파일의 `parent_task`가 각자의 첫 우편 번호이고, "관련 자료"에 서로의 답 이름이 없다.
  - 이어 말한 우편이 일부만 들어가고 그사이 첫 말의 답이 온 뒤 같은 `group`으로 다시 넣어도, 이미 있는 파일은 성공으로 치고 새로 만들지 않는다.
- [ ] **Step 2:** 세 파일 실행 → 새 테스트만 FAIL
- [ ] **Step 3:** 구현. 방 확인과 `followUpFor`는 첫 `put` 전에 비서 모두에 대해 끝낸다.
- [ ] **Step 4:** 세 파일 실행 → PASS
- [ ] **Step 5:** `git commit -m "feat: send follow-up mail into a room"`

### Task 6: 마지막 우편만 재촉

**Files:**
- Modify: `src/shared/assistant-attention.ts`
- Test: `assistant-attention.test.ts`, `src/main/assistants/mail-alert.test.ts`

**Interfaces:**
- Consumes: `isFollowedUp`
- Produces: `attentionItems`가 이어 말한 앞 우편의 `wake`와 `stale`을 뺀다

- [ ] **Step 1: 실패하는 테스트**
  - 듀엣에게 두 번 말하고 답이 없으면 `wake`는 뒤 우편 하나뿐이다. 닷츠 앞 우편에는 영향이 없다. 다른 방의 듀엣 앞 우편도 남는다.
  - 앞 우편이 `blocked`, `review`이거나 답이 `answer`, `next-step`이면 이어 말했어도 남는다.
  - `mail-alert`도 같은 우편을 다시 알리지 않는다.
- [ ] **Step 2:** 두 파일 실행 → 새 테스트만 FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** 두 파일 실행 → PASS
- [ ] **Step 5:** `git commit -m "feat: chase only the latest mail in a room"`

### Task 7: PC 단톡방

**Files:**
- Create: `src/renderer/src/orchestra/RoomsView.tsx`, `RoomList.tsx`, `RoomThread.tsx`, `room-selection.ts`와 `RoomsView.test.tsx`, `RoomThread.test.tsx`
- Modify: `HomeDashboard.tsx`, `orchestra/AssistantsView.tsx`, `AssistantDetail.tsx`, `SentMail.tsx`, `sent-model.ts`, `compose-store.ts`, `index.css`
- Test: `HomeDashboard.test.tsx`, `AssistantsView.test.tsx`, `SentMail.test.tsx`, `sent-model.test.ts`

**Interfaces:**
- Consumes: `roomsOf`, `roomOfMail`, `startRoomDraft`, `useCompose(key)`, `markMail`, `useAttentionQueue`
- Produces:
  - `RoomList({rooms, current, now, marked, limit, onOpen})`. `marked: ReadonlySet<string>`은 점을 찍을 방, 폰은 빈 집합
  - `RoomThread({room, mails, now, links, onCopy, onOpenMail, onSeen, justSent})`. `links`가 비면 [문구 복사]만. `onSeen?(mail)`은 답 말풍선이 보일 때 한 번
  - `RoomCompose({room, writable, send, notice})`
  - `openRoom(id: string | typeof NEW_ROOM)`, `useOpenRoom(): string | null`(앱을 켠 동안만 기억)
  - `SentGroup.room: string | null`(이어 말한 묶음의 방이면 방 번호), `SentMail`과 `MailDetail`에 `onOpenRoom?(room: string)`
  - 홈 보기 이름 `"rooms"`

- [ ] **Step 1: 실패하는 테스트**
  - 목록: "답 1/2", 마지막 시각, 내가 볼 것이 있는 방의 점. 방이 없으면 "아직 방이 없습니다. 새 방에서 첫 우편을 넣으세요."와 새 방 양식.
  - 대화: 내 말 뒤에 답이 오고 인용은 내 말의 첫 줄이다. 어느 말의 답인지 모르면 "어느 말의 답인지 적혀 있지 않습니다.". 13줄 답은 12줄로 접히고 [더 보기]로 펴진다. 일곱 문단 답은 처음에 "요청 사항"과 "현재까지 확인한 내용"만 보이고 [더 보기]로 모두 보인다. 양식 문단만 있는 답은 처음부터 모두 보인다. 앞 우편은 "이어 말함"이고 깨우기 문구는 마지막 우편에만 있다. 승인 대기는 "승인은 대화창에서", 막힘은 "막힘"이며 승인 단추가 없다. 답에 든 HTML은 글자로 보인다.
  - 이어 말하기: 직전 비서가 골라져 있고 제목 칸이 없다. 방에 없던 뮤즈를 고르면 안내가 보인다. 보내면 `{room, to, title, message, urgent}`가 넘어간다.
  - 새 방: 모두 들어가면 그 방이 열리고 목록에 오기 전에는 "불러오는 중"이다. 일부면 양식에 남는다. 비서 보기에서 쓰던 글이 단톡방의 새 방 양식에도 있다. 비서 보기에서 보내면 "보낸 일"로 간다.
  - 본 것: 말풍선이 보이고 `document.hasFocus()`가 true일 때만 `answer`를 `seen`으로 적는다. 창이 뒤에 있으면 앞으로 올 때 적는다. 승인, 막힘, 다음 단계는 적지 않는다. 화면 밖이면 적지 않는다.
  - [방에서 보기]: "보낸 일"과 우편 상세에서 누르면 단톡방 보기로 바뀌고 그 방이 열린다. [우편 열기]를 누르면 비서 보기에서 그 우편이 열린다.
  - 홈: 우편함이 꺼져 있으면 "단톡방"이 없고, 저장된 보기가 `rooms`여도 다른 보기로 간다.
  - 열어 둔 방의 우편이 모두 사라지면 "이 방의 우편이 더는 보이지 않습니다."가 보이고 쓰던 글은 남는다.
- [ ] **Step 2:** `npx vitest run src/renderer/src/orchestra src/renderer/src/HomeDashboard.test.tsx` → 새 테스트만 FAIL
- [ ] **Step 3:** 구현. 보이는지는 `IntersectionObserver`로 본다. 스크롤은 맨 아래를 보고 있었을 때만 따라간다.
- [ ] **Step 4:** 같은 명령과 `npx vitest run src/renderer/src/theme-colors.test.ts src/renderer/src/typography-contract.test.ts src/renderer/src/motion-contract.test.ts src/renderer/src/button-contract.test.ts` → PASS
- [ ] **Step 5:** `git commit -m "feat: add assistant rooms to the home screen"`

### Task 8: 폰 단톡방

**Files:**
- Modify: `src/renderer/src/mobile/assistants/MobileAssistants.tsx`, `use-assistant-pages.ts`, `mail-sender.ts`, `src/renderer/src/mobile/use-session-drawer.ts`, `phone.css`, `PhoneApp.tsx`
- Test: `MobileAssistants.test.tsx`, `mail-sender.test.ts`, `PhoneApp.test.tsx`

**Interfaces:**
- Consumes: `RoomList`, `RoomThread`, `RoomCompose`, `MailSender.send(key)`
- Produces: 쪽 이름 `room`, 뒤로 가기 이름 `assistants-room`(비서 화면과 우편 사이), `useAssistantPages() → {…, room: string | null, openRoom(id)}`

- [ ] **Step 1: 실패하는 테스트**
  - 목록 순서는 단톡방, 보낸 일, 오간 일감이다. 방이 9개면 8개와 [더 보기]가 보인다.
  - 방에서 우편을 연 뒤 뒤로 가기를 세 번 누르면 방, 비서 화면, 세션 목록 순으로 닫힌다.
  - 방에서 보내면 `assistants-send`의 `mail.room`이 방 번호다. 같은 글이라도 방이 다르면 다른 요청이다.
  - 새 방이 모두 들어가면 비서 화면의 "보낸 일"에 그 줄이 펼쳐지고 [방에서 보기]로 방이 열린다.
  - 본문이 빠진 답에는 "본문은 PC에서 볼 수 있습니다."가 보인다. 방 목록에 점이 없다.
- [ ] **Step 2:** `npx vitest run src/renderer/src/mobile` → 새 테스트만 FAIL
- [ ] **Step 3:** 구현
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5:** `git commit -m "feat: add assistant rooms to the phone screen"`

### Task 9: 실제 앱 시험과 안내

**Files:**
- Modify: `e2e/assistant-mailbox.spec.ts`, `e2e/mobile.spec.ts`, `README.md`, `docs/installation.md`, `docs/superpowers/specs/2026-12-16-assistant-mail-compose-design.md`, `docs/superpowers/specs/2026-12-16-assistant-mobile-design.md`

- [ ] **Step 1:** PC 시험: 임시 우편함에서 새 방 넣기, 답 파일 넣기, 이어 말하기, 두 번째 답까지. 두 번째 우편 파일의 `parent_task`와 "관련 자료"를 글자로 확인한다. 폰 시험: 같은 방이 보이고 폰에서 이어 말하면 파일이 한 통 생긴다.
- [ ] **Step 2:** `npm run build && npx playwright test e2e/assistant-mailbox.spec.ts e2e/mobile.spec.ts` → PASS
- [ ] **Step 3:** 창 폭 900, 1280, 1600과 폰 폭에서 밝은 테마와 어두운 테마를 화면으로 찍어 본다. 폭 900에서 방 목록과 대화가 함께 보인다.
- [ ] **Step 4:** 안내 문서와 앞 설계 두 문서를 달라진 화면에 맞춘다. `slop_scan.py`로 고친 줄을 확인한다.
- [ ] **Step 5:** `npx vitest run --testTimeout=30000`, `npm run build` → PASS, 종료 코드 0
- [ ] **Step 6:** `git commit -m "docs: describe assistant rooms"`(시험과 문서를 함께)
