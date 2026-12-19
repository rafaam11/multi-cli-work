# 폰 카드 선택형 질문·계획 승인 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 폰이 선택형 질문(AskUserQuestion)과 계획 승인(ExitPlanMode)의 내용을 받고, 고른 답을 보내면 PC가 그 답대로 Claude 창에 키를 넣는다.

**Architecture:** 상태 훅이 PermissionRequest의 질문 구조와 계획 본문을 상태 파일에 더 적고, `PendingRequests`가 요청 종류(permission·question·plan)를 갖는다. 폰은 `answer`에 `action: "choose"`(질문별 답) 또는 `action: "plan"`(1·2·3)을 보내고, 허브가 검사한 뒤 순수 함수(`dialog-keys.ts`)가 만든 키를 300ms 간격으로 쓴다.

**Tech Stack:** TypeScript(Electron main), vitest, PowerShell·Python 훅(문자열로 내장).

**Spec:** `docs/superpowers/specs/2026-12-19-phone-choice-cards-design.md`

## Global Constraints

- `REMOTE_PROTOCOL_VERSION`은 1 그대로. `RemotePending.kind`가 없으면 permission이다(v1.81.0 호환). 필드·값만 더한다.
- 상한: 질문 4개, 선택지 4개, 질문 300자, 머리말 60자, 선택지 120자, 설명 300자, 계획 12,000자. 길이는 UTF-16 코드 단위, 서로게이트 쌍을 쪼개지 않는다.
- 글(직접 입력·고칠 점)은 한 줄: `[\x00-\x1f\x7f]`가 있으면 메시지를 거절한다. 길이 1~4,000.
- 키 규칙(실기 확인): 하나 고르기 k → `"k"` / 직접 입력 → `"N+1"`, 글, `"\r"` / 여러 개 고르기 → 각 번호, `"\x1b[B"`×(N+1), `"\r"` / 질문이 둘 이상이면 끝에 `"\r"` / 계획 1·2 → `"1"`·`"2"`, 3 → `"3"`, 글, `"\r"`. 쓰기 사이 300ms.
- 카드 답은 Claude 세션만. PowerShell 훅은 ASCII만.
- 이 작업은 `src/main/runtime.ts`를 고치지 않는다(기존 `pending`·`settle` 게이트웨이를 그대로 쓴다).
- 테스트: `npx vitest run <파일> --pool=threads`. 커밋은 로컬 main, 커밋 전 팀 보드 확인, 푸시 없음.

## Review Focus

1. **PowerShell `ConvertTo-Json`의 깊이와 한 개짜리 배열** → 질문 1개·선택지 2개도 배열 모양 그대로 상태 파일에 남는다. (Task 2)
2. **질문·선택지가 상한을 넘거나 계획이 12,000자를 넘음** → 잘림 표시가 붙고 카드로 답할 수 없다. (Task 2, 3)
3. **글에 줄바꿈·제어 문자** → 메시지 거절, 키는 안 들어간다. (Task 1)
4. **키를 넣다 중간에 실패** → "failed"이고 같은 대기에 다시 넣지 않는다. 첫 키부터 실패하면 다시 넣을 수 있다. (Task 4)
5. **카드가 본 창 종류와 답 종류가 다름**(질문 카드에 plan 답 등) → 키를 넣지 않는다. (Task 4)

---

### Task 1: 프로토콜

**Files:** Modify `src/shared/remote-types.ts` · Test `src/shared/remote-types.test.ts`

**Interfaces — Produces:**
```ts
export const REMOTE_QUESTION_LIMITS = { questions: 4, options: 4, question: 300, header: 60, label: 120, description: 300 } as const;
export const REMOTE_PLAN_MAX = 12_000;
export interface RemoteQuestion { question: string; header: string; multiSelect: boolean; options: Array<{ label: string; description: string }> }
export type RemoteChoice = { picks: number[] } | { text: string };
// RemotePending += kind?: "permission" | "question" | "plan"; questions?: RemoteQuestion[]; plan?: string
// RemoteAnswerAction += "choose" | "plan"
// answer message += choices?: RemoteChoice[]; choice?: 1 | 2 | 3
/** 상한 안의 질문 구조면 그대로, 아니면 null. 훅 출력과 상태 파일 검사가 함께 쓴다. */
export function parseRemoteQuestions(value: unknown): RemoteQuestion[] | null;
```

- [ ] **Step 1: 실패하는 테스트** — `describe("choice and plan answers")`:
  - `{action:"choose", pendingId:1, choices:[{picks:[2]},{text:"teal"}]}` 파싱됨. `{action:"plan", pendingId:1, choice:3, text:"짧게"}`, `{action:"plan", pendingId:1, choice:1}` 파싱됨.
  - 거절: choose에 pendingId 없음 / choices 빈 배열 / 5개 / picks `[0]`·`[5]`·`[1,1]`·`[]` / picks와 text 둘 다 / text `"a\nb"` / plan choice 4 / plan 3에 text 없음 / plan 1에 text 있음 / choose에 choice 있음.
  - `parseRemoteQuestions`: 정상 1개짜리 통과, 질문 5개·선택지 5개·라벨 121자·`multiSelect` 문자열이면 null.
- [ ] **Step 2:** 실행 → FAIL.
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** 실행 → PASS, `npx tsc --noEmit -p tsconfig.node.json --composite false` 통과.
- [ ] **Step 5:** 커밋 `feat(remote): add choice and plan answers to the protocol`.

---

### Task 2: 훅이 질문과 계획을 남긴다

**Files:** Modify `src/main/providers/claude-integration.ts`(두 훅), `src/main/providers/provider-status.ts` · Test 같은 이름의 `.test.ts`

**Interfaces:** Consumes `parseRemoteQuestions`, `REMOTE_PLAN_MAX`, `REMOTE_QUESTION_LIMITS`. Produces `ProviderStatusEvent.pendingQuestions?: RemoteQuestion[]`, `ProviderStatusEvent.pendingPlan?: string` (`pendingTruncated` 재사용).

- 훅: PermissionRequest의 `tool_name`이 AskUserQuestion이면 `pendingQuestions`, ExitPlanMode면 `pendingPlan`. 문자열은 요약과 같은 빈칸 바꾸기 후 상한으로 자른다. 질문·선택지 수가 상한을 넘으면 앞부분만 적고 `pendingTruncated: true`. 계획은 `\r\n`→`\n`, `\n`·`\t`는 두고 나머지 숨김 문자는 빈칸, 12,000자를 넘으면 자르고 `pendingTruncated: true`. 상태 파일 쓰기의 `ConvertTo-Json -Compress`에 `-Depth 6`을 준다. 구조가 깨졌으면(질문이 배열이 아님 등) 필드를 넣지 않는다.
- 파서: `pendingQuestions`는 `parseRemoteQuestions`가 null이면 버린다. `pendingPlan`은 1~12,000자이고 `[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\p{Cf}]`가 없을 때만 둔다.

- [ ] **Step 1: 실패하는 테스트** — `claude-integration.test.ts`의 `statusOf` 도우미로:
  - 질문 1개(선택지 2개, `multiSelect:false`) → `pendingQuestions`가 `[{question, header, multiSelect:false, options:[{label,description},{label,description}]}]`(배열 모양 그대로).
  - 질문 5개 → 4개만, `pendingTruncated:true`. 라벨 130자 → 120자.
  - 계획 `"# 제목\r\n\n본문\u202e"` → `"# 제목\n\n본문 "`. 12,001자 → 12,000자와 `pendingTruncated:true`.
  - `provider-status.test.ts`: 깨진 `pendingQuestions`·숨김 문자가 든 `pendingPlan`은 필드만 빠지고 상태는 남는다.
- [ ] **Step 2:** 실행 → FAIL.
- [ ] **Step 3:** 구현(두 훅, 파서). Python 훅도 같은 결과를 내는지 스크래치패드에서 같은 입력으로 돌려 본다.
- [ ] **Step 4:** 실행 → PASS(PowerShell 훅 ASCII 검사 포함).
- [ ] **Step 5:** 커밋 `feat(hooks): record the questions and the plan a dialog asks about`.

---

### Task 3: 요청 종류와 키 만들기

**Files:** Modify `src/main/remote/pending-requests.ts` · Create `src/main/remote/dialog-keys.ts` · Test 각 `.test.ts`

**Interfaces — Produces:**
```ts
// pending-requests: get()이 kind를 늘 싣는다. AskUserQuestion → "question"(questions 포함), ExitPlanMode → "plan"(plan 포함), 그 밖 → "permission".
// question·plan의 answerable = kind가 "claude" && 내용이 있음 && 잘리지 않음.
export const DIALOG_KEY_GAP_MS = 300;
export function questionKeys(questions: RemoteQuestion[], choices: RemoteChoice[]): string[] | null;
export function planKeys(choice: 1 | 2 | 3, text: string | undefined): string[] | null;
```

- [ ] **Step 1: 실패하는 테스트**
  - `questionKeys(하나 고르기 3지선다, [{picks:[2]}])` → `["2"]`. `[{text:"purple"}]` → `["4","purple","\r"]`.
  - 여러 개 고르기 3지선다 `[{picks:[1,3]}]` → `["1","3","\x1b[B","\x1b[B","\x1b[B","\x1b[B","\r"]`.
  - 2문항(여러 개 2지 + 하나 2지) `[{picks:[2]},{picks:[1]}]` → `["2","\x1b[B","\x1b[B","\x1b[B","\r","1","\r"]`. 2문항 하나 고르기 `[{text:"teal"},{picks:[2]}]` → `["3","teal","\r","2","\r"]`.
  - null: 답 수가 다름, 하나 고르기에 picks 2개, 범위 밖, 여러 개 고르기에 text.
  - `planKeys(1)` → `["1"]`, `planKeys(3,"짧게")` → `["3","짧게","\r"]`, `planKeys(3)`·`planKeys(2,"x")` → null.
  - `PendingRequests`: AskUserQuestion 요청 → `{kind:"question", questions, answerable:true}`, 잘린 것 → `answerable:false`. ExitPlanMode → `{kind:"plan", plan, answerable:true}`, Codex 세션이면 false. Bash 요청은 `kind:"permission"`.
- [ ] **Step 2:** 실행 → FAIL. **Step 3:** 구현. **Step 4:** PASS.
- [ ] **Step 5:** 커밋 `feat(remote): know a dialog's kind and turn a card's choice into keys`.

---

### Task 4: 허브가 고른 답을 넣는다

**Files:** Modify `src/main/remote/remote-session-hub.ts` · Test `src/main/remote/remote-session-hub.test.ts`

**Interfaces:** Consumes Task 1~3. 새 게이트웨이·옵션 없음(`options.answers.sleep`으로 간격을 쉰다).

`answer()`의 판단(ordered 안): 승인 대기 상태, 같은 세대, 아직 답 안 한 대기, `pending.id === pendingId`. 답 종류가 창과 다르면(choose↔question, plan↔plan) `unsupported`, `answerable`이 아니면 `unsupported`, 키 함수가 null이면 `unsupported`(message "답이 질문과 맞지 않습니다"). 통과하면 대기를 답한 것으로 표시하고 키를 넘긴다. 쓰기(ordered 밖): 키마다 쓰고 사이에 300ms. 첫 쓰기 실패 → 표시를 풀고 `failed`. 그 뒤 실패 → 표시를 두고 `failed`(message에 "일부만 들어갔을 수 있습니다"). 다 쓰면 `settle(sessionId, "working")`, `sent`.

- [ ] **Step 1: 실패하는 테스트** (`card answers`의 `answering` 도우미를 질문·계획 요청으로):
  - 하나 고르기 → writes `["2"]`, settle working, sent.
  - 2문항(여러 개 + 직접 입력) → writes가 `questionKeys` 결과와 같다.
  - 계획 3 + 글 → `["3","짧게","\r"]`. 계획 2 → `["2"]`.
  - pendingId 다름 → stale, 질문 카드에 plan 답 → unsupported, 답 수 틀림 → unsupported, 잘린 질문 → unsupported.
  - 두 번째 쓰기 실패 → failed, 같은 대기에 새 요청 번호로 다시 → stale. 첫 쓰기 실패 → failed, 다시 → sent.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS, node 타입 검사 통과.
- [ ] **Step 5:** 커밋 `feat(remote): answer a question or a plan from a card`.

---

### Task 5: 끝까지 확인과 문서

- [ ] **Step 1:** 깨끗한 HEAD 사본(`git archive` + node_modules 정션)에서 `npm run typecheck`, `npm run build`, `npx vitest run --pool=threads --maxWorkers=2`, `npx playwright test e2e/remote-turns.spec.ts e2e/mobile.spec.ts` → 모두 통과.
- [ ] **Step 2: 실기**(MCW 격리 인스턴스 + 실제 Claude, 스크래치패드 스크립트): 하나 고르기 질문 → choose → Claude의 답에 고른 라벨. 2문항(여러 개 + 직접 입력) → 답이 맞음. Shift+Tab으로 계획 모드 → 계획 3 + 고칠 점 → 다시 계획 승인(요청 번호 증가) → 계획 2 → 진행. 실기가 만든 `~/.claude/plans/` 파일은 지운다.
- [ ] **Step 3:** 설계 문서 상태 줄에 "구현됨"을 더하고 커밋 `docs: note choice cards are in`.
