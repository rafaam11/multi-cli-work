# 우편 쓰기와 답 나란히 보기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** MCW에서 한 번 쓰면 고른 비서마다 우편이 한 통씩 우편함에 들어가고, 그 답장을 비서별로 나란히 본다.

**Architecture:** 우편의 이름과 본문은 `src/shared`의 순수 함수가 만들고, main의 `MailboxWriter`가 리더가 읽는 폴더에 새 파일로만 쓴다. 렌더러는 IPC `assistants:send` 하나로 부탁하고, 결과는 지금처럼 리더 스냅샷으로 받는다. 답장 짝짓기와 "답 옴" 판정은 `assistant-attention.ts` 한 곳에 두고 홈 숫자, 목록, 무대, 알림이 같이 쓴다.

**Tech Stack:** Electron 43, React 18, TypeScript 5, vitest, Playwright. 새 의존성은 없다.

**Spec:** `docs/superpowers/specs/2026-12-16-assistant-mail-compose-design.md`

## Global Constraints

- 작업 위치는 이 worktree(`feat/assistant-mail-compose`)다. 주 작업 트리 `D:\dev\multi-cli-work`는 건드리지 않는다.
- 커밋은 사용자가 허락했을 때만 한다. 허락이 없으면 각 작업의 커밋 단계를 건너뛴다. push는 하지 않는다.
- 우편함에는 새 우편을 만드는 것만 한다(`wx`). 덮어쓰기, 수정, 이동, 삭제 코드를 두지 않는다. 폴더도 만들지 않는다.
- `_릴레이 규칙.md`가 있는 폴더에만 쓴다. 없으면 "비서들의 우편함이 아닌 것 같습니다"라고 알린다.
- 쓰는 길은 `assistants:send` 하나다. `jk` 도구, 폰 원격, 원격 PC 코드는 바꾸지 않는다.
- 로그에는 개수와 오류 코드만 남긴다. Node의 fs 오류 객체에는 경로(제목이 든 파일 이름)가 있으므로 객체를 그대로 넘기지 않는다.
- 답장 본문은 일반 텍스트로만 그린다. 세션 프롬프트로 넣지 않는다.
- 파일 이름 `YYYY-MM-DD-jinmin-to-<받는 비서>-<주제>.md`, `task_id` `YYYYMMDD-HHMMSS-<받는 비서>`. 제목 80자, 할 말 8,000자, 주제 60자. 앞의 둘은 `maxLength`와 같은 UTF-16 길이로 센다.
- 테스트와 개발 실행은 실제 우편함을 쓰지 않는다. 임시 폴더나 `MULTI_CLI_WORK_ASSISTANT_MAILBOX`만 쓴다. 예외는 사용자가 확인한 Task 8의 시험 우편 한 통뿐이다.
- `orchestra.css`의 색, 글자, 움직임은 기존 토큰만 쓴다(`motion-contract`, `typography-contract`, `theme-colors`, `button-contract` 테스트가 본다).

## Review Focus

1. 할 말에 닫히지 않은 코드 블록이 있다: 뒤의 고정 문단 여섯 개가 "요청 사항"에 묻히지 않고 따로 읽힌다. (Task 1)
2. 전송 중에 패널을 닫거나 [우편 넣기]를 두 번 누른다: 우편은 한 번만 들어가고, 결과는 다시 열었을 때 보인다. (Task 5)
3. 같은 이름의 우편이 `아카이브`에만 있다: 리더는 보관 쪽을 우선하므로 새 우편이 가려진다. `-2`를 붙여 보이게 한다. (Task 2)
4. 답장이 `completed`이면서 다음 단계 승인을 바란다: "답 옴"이 아닌 "다음 단계 승인"으로 분류돼도 OS 알림은 뜬다. (Task 4)
5. 자정 직전에 일부 실패하고 자정을 넘겨 다시 누른다: 파일 이름의 날짜와 `created`가 처음 묶음과 같다. (Task 1, Task 2)

---

## 파일

| 파일 | 맡은 일 |
|---|---|
| `src/shared/assistant-compose.ts` (새 파일) | 우편의 이름, 번호, 본문을 만드는 순수 함수와 입력·결과 타입 |
| `src/main/assistants/mailbox-writer.ts` (새 파일) | 폴더 확인, 이름 충돌, 파일 만들기 |
| `src/renderer/src/orchestra/compose-store.ts` (새 파일) | 쓰던 글, 전송 중, 실패한 비서, 펼친 묶음 |
| `src/renderer/src/orchestra/ComposeMail.tsx` (새 파일) | "우편 쓰기" 패널 |
| `src/renderer/src/orchestra/sent-model.ts` (새 파일) | 우편 목록을 묶음과 비서 칸으로 |
| `src/renderer/src/orchestra/SentMail.tsx` (새 파일) | "보낸 일" 목록 |
| `src/renderer/src/orchestra/copy-and-open.ts` (새 파일) | 답을 복사하고 대화창을 여는 동작(`ReplyBox`와 함께 씀) |

나머지는 기존 파일에 더한다. 각 작업의 Files에 적는다.

---

### Task 1: 우편 만들기와 다시 읽기

**Files:**
- Create: `src/shared/assistant-compose.ts`, `src/shared/assistant-compose.test.ts`
- Modify: `src/shared/assistant-types.ts`(`ME`, `AssistantMail.parentTask`), `src/main/assistants/mail-parse.ts`
- Modify(픽스처에 `parentTask: null`): `src/renderer/src/orchestra/mail-fixture.ts`, `src/shared/assistant-attention.test.ts`, `src/main/assistants/mail-alert.test.ts`
- Test: `src/main/assistants/mail-parse.test.ts`

**Interfaces:**
- Produces (`assistant-types.ts`): `ME = "jinmin"`, `AssistantMail.parentTask: string | null`
- Produces (`assistant-compose.ts`):

```ts
export const RELAY_RULES_FILE = "_릴레이 규칙.md";
export const TITLE_LIMIT = 80;
export const MESSAGE_LIMIT = 8_000;
/** 받는 비서를 고르는 칸과 보낸 일의 칸 순서. */
export const COMPOSE_ORDER: readonly AssistantId[]; // duet, dots, muse, pickle
export interface SendMailInput { to: AssistantId[]; title: string; message: string; urgent: boolean; group?: string }
export interface SendMailResult { to: AssistantId; file: string | null; error: "conflict" | "failed" | null }
export interface SendMailOutcome { group: string; results: SendMailResult[] }
export interface MailDraft { group: string; to: AssistantId; title: string; message: string; urgent: boolean }
export function cleanTitle(raw: string): string;      // NFC, 줄바꿈과 연속 공백을 한 칸으로, 앞뒤 공백 제거
export function cleanMessage(raw: string): string;    // NFC, CRLF를 LF로, 앞뒤 공백 제거
export function isMailGroup(value: string): boolean;  // YYYYMMDD-HHMMSS
export function nextGroup(at: Date, used: ReadonlySet<string>): string; // 이 PC의 시각, 쓴 번호면 1초씩 뒤로
export function groupOf(mail: Pick<AssistantMail, "from" | "to" | "taskId">): string | null;
export function mailFileName(draft: Pick<MailDraft, "group" | "to" | "title">, copy?: number): string;
export function mailText(draft: MailDraft): string;
export function escapeHeadings(text: string): string;
export function unescapeHeadings(text: string): string;
```

- [ ] **Step 1: 준비.** `npm ci`를 돌리고 `npm test`와 `npm run typecheck`의 처음 결과(통과 수, 원래 있던 실패)를 적어 둔다.

- [ ] **Step 2: 실패하는 테스트를 쓴다** (`assistant-compose.test.ts`)

```ts
const draft: MailDraft = { group: "20261216-153012", to: "duet", title: "논문 초안 검토", message: "표 3을 확인해 주세요.", urgent: false };

it("names the file after the group's day, the assistant and the title", () => {
  expect(mailFileName(draft)).toBe("2026-12-16-jinmin-to-duet-논문-초안-검토.md");
  expect(mailFileName(draft, 2)).toBe("2026-12-16-jinmin-to-duet-논문-초안-검토-2.md");
  const topic = (title: string) => mailFileName({ ...draft, title }).slice("2026-12-16-jinmin-to-duet-".length, -3);
  expect(topic('A/B: "비교"?  v1.')).toBe("A-B-비교-v1");
  expect(topic("???")).toBe("업무");
  expect(Array.from(topic("가".repeat(59) + "😀나"))).toEqual([..."가".repeat(59), "😀"]);
});

it("writes the body the spec fixes", () => {
  expect(mailText(draft)).toBe(SPEC_MAIL); // 설계 "우편 형식"의 코드 블록 그대로 + 마지막 줄바꿈 하나. "(할 말 그대로)" 자리에 draft.message
  expect(mailText({ ...draft, urgent: true })).toContain("\npriority: high\n");
});

it("moves to the next free second, across midnight too", () => {
  const at = new Date(2026, 11, 16, 23, 59, 59);
  expect(nextGroup(at, new Set())).toBe("20261216-235959");
  expect(nextGroup(at, new Set(["20261216-235959"]))).toBe("20261217-000000");
});

it("reads a group only from my own mail whose number names its receiver", () => {
  expect(groupOf({ from: "jinmin", to: "duet", taskId: "20261216-153012-duet" })).toBe("20261216-153012");
  expect(groupOf({ from: "jinmin", to: "duet", taskId: "20261216-153012-dots" })).toBeNull();
  expect(groupOf({ from: "jinmin", to: "duet", taskId: "20261216-001" })).toBeNull();
  expect(groupOf({ from: "muse", to: "duet", taskId: "20261216-153012-duet" })).toBeNull();
});

it("escapes and restores lines that start with #", () => {
  const text = "# 하나\n본문 # 그대로\n\\# 원래부터\n#태그";
  expect(escapeHeadings(text)).toBe("\\# 하나\n본문 # 그대로\n\\\\# 원래부터\n\\#태그");
  expect(unescapeHeadings(escapeHeadings(text))).toBe(text);
});
```

`mail-parse.test.ts`에 더한다. `read(draft)`는 `parseMail({ file: mailFileName(draft), archived: false, text: mailText(draft), birthtime, mtime })`다.

```ts
it.each(["A/B 비교: 무엇이?", "가".repeat(80), "# 1안"])("reads my mail back with its title: %s", (title) => {
  const mail = read({ ...draft, title })!;
  expect(mail).toMatchObject({ title, from: "jinmin", to: "duet", taskId: "20261216-153012-duet", status: "pending", parentTask: null });
  expect(approvalNeed(mail)).toBe("none");
});
it.each(["# 하나\n본문\n## 둘", "# a\n".repeat(2000).trim()])("reads my message back as written", (message) => {
  expect(section(read({ ...draft, message })!, "요청 사항")).toBe(message);
});
it("keeps the fixed sections apart when the message leaves a code block open", () => {
  const mail = read({ ...draft, message: "```\nconst a = 1;" })!;
  expect(mail.sections.map((item) => item.heading)).toEqual([
    "업무 목적", "요청 사항", "현재까지 확인한 내용", "관련 자료 및 근거 링크", "완료 조건", "결과 기록 위치", "사용자 승인 필요 여부",
  ]);
});
it("leaves the assistants' mail as it was, and reads parent_task", () => {
  // from: muse, 본문에 "# 업무 목적"과 "\# 줄": title은 파일 이름의 주제 그대로, "\#"도 그대로.
  // parent_task: "20261216-153012-duet"은 그 값, 빈 값과 null은 null.
});
```

- [ ] **Step 3: 실패를 확인한다.** Run: `npx vitest run src/shared/assistant-compose.test.ts src/main/assistants/mail-parse.test.ts`. Expected: FAIL(모듈 없음, `parentTask` 없음).

- [ ] **Step 4: `assistant-compose.ts`를 쓴다.**
  - 주제: `\ / : * ? " < > |`, 제어 문자, 공백의 연속을 `-` 하나로 바꾸고, 글자 단위(`Array.from`)로 60자에서 자른 뒤 앞뒤의 `-`와 `.`을 뗀다. 남는 것이 없으면 `업무`.
  - 파일 이름의 날짜와 `created`는 `group` 앞 8자리에서 만든다. 지금 시각을 쓰지 않는다.
  - `escapeHeadings`는 `/^\\*#/`인 줄 앞에 `\` 하나를 더하고, `unescapeHeadings`는 `/^\\+#/`인 줄에서 하나를 뺀다. 제목과 할 말 모두에 쓴다.
  - 할 말에서 `/^\s*(?:```|~~~)/`인 줄이 홀수 개면 마지막 것과 같은 울타리 한 줄을 끝에 붙인다.

- [ ] **Step 5: `mail-parse.ts`를 고친다.** `parentTask`를 읽는다(빈 값과 글자 `null`은 `null`). `from`이 `ME`일 때만 문단 본문을 `unescapeHeadings`한 **뒤** 8,000자로 자르고, "업무 목적" 본문의 첫 줄이 있으면 제목으로 쓴다.

- [ ] **Step 6: 통과를 확인한다.** Step 3의 명령과 `npm run typecheck`. Expected: PASS.

- [ ] **Step 7: 커밋.** `feat(assistants): build and read back mail written by me`

---

### Task 2: 우편함에 쓰기

**Files:**
- Create: `src/main/assistants/mailbox-writer.ts`, `src/main/assistants/mailbox-writer.test.ts`
- Modify: `src/shared/assistant-types.ts`(`AssistantSnapshot.writable`, `EMPTY_ASSISTANT_SNAPSHOT`), `src/main/assistants/mailbox-reader.ts`
- Modify(스냅샷 픽스처): `mail-fixture.ts`와 `mail-alert.test.ts`의 `ready`는 `writable: true`, `App.test.tsx`와 `AssistantsView.test.tsx`의 직접 만든 스냅샷
- Test: `src/main/assistants/mailbox-reader.test.ts`

**Interfaces:**
- Consumes: Task 1의 `nextGroup`, `groupOf`, `mailFileName`, `mailText`, `RELAY_RULES_FILE`, `SendMailInput`, `SendMailOutcome`
- Produces: `AssistantSnapshot.writable: boolean`(읽는 폴더에 규칙 문서가 있다)
- Produces:

```ts
export interface MailboxWriterOptions {
  snapshot(): AssistantSnapshot;
  refresh(): Promise<AssistantSnapshot>;
  now?(): Date;
  writeFile?(path: string, text: string): Promise<void>; // 기본은 fs.writeFile(path, text, { encoding: "utf8", flag: "wx" })
  log?(message: string): void;
}
export class MailboxWriter { constructor(options: MailboxWriterOptions); send(input: SendMailInput): Promise<SendMailOutcome> }
```

- [ ] **Step 1: 실패하는 테스트를 쓴다.** 임시 폴더 `box`와 진짜 `MailboxReader`를 쓴다. `NOW = new Date(2026, 11, 16, 15, 30, 12)`, `input = { to: ["duet", "dots"], title: "논문 초안 검토", message: "봐 주세요.", urgent: false }`.

```ts
it("puts one new mail per assistant and reads the mailbox again", async () => {
  const outcome = await writer.send(input);
  expect(outcome).toEqual({ group: "20261216-153012", results: [
    { to: "duet", file: "2026-12-16-jinmin-to-duet-논문-초안-검토.md", error: null },
    { to: "dots", file: "2026-12-16-jinmin-to-dots-논문-초안-검토.md", error: null },
  ] });
  expect(reader.snapshot().mails.map((mail) => mail.taskId).sort()).toEqual(["20261216-153012-dots", "20261216-153012-duet"]);
});
it("gives two sends in the same second their own groups", async () => {
  const [first, second] = await Promise.all([writer.send(input), writer.send(input)]);
  expect([first.group, second.group]).toEqual(["20261216-153012", "20261216-153013"]);
});
it("refuses a folder without the relay rules, and never makes one", async () => {
  // 규칙 문서 없음: rejects /비서들의 우편함이 아닌 것 같습니다/, readdir(box) 그대로.
  // 리더가 읽은 뒤 폴더가 사라짐: rejects /우편함 폴더를 열 수 없습니다/, 폴더는 여전히 없음.
  // 꺼졌거나 연결 안 됨(state !== "ready"): rejects /우편함이 연결되지 않았습니다/.
});
it.each(["", "아카이브"])("steps past a name already used in the mailbox or its archive (%s)", async (folder) => {
  // duet 이름의 남의 우편을 미리 둔다: 결과 파일은 "…-논문-초안-검토-2.md", 있던 파일은 바이트 그대로.
});
it("retries only as the same group", async () => {
  // 다음 날의 now로 send({ ...input, to: ["dots"], group: "20261216-153012" }):
  //   이름은 2026-12-16으로 시작, created: 2026-12-16, task_id는 20261216-153012-dots.
  // 같은 내용의 파일이 이미 있음: error null, 그 파일 이름, 파일 수 그대로.
  // 앞부분만 든 파일이 있음: { file: 그 이름, error: "conflict" }, 바이트 그대로, "-2"를 만들지 않음.
});
it("reports each assistant on its own and logs no names", async () => {
  // writeFile이 dots에서 Object.assign(new Error("… 논문 …"), { code: "ENOSPC" })로 실패:
  //   results의 error는 [null, "failed"], log는 한 번, "ENOSPC"와 "1"을 담고 "논문"과 ".md"는 없다.
});
```

`mailbox-reader.test.ts`: 규칙 문서가 있으면 `writable: true`, 없으면 `false`(읽기는 그대로), 이름이 NFD여도 `true`.

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run src/main/assistants`. Expected: FAIL.

- [ ] **Step 3: 리더에 `writable`을 더한다.** `list()`가 이미 받은 `readdir` 결과를 NFC로 비교한다. 추가 입출력은 없다. 클래스 설명은 "리더는 읽기만 한다. 새 우편은 `MailboxWriter`가 쓴다"로 맞춘다.

- [ ] **Step 4: `MailboxWriter`를 쓴다.**
  - `send`는 앞 전송이 끝난 뒤 시작한다(약속 하나로 줄 세움). 앞 전송이 실패해도 줄은 이어진다.
  - 폴더는 `state === "ready"`일 때의 `snapshot().folder`다. 받은 편지함을 `readdir`로 다시 읽어 규칙 문서를 확인하고, `아카이브` 목록도 읽는다(없으면 빈 목록).
  - 묶음 번호는 `input.group`이 있으면 그것, 없으면 스냅샷의 `groupOf`로 모은 번호를 피한 `nextGroup`이다.
  - 이름은 두 목록을 NFC 소문자로 비교해 빈 번호를 찾는다. `wx`가 `EEXIST`를 내면 다음 번호로 간다.
  - `input.group`이 있을 때는 `mailFileName(draft, 1)`부터 있는 이름을 차례로 읽는다. 내용이 같으면 성공, 우리 글의 앞부분이거나 같은 `task_id`가 들어 있으면 `conflict`, 남의 우편이면 다음 번호로 간다.
  - 모두 쓴 뒤 `refresh()`를 기다리고 돌려준다. 자동 재시도는 없다.

- [ ] **Step 5: 통과를 확인한다.** Step 2의 명령과 `npm run typecheck`. Expected: PASS.

- [ ] **Step 6: 커밋.** `feat(assistants): write new mail into the shared mailbox`

---

### Task 3: IPC 연결

**Files:**
- Modify: `src/main/ipc-validation.ts`, `src/main/ipc.ts:793-806`, `src/main/ipc-gateways.ts:201-206`, `src/main/runtime.ts:905-933`와 `:1297-1301`, `src/preload/index.ts:319-331`, `src/shared/api-types.ts:314-326`
- Modify(API 대역에 `send`): `src/main/ipc.test.ts`, `src/renderer/src/App.test.tsx`, `HomeDashboard.test.tsx`, `orchestra/AssistantsView.test.tsx`, `SettingsDialog.test.tsx`
- Test: `src/main/ipc.test.ts`

**Interfaces:**
- Consumes: `MailboxWriter.send`, `cleanTitle`, `cleanMessage`, `isMailGroup`, `TITLE_LIMIT`, `MESSAGE_LIMIT`
- Produces: `sendMailInput(value: unknown): SendMailInput`(`ipc-validation.ts`, 정리된 제목과 할 말을 돌려준다), `AssistantsGateway.send(input: SendMailInput): Promise<SendMailOutcome>`, `window.multiCliWork.assistants.send(input: SendMailInput): Promise<SendMailOutcome>`

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`ipc.test.ts`)

```ts
it("hands the gateway only what I wrote, cleaned", async () => {
  await handlers.get("assistants:send")!({}, { to: ["duet"], title: " 초안\n검토 ", message: "하나\r\n둘 ", urgent: true });
  expect(assistants.send).toHaveBeenCalledWith({ to: ["duet"], title: "초안 검토", message: "하나\n둘", urgent: true });
});
it.each([
  [{ from: "pickle" }], [{ folder: "C:\\x" }], [{ to: [] }], [{ to: ["duet", "duet"] }], [{ to: ["jinmin"] }],
  [{ title: " " }], [{ title: "가".repeat(81) }], [{ message: "" }], [{ message: "가".repeat(8001) }],
  [{ urgent: "yes" }], [{ group: "20261216" }],
])("refuses %j", (patch) => {
  expect(() => handlers.get("assistants:send")!({}, { ...valid, ...patch })).toThrow();
  expect(assistants.send).not.toHaveBeenCalled();
});
it("says so when there is no mailbox to write to", () => {
  expect(() => bare.handlers.get("assistants:send")!({}, valid)).toThrow(/우편함이 연결되지 않았습니다/);
});
```

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run src/main/ipc.test.ts`. Expected: FAIL.

- [ ] **Step 3: 연결한다.** `runtime.ts`에서 `MailboxWriter`를 `mailbox`의 `snapshot`, `refresh`와 `console.error("[assistants] …")` 로그로 만들고 게이트웨이의 `send`에 잇는다. `api-types.ts:314`의 "읽기만 한다"는 "읽고, `send`로 새 우편만 넣는다"로 고친다.

- [ ] **Step 4: 통과를 확인한다.** Run: `npx vitest run src/main src/renderer/src/App.test.tsx src/renderer/src/HomeDashboard.test.tsx src/renderer/src/SettingsDialog.test.tsx`와 `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: 커밋.** `feat(assistants): expose assistants:send to the window`

---

### Task 4: 답장 짝짓기, "답 옴", 알림

**Files:**
- Modify: `src/shared/assistant-attention.ts`, `src/main/assistants/mail-alert.ts`, `src/renderer/src/orchestra/orchestra-model.ts`, `ReplyBox.tsx`(답 버튼), `AssistantDetail.tsx`(`MailDetail` 푸터), `AssistantLogo.tsx`, `orchestra.css:919`(`.need-answer`는 승인과 깨우기의 강조색을 같이 쓴다)
- Test: `src/shared/assistant-attention.test.ts`, `src/main/assistants/mail-alert.test.ts`, `src/renderer/src/orchestra/orchestra-model.test.ts`, `AssistantsView.test.tsx`

**Interfaces:**
- Consumes: `ME`, `AssistantMail.parentTask`
- Produces:

```ts
export type AttentionKind = "blocked" | "approve" | "answer" | "wake" | "stale" | "next-step";
/** 내가 보낸 우편에 온 답장, 최근 것부터. 보관된 답장도 답이다. 내가 보낸 우편이 아니면 빈 목록이다. */
export function answersTo(mail: AssistantMail, mails: readonly AssistantMail[]): AssistantMail[];
/** 목록 전체의 판정. 답장이 온 우편은 wake와 stale에서 뺀다. 큐와 알림이 이것을 쓴다. */
export function attentionItems(mails: readonly AssistantMail[], now: number): MailAttention[];
```

`attentionFor(mail, now)`의 시그니처는 그대로다. `ATTENTION_REASON.answer = "답이 왔습니다"`, 순서는 approve 0, blocked 0, answer 1, wake 2, stale 3, next-step 4.

- [ ] **Step 1: 실패하는 테스트를 쓴다.** `sent`는 `{ from: "jinmin", to: "duet", taskId: "20261216-153012-duet", status: "pending" }`, `reply`는 `{ from: "duet", to: "jinmin", parentTask: "20261216-153012-duet", status: "completed" }`다.

```ts
it("pairs a reply by all three fields", () => {
  expect(answersTo(sent, [sent, reply])).toEqual([reply]);
  expect(answersTo(sent, [{ ...reply, from: "dots" }, { ...reply, to: "muse" }, { ...reply, parentTask: "20261216-153013-duet" }])).toEqual([]);
  expect(answersTo({ ...sent, from: "muse" }, [reply])).toEqual([]); // 비서끼리의 겹친 번호
});
it("calls mail to me an answer unless it needs a decision first", () => {
  expect(kindOf(reply)).toBe("answer");
  expect(kindOf({ ...reply, status: "pending", parentTask: null })).toBe("answer"); // 짝이 없어도 보인다
  expect(kindOf({ ...reply, status: "blocked" })).toBe("blocked");
  expect(kindOf({ ...reply, status: "review" })).toBe("approve");
  expect(kindOf({ ...reply, sections: needsApproval })).toBe("next-step");
  expect(kindOf({ ...reply, status: "archived" })).toBeNull();
  expect(kindOf({ ...reply, archived: true })).toBeNull(); // 보관 폴더의 completed
});
it("stops asking me to wake or chase a mail that has its answer", () => {
  expect(attentionItems([sent], now).map((item) => item.kind)).toEqual(["wake"]);
  expect(attentionItems([sent, reply], now).map((item) => item.mail)).toEqual([reply]);
});
it.each(["replied", "seen"] as const)("drops an answer for good once %s, until the mail changes", (how) => {
  const handled = { [reply.file]: { stamp: mailStamp(reply), at: twoDaysAgo, how } };
  expect(attentionQueue([reply], handled, now)).toEqual({ waiting: [], answered: [] });
  expect(attentionQueue([{ ...reply, updatedAt: later }], handled, now).waiting).toHaveLength(1);
});
it("orders approval, answer, wake", () => { /* waiting의 kind가 ["approve", "answer", "wake"] */ });
```

`mail-alert.test.ts`: 새 답장은 `{ title: "Claude Duet, 답이 왔습니다", body: 제목 }`으로 알린다. `next-step`으로 분류된 답장도 알린다. `from: jinmin`의 `wake`는 알리지 않고 `blocked`와 `approve`는 알린다. 비서끼리의 `wake`는 지금처럼 알린다.

`orchestra-model.test.ts`: `personLabel("jinmin")`은 "나". `from: jinmin` 우편은 듀엣의 `unread`를 올리고 선의 `traffic`은 그대로 둔다. 답장이 오면 `pending`과 `in_progress`인 원래 우편은 `unread`, `working`, `held`와 편지에서 빠진다.

`AssistantsView.test.tsx`: 답장 상세에 "이어서"와 "여기까지"가 있고 입력칸은 비어 있다. "여기까지"를 골라 복사하면 "답을 복사했습니다"가 보이고 "하루가 지나도 그대로면"은 보이지 않으며, 닫은 뒤 "내가 볼 것"에 없다.

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run src/shared src/main/assistants src/renderer/src/orchestra`. Expected: FAIL.

- [ ] **Step 3: 판정을 고친다.** `to`가 `ME`이고 보관되지 않은 우편은 지금 판정이 `blocked`, `approve`, `next-step`이면 그대로, 아니면 `answer`다. `mail-alert.ts`의 조건은 `(ALERT_KINDS에 든 이유 또는 to가 ME) 그리고 (wake이면서 from이 ME)가 아님`이다. `buildStage`는 `answersTo`로 답이 온 우편을 건너뛴다.

- [ ] **Step 4: 답 버튼과 푸터를 고친다.** `ANSWERS.answer`는 `이어서`("답을 확인했습니다. 이어서 부탁합니다: ")와 `여기까지`("답을 확인했습니다. 여기서 마무리해 주세요."). `PREFILLED`에는 넣지 않는다. `to`가 `ME`인 우편은 큐의 `answered`에 남지 않으므로, `MailDetail`이 복사한 사실을 자기 상태로 들고 `COPIED_NOTE`, [다음 것 보기], [다시 올리기]를 보인다. `AssistantLogo`는 `ME`를 "나"로 그린다.

- [ ] **Step 5: 통과를 확인한다.** Step 2의 명령과 `npm run typecheck`. Expected: PASS.

- [ ] **Step 6: 커밋.** `feat(assistants): pair replies to my mail and surface them`

---

### Task 5: 우편 쓰기 화면

**Files:**
- Create: `src/renderer/src/orchestra/compose-store.ts`, `ComposeMail.tsx`, `ComposeMail.test.tsx`
- Modify: `src/renderer/src/orchestra/AssistantsView.tsx`, `orchestra.css`

**Interfaces:**
- Consumes: `assistants.send`, `COMPOSE_ORDER`, `TITLE_LIMIT`, `MESSAGE_LIMIT`, `cleanTitle`, `cleanMessage`, `AssistantSnapshot.writable`, `Panel`
- Produces:

```ts
export interface ComposeDraft { to: AssistantId[]; title: string; message: string; urgent: boolean }
export interface ComposeState {
  draft: ComposeDraft;
  sending: boolean;
  /** 일부만 실패한 묶음. 무엇이든 바꾸면 null이 되어 새 묶음으로 나간다. */
  retry: { group: string; done: AssistantId[]; failed: SendMailResult[] } | null;
  /** 요청 전체가 안 된 이유. */
  error: string | null;
  /** 보낸 일에서 펼친 묶음과, 방금 넣어 안내를 보일 묶음. */
  openGroup: string | null;
  justSent: string | null;
}
export function useCompose(): ComposeState;
export function editDraft(patch: Partial<ComposeDraft>): void;   // 전송 중에는 아무 일도 하지 않는다
export function sendDraft(): Promise<boolean>;                   // 모두 들어갔으면 true
export function toggleGroup(group: string): void;                // justSent도 지운다
export function resetCompose(): void;                            // 테스트용
export function ComposeMail(props: { writable: boolean; onSent(): void; onClose(): void }): JSX.Element;
```

- [ ] **Step 1: 실패하는 테스트를 쓴다** (`ComposeMail.test.tsx`, `AssistantsView`를 띄워 확인한다)

```ts
it("turns the button on only with a receiver, a title and a message", () => { /* 처음 체크 0개, 순서 Claude Duet, GPT DOTS, Meta Muse, 피클. 셋을 채우면 켜지고 하나씩 비우면 꺼진다. 공백만 있는 제목도 꺼짐 */ });
it("keeps what I was writing when the panel closes or a mail opens", () => { /* 닫기, 우편 열기, unmount 뒤 다시 열어도 같은 값 */ });
it("clears and closes when everything went in, without opening 내가 볼 것", async () => {
  // send → 모두 성공. 패널 닫힘, 다시 열면 빈 칸, "내가 볼 것" 패널 없음(waiting이 있어도).
});
it("keeps only the failed assistant checked and sends it again as the same group", async () => {
  // 결과 [duet ok, dots failed] → duet은 "넣음"과 disabled, dots만 체크, 글 유지.
  // 그대로 다시 누르면 send({ to: ["dots"], …, group: "20261216-153012" }).
});
it.each(["title", "message", "urgent", "to"])("starts a new group once I change %s", async (field) => { /* 잠금 풀림, send 인자에 group 없음 */ });
it("names the file it would not touch", async () => { /* conflict → "쓰다가 끊긴 파일이 있어 넣지 않았습니다: <파일 이름>" */ });
it("sends once even if pressed twice, and keeps the result when the panel was closed meanwhile", async () => {
  // 풀리지 않은 send 약속을 두고 submit 두 번 → send 1회. 닫은 뒤 일부 실패로 끝내고 다시 열면 실패한 비서가 보인다.
});
it("turns 우편 쓰기 off and says why", () => {
  // 연결 안 됨: disabled, title "우편함을 연결하면 쓸 수 있습니다".
  // ready인데 writable false: disabled, title "비서들의 우편함이 아닌 것 같습니다".
});
it("shows the request's own error and keeps the text", async () => { /* send reject → role="alert"에 한국어 이유, 글 그대로 */ });
```

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run src/renderer/src/orchestra/ComposeMail.test.tsx`. Expected: FAIL.

- [ ] **Step 3: 저장소를 쓴다.** `use-attention.ts`처럼 모듈 변수와 `useSyncExternalStore`로 둔다. localStorage에는 남기지 않는다(앱을 끄면 사라진다). 모두 성공하면 `draft`를 비우고 `openGroup = justSent = group`으로 둔다.

- [ ] **Step 4: 패널과 연결을 쓴다.**
  - `Panel title="우편 쓰기"`. 받는 비서는 이름과 축을 함께 보이는 체크, 제목은 `maxLength=80` 한 줄, 할 말은 `maxLength=8000`, 급함 체크, 안내문 "결제, 예약 확정, 외부 발송 승인은 대화창에서 직접 하세요.", [우편 넣기]. 전송 중에는 칸을 모두 잠근다. 입력칸의 Esc는 `ReplyBox`처럼 패널을 닫지 않는다.
  - `AssistantsView`: 도구 줄 맨 앞에 [우편 쓰기](`aria-pressed`). `composing` 상태를 더한다. 열 때 `selected`와 `openFile`을 비우고, 우편, 비서, "내가 볼 것", 다시 보기를 열면 닫는다. `dockOpen`, `queueOpen`, `panel`, `stepBack`, `closeDock`에 함께 넣는다. `onSent`는 `composing`을 끄고 `queueChoice`를 `false`로 둔다.
  - 연결 안내의 "뷰어로 공유"를 "편집자로 공유"로 바꾼다.

- [ ] **Step 5: 통과를 확인한다.** Run: `npx vitest run src/renderer/src`와 `npm run typecheck`. Expected: PASS(계약 테스트 포함).

- [ ] **Step 6: 커밋.** `feat(assistants): compose one mail for several assistants`

---

### Task 6: 보낸 일 화면

**Files:**
- Create: `src/renderer/src/orchestra/sent-model.ts`, `sent-model.test.ts`, `SentMail.tsx`, `SentMail.test.tsx`, `copy-and-open.ts`
- Modify: `AssistantsView.tsx`(`orchestra-lists`의 "오간 일감" 옆), `ReplyBox.tsx`(`copyAndOpen` 사용), `orchestra.css`

**Interfaces:**
- Consumes: `groupOf`, `COMPOSE_ORDER`, `answersTo`, `STATUS_LABEL`, `markMail`, `replyDraft`, `useCompose`, `toggleGroup`
- Produces:

```ts
export interface SentItem { assistant: AssistantId; mail: AssistantMail; replies: AssistantMail[] }
export interface SentGroup { group: string; title: string; when: string; items: SentItem[] } // when: "12월 16일 15:30"
export function sentGroups(mails: readonly AssistantMail[], limit?: number): SentGroup[];    // 최근 묶음부터, 기본 8개
export function sentState(item: SentItem): string;
export function copyAndOpen(mail: AssistantMail, text: string, link: string | null): Promise<void>;
export function SentMail(props: { mails: readonly AssistantMail[]; links: AssistantReplyLinks; now: number; empty: string; onOpenMail(mail: AssistantMail): void }): JSX.Element;
```

- [ ] **Step 1: 실패하는 테스트를 쓴다.**

```ts
it("groups one send, newest first, in the compose order", () => {
  // 09:00 묶음(pickle)과 15:30:12 묶음(muse, duet) → ["20261216-153012", "20261216-090000"], 첫 묶음의 칸 ["duet", "muse"], when "12월 16일 15:30".
  // 묶음 9개면 8개. task_id 형식이 다른 from: jinmin 우편은 넣지 않는다.
});
it("says 답 옴 whatever the original status is", () => {
  expect(sentState({ ...item, replies: [reply] })).toBe("답 옴");
  expect(["pending", "in_progress", "blocked", "review", "completed", "archived"].map(stateOf))
    .toEqual(["대기", "진행 중", "막힘", "승인 필요", "끝남", "보관됨"]);
});
```

`SentMail.test.tsx`:

```ts
it("opens the group I just sent and shows each assistant side by side", () => { /* openGroup인 묶음만 펼침, 안내 "우편함 폴더에 넣었습니다. Drive 동기화 뒤 비서가 읽을 수 있습니다.". 다른 묶음은 접힌 줄에 제목, 시각, 비서별 상태 */ });
it("copies the pointer only, opens the chat and marks it as told", async () => {
  // 듀엣 칸 [문구 복사하고 열기] → clipboard는 replyDraft(mail, "우편함의 이 우편을 읽고 진행해 주세요."), 할 말은 들어 있지 않음,
  // openExternal("https://claude.ai/duet"), "내가 볼 것"에서는 "답하고 기다리는 것"으로 옮겨 감.
  // 주소가 없는 피클은 [문구 복사], openExternal 없음. 복사가 실패하면 이유를 보이고 표시하지 않음.
});
it("tells who reads on their own", () => { /* duet "깨워야 읽습니다", 나머지 "정해진 때 스스로 읽습니다" */ });
it("shows every reply as plain text, newest first, without the copy button", () => { /* "<b>굵게</b>"가 글자 그대로. 답장을 누르면 onOpenMail(reply) */ });
```

- [ ] **Step 2: 실패를 확인한다.** Run: `npx vitest run src/renderer/src/orchestra`. Expected: FAIL.

- [ ] **Step 3: 구현한다.** `when`은 묶음 번호의 숫자에서 바로 만든다. 묶음 줄은 `aria-expanded`가 있는 버튼이고, 칸은 `grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr))`로 좁으면 세로로 쌓인다. 답장 본문은 `MailDetail`이 문단을 그리는 방식(일반 텍스트, `pre-wrap`)을 같이 쓴다. `copyAndOpen`은 `ReplyBox.send`의 복사와 열기 두 줄을 옮긴 것이다. 비어 있을 때의 문구는 연결됐으면 "아직 보낸 일이 없습니다.", 아니면 기존 `disconnected` 문구다.

- [ ] **Step 4: 통과를 확인한다.** Run: `npx vitest run src/renderer/src`와 `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: 커밋.** `feat(assistants): show replies to one send side by side`

---

### Task 7: e2e와 설명 맞추기

**Files:**
- Modify: `e2e/assistant-mailbox.spec.ts`, `src/renderer/src/system-map/system-map-model.ts:117`, `system-map-model.test.ts:42-44`
- Modify(문구): `src/shared/assistant-types.ts:3-4`, `src/shared/settings-types.ts:60`, `src/renderer/src/SettingsDialog.tsx:1515`("(읽기만 함)" 삭제), `orchestra/use-attention.ts:12`, `orchestra/ReplyBox.tsx`의 컴포넌트 설명, `README.md:161`, `docs/development.md:58`, `docs/superpowers/specs/2026-12-14-assistant-orchestra-design.md:20,133,142`

**Interfaces:**
- Consumes: Task 2~6의 화면과 파일 형식. Produces: 없음.

- [ ] **Step 1: 지도 테스트를 바꾼다.** 이 앱도 우편함에 쓰므로 `mcw → 비서 우편함`은 `access: "write", reads: true`다. 쓰기 5개, 읽기만 0개로 고치고 실패를 확인한 뒤 `system-map-model.ts`를 고친다. Run: `npx vitest run src/renderer/src/system-map`. Expected: PASS.

- [ ] **Step 2: e2e를 더한다.** 가짜 우편함에 `_릴레이 규칙.md`를 먼저 둔다. 시작할 때 모든 파일의 바이트를 기억한다.
  1. [우편 쓰기]에서 Claude Duet과 GPT DOTS를 고르고 제목 "두 비서에게", 할 말 "# 첫 줄\n둘째 줄"을 넣는다.
  2. 폴더에 `-jinmin-to-duet-두-비서에게.md`와 `-jinmin-to-dots-두-비서에게.md`가 하나씩 생기고, 본문에 `\# 첫 줄`이 있다.
  3. "보낸 일"에서 묶음이 펼쳐져 있고 두 칸 모두 "대기"다. 듀엣 칸 [문구 복사하고 열기] 뒤 클립보드에 파일 이름이 있고 "둘째 줄"은 없다.
  4. 듀엣 파일의 `task_id`를 읽어 `parent_task`에 적은 `duet-to-jinmin` 답장을 테스트가 만들고 `refresh()`한다. 듀엣 칸은 "답 옴"과 답장 본문, 닷츠 칸은 "대기", "내가 볼 것"에는 "Claude Duet, 답이 왔습니다"가 보인다.
  5. 마지막 검사를 "처음 있던 파일과 테스트가 쓴 파일은 바이트 그대로, 늘어난 것은 내가 넣은 두 통뿐"으로 바꾼다. 지도 폴더 검사는 그대로 둔다.

- [ ] **Step 3: e2e를 돌린다.** Run: `npm run build`, 이어서 `npx playwright test e2e/assistant-mailbox.spec.ts`. Expected: 1 passed.

- [ ] **Step 4: 설명을 맞춘다.**
  - `README.md:161`의 마지막 부분: "대화창에 보내는 것은 직접 한다. **우편 쓰기**로 여러 비서에게 우편을 한 번에 넣고, 답은 **보낸 일**에 비서별로 나란히 보인다. 앱은 새 우편을 만들기만 하고 있는 우편은 고치지 않는다."
  - `docs/development.md:58`: "우편함에는 [우편 넣기]를 누를 때 새 파일만 만들고, 지도 폴더는 읽기만 한다. 쓰기를 시험하려면 가짜 우편함에 `_릴레이 규칙.md`를 둔다."
  - 앞 설계 133행: "우편함에는 새 우편을 만드는 것만 한다. 있는 우편의 `status`도 바꾸지 않는다([우편 쓰기 설계](2026-12-16-assistant-mail-compose-design.md))." 20행에는 "대화창에"를 넣고, 142행은 "기존 파일이 그대로인지 본다"로 고친다.
  - 주석: "비서들은 우편함의 `jinmin` 우편을 내 업무 지시로 본다. 승인은 대화창에서만 하므로 답은 복사해 내가 보낸다"는 뜻으로 맞춘다.
  - 남은 곳을 찾는다. Run: `git grep -nE "읽기만 (하|한|함)|아무것도 쓰지 않" -- src e2e README.md docs/development.md`. 우편함을 가리키는 줄이 없어야 한다(리더 자체의 설명은 남는다).

- [ ] **Step 5: 커밋.** `docs(assistants): describe writing mail, and cover it end to end`

---

### Task 8: 전체 검증

**Files:** 없음(결과만 기록).

- [ ] **Step 1:** `npm test`, `npm run build`, `npm run test:e2e:smoke`, `npx playwright test e2e/assistant-mailbox.spec.ts`. Expected: Task 1 Step 1의 처음 결과보다 늘어난 실패 0개.
- [ ] **Step 2:** 가짜 우편함으로 개발 앱을 띄워 넓은 폭(1280)과 좁은 폭(820 미만), 밝은 테마와 어두운 테마에서 "우편 쓰기"와 "보낸 일"을 화면으로 확인한다. 넘치는 글자, 겹침, 세로로 쌓이는지를 본다.
- [ ] **Step 3: 실물(넣기 전에 사용자 확인).** 실제 우편함에 듀엣 앞 시험 우편 한 통을 화면에서 넣고 적는다: 미국 계정에서 보이는지와 걸린 시간, 듀엣이 읽고 `parent_task`를 채워 답하는지, 원래 우편의 `status`를 바꿀 수 있는지. `status`를 못 바꿔도 답장으로 "답 옴"이 보이면 통과다.
- [ ] **Step 4:** 설계 문서의 상태 줄에 구현 결과와 확인하지 못한 것을 적는다.
