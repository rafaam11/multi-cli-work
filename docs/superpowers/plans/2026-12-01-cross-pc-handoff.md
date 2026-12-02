# PC 간 이어받기 P2 (Drive 발행 + 세션 등록부) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 각 PC가 자기 세션 기록을 Google Drive의 자기 폴더에 발행하고, 다른 PC 기록을 홈 카드·상세 창·인계문 복사로 보여 준다.

**Architecture:** `src/main/handoff/`에 저장소(`DriveStore`), 순수 변환(`buildPcSnapshot`), 쓰기 시점(`DrivePublisher`), 읽기 폴링(`CrossPcReader`)을 따로 둡니다. `CrossPcService`가 기준 경로·hostId·상태·재탐지를 묶어 IPC 창구가 되고, P1 `HandoffService`의 `onChange`가 발행을 깨웁니다. 렌더러는 순수 모델 `cross-pc-model.ts` 위에 홈 카드와 상세 창을 그리고, 인계문 조립 `shared/handoff-prompt.ts`는 P3가 그대로 쓰는 순수 함수입니다.

**Tech Stack:** Electron 43, electron-vite, React 18, TypeScript 5.7, vitest 3.2(jsdom 기본, setup `src/renderer/src/test/setup.ts`), Playwright `_electron`.

**Spec:** `docs/superpowers/specs/2026-12-01-cross-pc-handoff-design.md`

계획과 spec이 어긋나면 spec이 정본입니다. "(제 판단)"은 spec에 없어서 계획에서 정한 것입니다.

## Global Constraints

- 모든 명령 앞에 상속 env를 지웁니다: `cd /d/dev/multi-cli-work && for v in $(compgen -e | grep '^MULTI_CLI_WORK_'); do unset "$v"; done; <cmd>`. 아래 "실행:"에는 이 접두를 생략해 적습니다.
- 커밋 메시지는 영어, 끝 줄 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. `--amend` 금지. 브랜치 커밋 허락은 실행 방식을 고를 때 받고, push·merge·태그는 따로 지시가 있어야 합니다.
- Drive 형식은 고정입니다: `<base>\pcs\<hostId>\pc.json`, `<base>\pcs\<hostId>\handoffs\<sessionId>.json`, format `multi-cli-work-pc`·`multi-cli-work-handoff`, `version: 1`, id `/^[A-Za-z0-9-]{1,64}$/`. 이름·배치·CSS·해시 방법·타이머 주입은 바꿔도 됩니다(spec §8).
- dev·e2e(`!app.isPackaged` 또는 `MULTI_CLI_WORK_USER_DATA` 있음)는 Drive를 건드리지 않습니다. `MULTI_CLI_WORK_HANDOFF_DIR`가 있으면 그 경로가 `<base>`입니다.
- 자기 폴더 밖에 쓰거나 지우는 함수는 만들지 않습니다. 다른 PC 파일은 읽기만 합니다(mtime 불변).
- 어떤 Drive·git 실패도 앱으로 throw하지 않습니다. 상태와 로그에만 남깁니다.
- UI: 테마 토큰만, 글자 11px 이상, `transition: all` 금지. 사용자 문구는 spec §4.6의 문장을 그대로 씁니다.

## Review Focus

1. 발행을 껐다 켜면 `pc.json`이 다시 `online:true`로 써진다(꺼짐으로 남지 않음) — Task 4 테스트.
2. Drive가 잠깐 빠져 `pcs` 읽기가 실패해도 홈 카드 목록은 그대로이고 변경 이벤트도 나가지 않는다 — Task 5 테스트.
3. 다른 PC 시계가 앞서 `writtenAt`·`lastActivityAt`이 미래여도 "켜져 있음"·"방금 전"으로 보인다 — Task 12 테스트.
4. 같은 프로젝트가 대소문자·구분자만 다른 경로(`D:\Dev\x`, `d:/dev/x`)로 와도 한 묶음이 된다 — Task 12 테스트.
5. 클립보드 쓰기가 실패하면 "복사하지 못했습니다"를 보이고 상세 창은 열린 채로 둔다 — Task 13 테스트.

## 파일 구조

| 파일 | 책임 | Task |
|---|---|---|
| `src/shared/cross-pc-types.ts` (새) | Drive 형식 타입·상수, IPC 결과 타입 | 1 |
| `src/shared/text-cut.ts` (새) | 서로게이트 안전 자르기 | 1 |
| `src/main/handoff/atomic-write.ts`, `stable-hash.ts` (새) | tmp→rename(재시도 선택), 키 정렬 해시 | 1 |
| `src/main/handoff/drive-store.ts` (새) | 경로 조립, 자기 폴더 보호, 다른 PC 읽기 | 2 |
| `src/main/handoff/pc-snapshot.ts` (새) | local 기록 → `PcSnapshot`·인계 파일 | 3 |
| `src/main/handoff/drive-publisher.ts` (새) | 언제·무엇을 쓸지, `published.json` | 4 |
| `src/main/handoff/cross-pc-reader.ts` (새) | 다른 PC 폴링·캐시 | 5 |
| `src/shared/settings-types.ts`, `profile-types.ts`, `src/main/ipc-validation.ts` | `handoff` 설정 | 6 |
| `src/main/handoff/cross-pc-service.ts` (새) | `<base>`, hostId, 상태, 재탐지, IPC 응답 | 7 |
| `src/main/handoff/handoff-service.ts` | P1 결함 3건, `beginShutdown` | 8 |
| `src/main/ipc.ts`, `ipc-gateways.ts`, `ipc-validation.ts`, `src/preload/index.ts`, `src/shared/api-types.ts` | 채널 4개, 이벤트 2개 | 9 |
| `src/main/runtime.ts`, `runtime-disposal.ts` | 배선, 종료 단계 | 10 |
| `src/shared/handoff-prompt.ts` (새) | 인계문 | 11 |
| `src/renderer/src/cross-pc-model.ts`, `use-cross-pc-handoff.ts`, `CrossPcCard.tsx` (새), `HomeDashboard.tsx`, `session-labels.ts`, `index.css` | 홈 카드 | 12 |
| `src/renderer/src/CrossPcHandoffPanel.tsx` (새) | 상세 창 | 13 |
| `src/renderer/src/SettingsDialog.tsx` | "다른 PC와 이어 가기" 절 | 14 |
| `e2e/cross-pc-handoff.spec.ts` (새) | 끝에서 끝 | 15 |
| `docs/local-data.md`, `docs/development.md`, `docs/release/v1.66.0.md` | 문서 | 16 |

테스트 파일은 기존 관례대로 소스 옆에 `*.test.ts(x)`로 둡니다.

---

### Task 1: 공용 타입과 헬퍼

**Files:**
- Create: `src/shared/cross-pc-types.ts`, `src/shared/text-cut.ts`, `src/main/handoff/atomic-write.ts`, `src/main/handoff/stable-hash.ts`
- Modify: `src/main/handoff/handoff-service.ts:50-59` (지역 `writeFileAtomic`을 지우고 `atomic-write.ts`를 재시도 없이 import)
- Test: `src/shared/text-cut.test.ts`, `src/main/handoff/atomic-write.test.ts`, `src/main/handoff/stable-hash.test.ts`

**Interfaces:**
- Produces:
  - `cross-pc-types.ts`: spec §4.2의 `PC_SNAPSHOT_FORMAT`, `PC_HANDOFF_FORMAT`, `CROSS_PC_VERSION`, `CROSS_PC_ID_PATTERN`, `PcSessionSummary`, `PcSnapshot`, `PcHandoffFile`을 글자 그대로 옮기고 아래를 더합니다.
    ```ts
    export interface CrossPcEntry { hostId: string; pcName: string; appVersion: string; online: boolean; writtenAt: string; sessions: PcSessionSummary[] }
    export type DriveState = "ok" | "off" | "drive-missing" | "write-failed";
    export interface DriveStatus { state: DriveState; base: string | null; hostId: string | null; pcName: string; lastPublishedAt: string | null; lastError: string | null }
    export interface CrossPcReadResult { file: PcHandoffFile; localPath: string | null }
    export function emptyDriveStatus(): DriveStatus; // state "off", pcName "", 나머지 null
    ```
  - `cutUtf16(text: string, max: number): { text: string; truncated: boolean }`: 넘치면 앞 `max` 단위를 남기되 마지막이 high surrogate면 한 단위 덜 남깁니다. 공백은 건드리지 않습니다.
  - `writeFileAtomic(target: string, text: string, options?: { retry?: boolean; sleep?(ms: number): Promise<void> }): Promise<void>`: tmp 이름은 P1과 같습니다(`${target}.${process.pid}.${randomUUID()}.tmp`). `retry`면 `rename`만 EPERM·EBUSY·EACCES일 때 50ms 쉬고 최대 5번 더 시도합니다(총 6번). 최종 실패면 tmp를 지우고 throw합니다.
  - `stableStringify(value: unknown): string`(객체 키 재귀 정렬), `stableHash(value: unknown): string`(sha256 hex).

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("never splits a surrogate pair", () =>
    expect(cutUtf16("a".repeat(299) + "😀", 300)).toEqual({ text: "a".repeat(299), truncated: true }));
  it("keeps short text", () => expect(cutUtf16("a  b", 300)).toEqual({ text: "a  b", truncated: false }));
  // atomic-write: vi.spyOn(fs, "rename")로 실패 주입, sleep = vi.fn(async () => {})
  it("retries rename on EPERM and succeeds");   // EPERM 2번 → 성공. sleep 호출 [[50],[50]], 파일 내용 일치
  it("gives up after six attempts and leaves no tmp"); // 항상 EPERM → rename 6번, reject, 폴더에 *.tmp 없음
  it("does not retry without the option");      // EPERM → rename 1번, reject
  it("ignores key order", () =>
    expect(stableHash({ a: 1, b: { c: 2, d: 3 } })).toBe(stableHash({ b: { d: 3, c: 2 }, a: 1 })));
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/shared/text-cut.test.ts src/main/handoff/atomic-write.test.ts src/main/handoff/stable-hash.test.ts` → FAIL(모듈 없음)
- [ ] **Step 3: 구현** — 위 시그니처대로. `handoff-service.ts`는 `writeFile ?? ((t, s) => writeFileAtomic(t, s))`.
- [ ] **Step 4: 통과 확인** — 같은 명령 + `npx vitest run src/main/handoff/handoff-service.test.ts` → PASS
- [ ] **Step 5: 커밋** — `feat: add cross-PC types, atomic write retry and stable hash`

### Task 2: `DriveStore`

**Files:**
- Create: `src/main/handoff/drive-store.ts`
- Test: `src/main/handoff/drive-store.test.ts` (실제 tmp 폴더)

**Interfaces:**
- Consumes: Task 1 타입·`writeFileAtomic`, `isUnderRoot`(`src/shared/logical-path.ts:58`).
- Produces:
  ```ts
  export interface PcStamp { mtimeMs: number; size: number }
  export type OtherPcRead =
    | { hostId: string; status: "unchanged"; stamp: PcStamp }
    | { hostId: string; status: "read"; stamp: PcStamp; snapshot: PcSnapshot }
    | { hostId: string; status: "broken" | "skip"; stamp: PcStamp };
  export class DriveStore {
    constructor(options: { base: string; hostId: string; now?(): number; log?(message: string, error?: unknown): void });
    readonly ownDir: string; // <base>/pcs/<hostId>
    cleanupTmp(): Promise<void>;
    write(rel: string, text: string): Promise<void>;
    remove(rel: string): Promise<void>;
    listOwnHandoffIds(): Promise<string[]>;
    listOtherPcs(known: ReadonlyMap<string, PcStamp>): Promise<OtherPcRead[]>;
    readHandoff(hostId: string, sessionId: string): Promise<PcHandoffFile | null>;
    clearOwn(): Promise<void>;
  }
  ```
- 규칙
  - `rel`은 `pc.json` 또는 `handoffs/<id>.json`(id 패턴)만 받습니다. 조립한 경로가 `isUnderRoot(abs, ownDir)`가 아니면 throw합니다. `write`는 부모 폴더를 만들고 `writeFileAtomic(..., { retry: true })`. `remove`는 ENOENT를 무시합니다.
  - `cleanupTmp`: `ownDir`과 `ownDir/handoffs`의 `*.tmp` 중 mtime이 60초 넘은 것만 지웁니다.
  - `listOtherPcs`: `<base>/pcs`가 없고 `<base>`가 있으면 `[]`, `<base>`도 없거나 readdir가 실패하면 throw(제 판단: 첫 PC와 Drive 빠짐을 구분). 자기 폴더·패턴 밖 이름은 건너뛰고 `pc.json`이 없는 폴더는 결과에서 뺍니다. stamp가 `known`과 같으면 읽지 않고 `unchanged`. JSON이 깨지면 `broken`. format 불일치·`version !== 1`(1보다 크면 로그 한 줄)·hostId가 폴더명과 다르면 `skip`. sessionId가 패턴 밖인 세션은 뺍니다.
  - `readHandoff`: 두 id를 패턴 검사하고, 없음·깨짐·format/version/hostId/`session.sessionId` 불일치면 null.
  - `clearOwn`: `fs.rm(ownDir, { recursive: true, force: true })`.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("writes pc.json and handoffs atomically");  // 두 파일 내용 일치, *.tmp 없음
  it("refuses paths outside the own folder");    // write("../x/pc.json"), write("handoffs/../../pc.json"), write("handoffs/a b.json"), remove("../x/pc.json") 모두 reject
  it("lists own handoff ids");                   // s-1.json, s-2.json, x.tmp, note.txt → ["s-1","s-2"]
  it("cleans only tmp files older than a minute"); // utimes로 2분 전 tmp 삭제, 방금 tmp 유지
  it("reads other PCs and skips bad ones");      // 자기 폴더·"bad name!"·pc.json 없는 폴더 제외. 정상 → read, 깨짐 → broken, version 2 → skip + log 1회, hostId 불일치 → skip, format 불일치 → skip, 잘못된 sessionId 세션 제외
  it("does not reread an unchanged pc.json");    // 같은 길이 내용으로 덮고 utimes로 mtime 복원 → known에 직전 stamp → status "unchanged"
  it("treats a missing pcs folder as empty but a missing base as an error"); // [] / reject
  it("reads a handoff only when it matches");    // 정상 → file, 없음·깨짐·hostId 불일치·session.sessionId 불일치 → null
  it("clears only its own folder");              // 다른 PC 폴더와 그 mtime 그대로
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/main/handoff/drive-store.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 인터페이스·규칙대로.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat: add Drive store with own-folder guard`

### Task 3: `buildPcSnapshot`

**Files:**
- Create: `src/main/handoff/pc-snapshot.ts`
- Test: `src/main/handoff/pc-snapshot.test.ts`

**Interfaces:**
- Consumes: Task 1 타입·`cutUtf16`, `toLogicalPath`(`src/shared/logical-path.ts:25`), `LocalHandoffSnapshot`(`src/shared/handoff-types.ts`), `SharedProject.rootPath/displayName`(`src/shared/project-types.ts:16`), `WorkProject.members[].projectId`(`src/shared/work-project-types.ts:41`).
- Produces:
  ```ts
  export const PROMPT_SUMMARY_MAX = 300;
  export interface PcSnapshotInput {
    local: LocalHandoffSnapshot; hostId: string; pcName: string; appVersion: string; online: boolean; writtenAt: string;
    roots: LogicalRoots; projects: Record<string, SharedProject>; workProjects: Record<string, WorkProject>;
  }
  export function buildPcSnapshot(input: PcSnapshotInput): { snapshot: PcSnapshot; handoffs: PcHandoffFile[] };
  ```
- 규칙(spec §4.2): 경로는 `toLogicalPath(rootPath ?? cwd, roots)`, null이면 절대 경로와 `pathKind:"absolute"`. 이름은 다듬은 `displayName`, 비면 루트 폴더명. 등록 프로젝트가 없으면 cwd 폴더명과 cwd. `workProject`는 `members`에 그 projectId가 있는 업무 프로젝트 중 id 오름차순 첫 번째의 `name`(제 판단: 결정적으로). `lastActivityAt`은 `lastPrompt.at`·`lastReply.at` 중 `Date.parse`로 늦은 쪽의 원래 문자열, 둘 다 없으면 `updatedAt`. 요약의 `lastPrompt.text`는 300자 `cutUtf16`. 요약 `git`은 `changedFiles`를 뺀 것, 인계 파일 `git`은 전체. sessionId가 패턴 밖인 레코드는 뺍니다. 세션 순서는 `lastActivityAt` 내림차순. `authored: null`.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("uses a logical path when the root is under a logical root"); // expected = toLogicalPath(...)로 계산, pathKind "logical", 결과 path에 "D:" 없음
  it("falls back to the absolute path");                           // roots 모두 null → pathKind "absolute", path === rootPath
  it("names an unknown project after its cwd folder");             // projectId null → name "foo", path cwd
  it("trims the display name and picks the work project");         // displayName "  MCW  " → "MCW"; members 두 곳 → id 오름차순 첫 이름
  it("cuts the prompt summary at 300 without splitting a pair");   // 299자+"😀" → 299자
  it("keeps changedFiles null as unknown in the handoff");         // handoffs[0].git.changedFiles === null, 요약 git에 changedFiles 키 없음
  it("drops records with an invalid session id");
  it("takes the later turn time and sorts by it");                 // reply.at 늦으면 그 문자열 그대로, 정렬 내림차순
  it("never publishes updatedAt");                                  // JSON.stringify(snapshot)에 "updatedAt" 없음, handoff.authored === null
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/main/handoff/pc-snapshot.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat: build the Drive PC snapshot from local handoff records`

### Task 4: `DrivePublisher`

**Files:**
- Create: `src/main/handoff/drive-publisher.ts`
- Test: `src/main/handoff/drive-publisher.test.ts` (가짜 타이머 `vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })`, `now` 주입, 메모리 가짜 store, `published.json`은 tmp 폴더)

**Interfaces:**
- Consumes: Task 1 `stableHash`·`writeFileAtomic`, Task 2 `DriveStore`, Task 3 `buildPcSnapshot`(테스트에서만 실제 사용).
- Produces:
  ```ts
  export const PUBLISH_DEBOUNCE_MS = 5_000;
  export const PUBLISH_MIN_GAP_MS = 15_000;
  export const HEARTBEAT_MS = 600_000;
  export interface PublishTarget { base: string; hostId: string }
  export interface DrivePublisherOptions {
    target(): PublishTarget | null;
    build(online: boolean, writtenAt: string): Promise<{ snapshot: PcSnapshot; handoffs: PcHandoffFile[] }>;
    store(target: PublishTarget): Pick<DriveStore, "write" | "remove" | "listOwnHandoffIds" | "cleanupTmp">;
    publishedPath: string; // userData/handoff/published.json
    now?(): number; log?(message: string, error?: unknown): void; onStateChange?(): void;
  }
  export class DrivePublisher {
    constructor(options: DrivePublisherOptions);
    start(enabled: boolean): void;            // enabled면 notify()
    notify(): void;
    setEnabled(enabled: boolean): Promise<void>;
    stop(options: { timeoutMs: number }): Promise<void>;
    state(): { lastPublishedAt: string | null; lastError: string | null; publishedThisRun: boolean };
  }
  ```
- 일정: 계기가 오면 `max(5_000, 직전 실행 시작 + 15_000 - now)` 뒤 한 번 돕니다. 대기 중인 타이머는 다시 걸지 않습니다. 실행 중 계기는 끝난 뒤 한 번 더. 매 실행 끝에 10분 heartbeat 타이머를 다시 겁니다.
- 한 번의 실행(spec §4.3 순서)
  1. `target()`이 null이면 상태만 갱신하고 끝.
  2. `published.json`을 읽습니다(`{format:"multi-cli-work-published", version:1, base, hostId, pcHash, handoffs}`). 깨졌거나 base·hostId가 다르면 빈 캐시. 이 target의 첫 실행이면 `cleanupTmp()` 후 `listOwnHandoffIds()`로 실제 없는 항목을 캐시에서 지웁니다. `setEnabled(true)` 뒤 첫 실행도 이 대조를 다시 합니다(제 판단: "지우기" 뒤 재발행).
  3. 인계 파일마다 `writtenAt`을 뺀 `stableHash`가 캐시와 다르면 씁니다. 그다음 캐시에 있고 이번 목록에 없는 세션 파일을 지웁니다.
  4. `pc.json`은 `writtenAt`을 뺀 해시가 다르거나, 이번 프로세스에서 아직 안 썼거나, 마지막 `pc.json` 쓰기에서 10분이 지났으면 씁니다.
  5. 모두 성공하면 캐시를 저장하고 `lastPublishedAt = writtenAt`, `lastError = null`(쓴 것이 없어도 갱신, 제 판단). 하나라도 실패하면 캐시는 그대로, `lastError`만 남기고 throw하지 않습니다. 상태가 바뀌면 `onStateChange`.
- `setEnabled(false)`: 타이머를 멈추고, 이번 프로세스에서 `pc.json`을 쓴 적이 있으면 `online:false`로 한 번 돈 뒤 `pcHash`를 무효로 둡니다. `setEnabled(true)`: `notify()`.
- `stop`: 타이머를 멈추고 이후 계기는 무시합니다. 켜져 있고 target이 있으면 진행 중 실행을 기다린 뒤 `online:false`로 마지막 실행. 전체를 `timeoutMs`로 자릅니다.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("batches triggers for five seconds");          // notify ×3 (1초 안) → 4_999ms에 build 0회, 5_000ms에 1회
  it("keeps fifteen seconds between run starts");   // 5s 실행, 6s notify → 11s 실행 없음, 20s 실행
  it("runs once more when triggered during a run"); // build를 gate로 막고 notify → 풀면 다음 실행 1회
  it("skips unchanged handoffs and pc.json");       // 같은 입력 두 번째 실행 → write 0회
  it("ignores a writtenAt-only change");            // writtenAt만 다름 → write 0회
  it("ignores a P1 updatedAt-only change");         // 실제 buildPcSnapshot, local 레코드 updatedAt만 바꿈 → write 0회
  it("writes handoffs before pc.json");             // write 순서 마지막이 "pc.json"
  it("removes handoffs that left local");           // s-2가 빠지면 remove("handoffs/s-2.json")
  it("rewrites pc.json every ten minutes");         // 600_000ms 뒤 pc.json 1회, writtenAt 새 값
  it("drops a cache made for another base or hostId"); // published.json base "X:\\old" → 모든 파일 write
  it("rewrites handoffs that vanished from Drive"); // 캐시엔 s-1, listOwnHandoffIds [] → s-1 write
  it("writes online:false once when disabled after publishing"); // 1회, 발행 전이면 0회
  it("writes online:true again when re-enabled");   // RF1: false→true 뒤 실행에서 pc.json online === true
  it("stops with online:false within the timeout"); // 마지막 pc.json online false. write가 영원히 대기하면 3_000ms 뒤 resolve
  it("reports write failures without throwing");    // write reject("EPERM") → state().lastError에 "EPERM", onStateChange 호출, unhandled rejection 없음
  it("writes no handoffs after a restart with the same cache"); // 같은 publishedPath로 새 인스턴스 → handoffs write 0, pc.json 1
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/main/handoff/drive-publisher.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat: publish the PC snapshot to Drive with hashing and heartbeat`

### Task 5: `CrossPcReader`

**Files:**
- Create: `src/main/handoff/cross-pc-reader.ts`
- Test: `src/main/handoff/cross-pc-reader.test.ts` (가짜 `listOtherPcs`)

**Interfaces:**
- Consumes: Task 2 `OtherPcRead`·`PcStamp`, Task 1 `CrossPcEntry`.
- Produces:
  ```ts
  export const READ_INTERVAL_MS = 60_000;
  export class CrossPcReader {
    constructor(options: { store(): Pick<DriveStore, "listOtherPcs"> | null; onChange(): void; intervalMs?: number; log?(message: string, error?: unknown): void });
    start(): void;            // 바로 한 번 + interval
    refresh(): Promise<void>; // 직렬. 진행 중 호출은 끝난 뒤 한 번 더
    reset(): void;            // 캐시 비우고 refresh
    list(): CrossPcEntry[];   // writtenAt 내림차순
    stop(): void;
  }
  ```
- 규칙: `store()`가 null이면 캐시를 비우고, 비우기 전에 항목이 있었으면 알립니다. `listOtherPcs`가 throw하면 캐시를 그대로 두고 알리지 않고 로그만 남깁니다. `read`는 항목 교체(변경), `broken`은 직전 항목·직전 stamp 유지, `skip`과 결과에 없는 hostId는 제거(변경). 한 번의 refresh에 변경이 있으면 `onChange`를 한 번 부릅니다.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("adds a read PC and notifies once");
  it("passes known stamps and stays quiet when unchanged"); // 두 번째 호출 인자 Map에 첫 stamp, onChange 추가 0회
  it("keeps the last good snapshot when pc.json breaks");   // broken → list 그대로, onChange 0회
  it("drops skipped and vanished PCs");                     // 각각 onChange 1회
  it("keeps the list when the Drive read fails");           // RF2: reject → list 그대로, onChange 0회, log 1회
  it("clears when the store goes away");                    // store() null → list [], onChange 1회
  it("sorts by writtenAt, newest first");
  it("polls every sixty seconds");                          // start() 직후 listOtherPcs 1회, 59_999ms 1회, 60_000ms 2회
  it("reset clears the cache and reads again");             // reset() → 다음 호출 인자 Map이 비어 있음, 같은 PC를 다시 read
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/main/handoff/cross-pc-reader.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat: poll other PCs from Drive with a stamp cache`

### Task 6: `handoff` 설정

**Files:**
- Modify: `src/shared/settings-types.ts`(AppSettings·AppSettingsPatch·DEFAULT_SETTINGS·parseSettings·mergeSettingsPatch), `src/shared/profile-types.ts:15`(`PROFILE_EXCLUDED_SETTINGS`), `src/main/ipc-validation.ts`(`validateSettingsPatch`와 허용 키)
- Test: `src/shared/settings-types.test.ts`, `src/main/profile/profile-service.test.ts`, `src/main/ipc.test.ts`(기존 `settings:update` 테스트 옆, 동기 `toThrow` 패턴)

**Interfaces:**
- Produces:
  ```ts
  export const MAX_PC_NAME_LENGTH = 40;
  export interface HandoffSettings { turnRecord: boolean; publish: boolean; pcName: string | null }
  export function normalizePcName(value: unknown): string | null;
  // AppSettings.handoff: HandoffSettings / AppSettingsPatch.handoff?: Partial<HandoffSettings>
  // DEFAULT_SETTINGS.handoff = { turnRecord: true, publish: true, pcName: null }
  ```
- 규칙
  - `normalizePcName`: 문자열이 아니면 null. trim 뒤 비었거나, 40자를 넘거나, `/[\u0000-\u001f\u007f]/`에 걸리면 null.
  - `parseSettings`: `handoff`가 객체가 아니면 기본값. boolean이 아닌 토글은 기본값. `pcName`은 `normalizePcName`.
  - `mergeSettingsPatch`: 들어온 키만 덮고 `pcName`은 normalize.
  - IPC: 객체, 키는 `turnRecord`·`publish`·`pcName`만. 토글은 boolean만, `pcName`은 null 또는 문자열만. trim 뒤 40자 초과·제어 문자는 거부, 공백뿐인 문자열은 받아서 null로 저장(제 판단).
  - `PROFILE_EXCLUDED_SETTINGS`에 `"handoff"`(PC마다 다른 값).

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("defaults handoff to record, publish and no PC name");
  it("reads an invalid pcName as null");       // 41자, "a\tb", "   ", 3 → null; "  집  " → "집"
  it("keeps a non-boolean toggle at its default"); // { turnRecord: "no" } → true
  it("merges a handoff patch key by key");     // { publish: false }는 다른 키 유지, { pcName: "" } → null
  it("keeps handoff out of exported profiles"); // profile-service.test.ts:199의 not.toHaveProperty 패턴
  it("rejects a bad handoff patch over IPC");  // 41자, "a\u0007b", turnRecord "yes", 모르는 키 → toThrow; null, "집", "  " → 통과
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/shared/settings-types.test.ts src/main/profile/profile-service.test.ts src/main/ipc.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 규칙대로.
- [ ] **Step 4: 통과 확인** — 같은 명령 + `npm run typecheck` → PASS
- [ ] **Step 5: 커밋** — `feat: add handoff settings`

### Task 7: `CrossPcService`

**Files:**
- Create: `src/main/handoff/cross-pc-service.ts`
- Test: `src/main/handoff/cross-pc-service.test.ts` (가짜 타이머, tmp 폴더를 `MULTI_CLI_WORK_HANDOFF_DIR`로. DriveStore·DrivePublisher·CrossPcReader는 실제 것, `pcRoots`·`hostId`·`isDirectory`는 주입)

**Interfaces:**
- Consumes: Task 1~6 전부, `PcRootsInfo`(`src/shared/pc-roots-types.ts:5`), `LogicalRoots`·`fromLogicalPath`(`src/shared/logical-path.ts:11`, `:41`).
- Produces:
  ```ts
  export const REDETECT_SCHEDULE_MS = [60_000, 120_000, 300_000, 600_000]; // 시작부터 잰 시각, 이후 600_000마다
  export function resolveHandoffBase(input: {
    env: NodeJS.ProcessEnv; isPackaged: boolean; driveRoot: string | null; isDirectory(path: string): Promise<boolean>;
  }): Promise<string | null>;
  export interface CrossPcServiceOptions {
    env: NodeJS.ProcessEnv; isPackaged: boolean;
    pcRoots: { info(): PcRootsInfo; redetect(): PcRootsInfo; logicalRoots(): LogicalRoots }; // pc-roots.ts:93·98·103, 모두 동기
    hostId(): Promise<string>;
    settings(): HandoffSettings;
    local(): LocalHandoffSnapshot;
    lookups(): Promise<{ projects: Record<string, SharedProject>; workProjects: Record<string, WorkProject> }>;
    appVersion: string; userDataDir: string; hostname(): string;
    send(channel: "handoff:pcs-changed" | "handoff:drive-status-changed"): void;
    isDirectory?(path: string): Promise<boolean>; now?(): number; log?(message: string, error?: unknown): void;
  }
  export class CrossPcService {
    constructor(options: CrossPcServiceOptions);
    start(): Promise<void>;
    status(): DriveStatus;
    listPcs(): CrossPcEntry[];
    read(hostId: string, sessionId: string): Promise<CrossPcReadResult | null>;
    clearOwn(): Promise<DriveStatus>;
    notify(): void;
    setPublish(enabled: boolean): Promise<void>;
    pcNameChanged(): void;
    rootsChanged(): Promise<void>;
    stop(options: { timeoutMs: number }): Promise<void>;
  }
  ```
- 규칙
  - **base**: `MULTI_CLI_WORK_HANDOFF_DIR`(trim해서 비지 않으면) → `MULTI_CLI_WORK_USER_DATA`가 있거나 `!isPackaged`면 null → drive가 null이거나 `isDirectory(drive)`가 false면 null → `path.join(drive, "_config", "multi-cli-work")`. drive는 `pcRoots.info().effective.drive`.
  - `publishedPath = path.join(userDataDir, "handoff", "published.json")`, `pcName = settings().pcName ?? hostname()`, publisher `build`는 `buildPcSnapshot({ local: local(), roots: pcRoots.logicalRoots(), ...(await lookups()), ... })`.
  - `hostId()`가 reject하면 `write-failed`와 `lastError`를 남기고 Drive 기능 전체(발행·읽기)를 쉽니다.
  - **상태 우선순위**: base 없음 → `drive-missing`, 발행 꺼짐 → `off`, publisher `lastError` 있음 → `write-failed`, 그 밖 → `ok`. 상태는 직렬화해 비교하고 바뀔 때만 `drive-status-changed`를 보냅니다.
  - reader는 발행과 상관없이 돌고 `onChange`에서 `pcs-changed`를 보냅니다.
  - **재탐지**: 격리 모드가 아니고 `configured.drive`와 `effective.drive`가 모두 null일 때만. 각 시각에 `pcRoots.redetect()` 뒤 `await rootsChanged()`. base를 찾으면 멈춥니다.
  - **rootsChanged**: base를 다시 계산하고 바뀌었으면 `reader.reset()`·`publisher.notify()`, 상태 확인, 재탐지를 계속할지 다시 판단.
  - **read**: base가 없으면 null. `file.session.project.pathKind`가 `logical`이면 `fromLogicalPath`, `absolute`면 그 값. `isDirectory`가 true일 때만 `localPath`.
  - **clearOwn**: 발행이 켜져 있으면 `new Error("Drive 발행을 먼저 끄세요")`로 reject. base나 hostId가 없으면 `status()`를 그대로 돌려줌(제 판단). 그 밖은 `store.clearOwn()` 뒤 `status()`.
  - **pcNameChanged**: `publisher.notify()`와 상태 확인. **stop**: 재탐지 타이머를 지우고 `reader.stop()` 뒤 `publisher.stop({ timeoutMs })`.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("prefers MULTI_CLI_WORK_HANDOFF_DIR");             // isPackaged false여도 base === HANDOFF_DIR
  it("stays off Drive in dev and e2e");                // USER_DATA 있음 또는 !isPackaged → drive-missing, drive 폴더에 _config 없음
  it("joins _config\\multi-cli-work under the effective drive"); // isDirectory false면 null
  it("redetects at 1, 2, 5 and 10 minutes and then every 10 minutes"); // redetect 호출 시각 60s,120s,300s,600s,1200s
  it("does not redetect when the user set a drive root");
  it("applies rootsChanged at once");                  // 새 base의 다른 PC가 listPcs()에 나오고 새 base에 pcs/<hostId>/pc.json 생김
  it("orders status as drive-missing, off, write-failed, ok");
  it("goes write-failed when the host id cannot be read");
  it("sends drive-status-changed once per change");    // 같은 상태 반복 → send 1회
  it("rejects clearOwn while publishing");
  it("resolves the local path of a handoff");          // logical → fromLogicalPath 값, absolute → 그대로, 없는 폴더 → null
  it("uses the setting PC name or the host name");
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/main/handoff/cross-pc-service.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat: add cross-PC service for Drive base, host id and status`

### Task 8: `HandoffService` 결함 3건과 `beginShutdown`

**Files:**
- Modify: `src/main/handoff/handoff-service.ts`(`createTurnWatcher`, `stop`, `doStart`의 이벤트 처리, `schedule`, `refresh`, `refreshOnce`)
- Test: `src/main/handoff/handoff-service.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const WATCH_RETRY_MS = 30_000;
  export function createTurnWatcher(dir: string, listener: (filename: string) => void, log: Log, onError?: (error: unknown) => void): FSWatcher;
  // HandoffServiceOptions.watch?(dir, listener, onError) — 기존 주입 지점에 onError 추가
  // HandoffService.beginShutdown(): void
  ```
- 규칙
  - `beginShutdown()` 뒤 갱신은 git을 읽지 않고 `existing?.git ?? null`을 씁니다. 턴 파일은 다시 읽습니다. `stop()`은 먼저 `beginShutdown()`을 부릅니다.
  - `stop()`은 `stopping` 단계를 둡니다. ① sessionTimers·fileTimers에서 대기 중인 id를 모으고 타이머를 지움, 구독·감시를 닫음 ② start와 inflight를 기다림 ③ 모은 id마다 `refresh(id, true)`(이 단계에서는 저장 허용) ④ `stopped`를 세우고 writeChain을 기다림. `stopping`·`stopped`이면 `schedule`은 바로 돌아갑니다.
  - `exited` 상태 이벤트는 그 세션의 대기 타이머를 지우고 바로 `refresh(id, true)`. 다른 status·removed는 지금의 2초 디바운스 그대로입니다.
  - 감시 `error`: 감시를 닫고 `WATCH_RETRY_MS` 뒤 다시 만든 다음 살아 있는 세션을 모두 갱신. 다시 만들기가 throw하면 다시 예약. stop하면 타이머를 지웁니다.

- [ ] **Step 1: 실패하는 테스트 작성(기존 2개 고침 + 새 5개)**
  ```ts
  // 372 "stops cleanly with pending work and survives watcher errors": writeFile 0회 → 1회(git은 직전 값). log 부분은 그대로
  // 459 "waits for an in-flight refresh on stop and then stays silent": writeFile 0회 → 1회, onChange 1회 허용
  // 399 "does not start git work for a refresh whose turn read finishes after stop": 고치지 않고 통과해야 함
  it("refreshes at once on exit");                     // exited 이벤트 → 타이머 진행 없이 writeFile 1회
  it("runs pending refreshes on stop");                // status 이벤트 뒤 500ms에 stop → 그 세션 레코드가 저장됨
  it("reuses the last git after beginShutdown and still rereads turn files"); // readGit 0회, 새 prompt 텍스트 반영
  it("recreates the watcher thirty seconds after an error and refreshes all"); // 29_999ms 재생성 0회, 30_000ms 1회 + 모든 세션 갱신
  it("reschedules when recreating the watcher fails"); // 첫 재생성 throw → 60_000ms에 두 번째 시도
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/main/handoff/handoff-service.test.ts` → FAIL(새 5개, 고친 2개)
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 → 기존 14개 포함 PASS
- [ ] **Step 5: 커밋** — `fix: flush pending handoff refreshes on stop and recover the turn watcher`

### Task 9: IPC

**Files:**
- Modify: `src/main/ipc-validation.ts`, `src/main/ipc-gateways.ts:370`, `src/main/ipc.ts`(`handoff:local` 옆, 816행 근처), `src/preload/index.ts`(handoff 블록 314–319), `src/shared/api-types.ts`(handoff 블록, 356행에서 끝남)
- Test: `src/main/ipc.test.ts`(handoff mock 346행 확장, 395행 패턴)

**Interfaces:**
- Consumes: Task 1 `DriveStatus`·`CrossPcEntry`·`CrossPcReadResult`·`emptyDriveStatus`·`CROSS_PC_ID_PATTERN`.
- Produces:
  ```ts
  export function crossPcId(value: unknown, label: string): string; // 패턴 밖이면 throw
  // gateway: handoff?: { local(); driveStatus(): DriveStatus; listPcs(): CrossPcEntry[];
  //   read(hostId: string, sessionId: string): Promise<CrossPcReadResult | null>; clearOwn(): Promise<DriveStatus> }
  // window.multiCliWork.handoff: + driveStatus(): Promise<DriveStatus>; onDriveStatusChanged(cb: () => void): () => void;
  //   listPcs(): Promise<CrossPcEntry[]>; onPcsChanged(cb: () => void): () => void;
  //   read(hostId: string, sessionId: string): Promise<CrossPcReadResult | null>; clearOwn(): Promise<DriveStatus>
  ```
- 채널: `handoff:drive-status`(gateway 없으면 `emptyDriveStatus()`), `handoff:list-pcs`(없으면 `[]`), `handoff:read`(두 id 검사 뒤, 없으면 null), `handoff:clear-own`(없으면 reject, 제 판단). 이벤트 `handoff:drive-status-changed`, `handoff:pcs-changed`.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("serves drive status, PC list and handoff reads");   // gateway mock 값이 그대로 돌아옴, read 인자 확인
  it("falls back when the handoff gateway is missing");   // emptyDriveStatus(), [], null, clear-own reject
  it("rejects bad cross-PC ids");                         // "a b", "../x", 65자, 42 → throw, gateway.read 0회
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/main/ipc.test.ts` → FAIL
- [ ] **Step 3: 구현** — preload의 `on*`는 기존 `onChanged`처럼 리스너를 달고 해제 함수를 돌려줍니다.
- [ ] **Step 4: 통과 확인** — 같은 명령 + `npm run typecheck` → PASS
- [ ] **Step 5: 커밋** — `feat: expose cross-PC handoff over IPC`

### Task 10: runtime 배선과 종료 단계

**Files:**
- Modify: `src/main/runtime.ts`(613–620 HandoffService, 741 remoteDevices 뒤, 388–400 sessionEnvironment, 907–926 updateSettings, 1059 gateway, 1083 redetect, 1394–1409 disposer), `src/main/runtime-disposal.ts`
- Test: `src/main/runtime-disposal.test.ts`

**Interfaces:**
- Consumes: Task 6 `HandoffSettings`, Task 7 `CrossPcService`, Task 8 `beginShutdown`, Task 9 gateway 형태.
- Produces:
  ```ts
  export function createShutdownStage(steps: {
    beginShutdown(): void; shutdownCoordinator(): Promise<void>; stopHandoff(): Promise<void>; stopCrossPc(): Promise<void>;
  }): DisposalStage;
  ```
- 규칙
  - `let crossPc: CrossPcService | null = null`을 HandoffService보다 앞에 선언하고, HandoffService `onChange`에 `crossPc?.notify()`를 더합니다. 인스턴스는 remoteDevices 뒤에 만듭니다.
  - 옵션: `env: process.env`, `isPackaged: app.isPackaged`, `hostId: () => remoteDevices.hostId()`, `settings: () => settingsService.current().handoff`, `local: () => handoff.local()`, `lookups`는 `(await readProjectRegistry({ registryPath })).registry.projects`와 `(await readWorkProjectRegistry({ registryPath: workProjectRegistryPath })).workProjects`를 발행 실행마다 읽음, `appVersion: app.getVersion()`, `userDataDir: userData`, `hostname: os.hostname`, `send: (ch) => sendToMainWindow(host.getMainWindow(), ch)`. `void crossPc.start().catch(log)`.
  - TURN_DIR: 시작할 때 `settings.handoff.turnRecord`가 false면 넣지 않습니다. `patch.handoff.turnRecord`가 오면 sessionEnvironment에서 넣거나 delete합니다. 열린 세션은 그대로입니다.
  - updateSettings: `patch.handoff.publish` → `crossPc?.setPublish()`, `patch.handoff.pcName !== undefined` → `crossPc?.pcNameChanged()`, `patch.pcRoots` → `void crossPc?.rootsChanged()`. 1083행 redetect 뒤에도 `void crossPc?.rootsChanged()`.
  - gateway `handoff`에 Task 9의 4개 메서드를 붙입니다(crossPc가 null이면 빈 값).
  - `createShutdownStage`: `beginShutdown()` → `await shutdownCoordinator()`(오류는 finally 뒤 다시 던짐) → finally에서 `stopHandoff`와 `stopCrossPc`를 각각 try로 한 번만. 재시도 호출에서는 둘을 다시 돌리지 않습니다. 1406–1407행을 `createShutdownStage({ beginShutdown: () => handoff.beginShutdown(), shutdownCoordinator: ..., stopHandoff: () => handoff.stop(), stopCrossPc: () => crossPc?.stop({ timeoutMs: 3000 }) ?? Promise.resolve() })`로 바꿉니다.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("stops handoff and Drive once even when the coordinator throws"); // reject 전파, stopHandoff·stopCrossPc 각 1회, beginShutdown이 먼저
  it("does not rerun the stops on retry");                             // 두 번째 실행에서 coordinator만 다시, stop 둘은 0회 추가
  it("stops Drive when the handoff stop throws");                      // stopCrossPc 1회
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/main/runtime-disposal.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 + `npm run typecheck` + `npx vitest run src/main` → PASS
- [ ] **Step 5: 커밋** — `feat: wire cross-PC handoff into the runtime and shutdown`

### Task 11: `buildHandoffPrompt`

**Files:**
- Create: `src/shared/handoff-prompt.ts`
- Test: `src/shared/handoff-prompt.test.ts`

**Interfaces:**
- Consumes: Task 1 `PcHandoffFile`·`cutUtf16`.
- Produces: `export const HANDOFF_PROMPT_MAX = 16_000;`, `export function buildHandoffPrompt(file: PcHandoffFile, options: { localPath: string | null }): string;`
- 템플릿은 spec §4.6 "인계문"(315–341행)을 글자 그대로 씁니다. 값의 출처: `pcName`·`session.project.name/path`·`session.workProject`는 파일에서, 브랜치·head·remote·ahead·behind·changedCount·changedFiles는 `file.git`(전체), 요청·답변은 `file.lastPrompt`·`file.lastReply`. head는 앞 7자, ISO 시각은 그대로. 변경 파일 절은 `changedFiles`가 빈 배열이면 생략, null이면 "(읽지 못함)", `git`이 null이면 절 생략.
- spec이 정하지 않은 자리(제 판단)
  - `git`이 null이면 브랜치·원격·upstream·주의 줄 전체를 `- git 정보 없음` 한 줄로 바꿉니다.
  - `ahead`나 `behind`가 null이면 그 줄은 `- upstream 없음`.
  - `lastPrompt`가 null이면 `## 마지막 요청` 제목(시각 없이)과 `(요청 기록 없음)`. `lastReply`가 null이면 `## 마지막 답변`과 `(답변 없음)`. `lastReply.text`만 null이면 시각을 둔 채 `(답변 없음)`.
  - truncated 표시는 요청·답변 둘 다 본문 다음 줄에 `(앞부분만 남음)`.
  - 주의 문구는 `주의: 이 답변은 위 요청에 대한 것이 아닐 수 있다.`이고, 요청과 답변이 모두 있고 `replyMatchesPrompt`가 false일 때만 답변 첫 줄에 둡니다.
- 상한: 16,000자를 넘으면 답변 → 변경 파일 → 요청 순으로 각 절의 뒤를 `cutUtf16`으로 잘라 "…(줄임)"을 붙입니다. 한 절을 줄여도 넘치면 다음 절로 넘어갑니다.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("opens with the PC name and lists the sections");  // 첫 줄 "집-데스크톱에서 하던 작업을 이어받는다. 먼저 `git status`로 ...", "## 프로젝트" "## 마지막 요청 (" "## 마지막 답변 (" 순서
  it("omits the work project parentheses when null");
  it("writes one line when git is null");               // "git 정보 없음", "## 원래 PC의 변경 파일" 없음
  it("says no upstream when ahead and behind are null"); // 줄 "- upstream 없음", "upstream 대비"는 없음
  it("writes placeholders for a missing prompt or reply"); // "(요청 기록 없음)", "(답변 없음)", 주의 문구 없음
  it("warns about unpushed commits and uncommitted changes"); // ahead 2, changedCount 3 → 두 주의 줄; 0이면 없음
  it("marks a missing local path");                     // "이 PC 경로: 이 PC에 없음"
  it("notes a truncated prompt, a missing reply and a mismatched reply"); // "(앞부분만 남음)", "(답변 없음)", 주의 문구가 답변 첫 줄
  it("omits the file section when there are no changes and marks null as unreadable");
  it("cuts the reply first, then files, then the prompt, within 16000"); // 길이 ≤ 16000, "…(줄임)" 포함, 답변만 줄었는지 확인 후 큰 입력으로 순서 확인
  it("never ends a cut on a lone high surrogate");
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/shared/handoff-prompt.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat: build the cross-PC handoff prompt`

### Task 12: 홈 카드

**Files:**
- Create: `src/renderer/src/cross-pc-model.ts`, `src/renderer/src/use-cross-pc-handoff.ts`, `src/renderer/src/CrossPcCard.tsx`
- Modify: `src/renderer/src/HomeDashboard.tsx`(203행 "세션 모니터" 카드 다음), `src/renderer/src/session-labels.ts:54`(`relativeTime(iso: string, now = Date.now())`, 기존 동작 그대로), `src/renderer/src/index.css`
- Test: `src/renderer/src/cross-pc-model.test.ts`, `src/renderer/src/HomeDashboard.test.tsx`

**Interfaces:**
- Consumes: Task 1 `CrossPcEntry`·`PcSessionSummary`, Task 9 preload, `RemoteHostView`(`src/shared/remote-types.ts:393`), `window.multiCliWork.remoteHosts.list/onChanged`(`api-types.ts:713-722`).
- Produces:
  ```ts
  export const ONLINE_FRESH_MS = 15 * 60_000;
  export const RECENT_MS = 7 * 24 * 3_600_000;
  export const PROJECTS_PER_PC = 5;
  export interface CrossPcProjectRow { key: string; hostId: string; summary: PcSessionSummary; others: PcSessionSummary[] }
  export interface CrossPcPcView {
    hostId: string; pcName: string; status: "on" | "stale" | "off"; statusLabel: string;
    remoteRegistered: boolean; remoteConnected: boolean;
    projects: CrossPcProjectRow[]; hiddenCount: number;
  }
  export function projectKey(project: PcSessionSummary["project"]): string; // `${pathKind}:${path.replace(/\\/g, "/").toLowerCase()}`
  export function buildCrossPcView(entries: CrossPcEntry[], hosts: RemoteHostView[], now: number): CrossPcPcView[];
  export function useCrossPcHandoff(): { pcs: CrossPcEntry[]; hosts: RemoteHostView[] }; // use-cross-pc-handoff.ts
  ```
- 규칙
  - 상태: 같은 hostId의 링크가 `open`이면 `on`. 아니면 `online`이고 `now - writtenAt ≤ 15분`(미래 시각 포함)이면 `on` "켜져 있음", `online`이고 15분 초과면 `stale` `응답 없음 (${relativeTime(writtenAt, now)})`, `online:false`면 `off` `꺼짐 (${relativeTime(writtenAt, now)})`.
  - `remoteRegistered`: 같은 hostId의 RemoteHostView가 있음. `remoteConnected`: 그 링크가 `open`.
  - 묶기: `now - lastActivityAt ≤ 7일`인 세션만, `projectKey`로 묶고 `lastActivityAt` 최신 1건이 `summary`, 나머지는 `others`(최신순). 프로젝트는 최신순, PC는 첫 프로젝트 시각 최신순. PC마다 5개, 나머지 개수는 `hiddenCount`. 남은 프로젝트가 없는 PC는 뺍니다.
  - `useCrossPcHandoff`: `use-local-handoff.ts` 패턴(`active` 플래그, `.catch(() => undefined)`, 언마운트 시 해제). preload에 `handoff.listPcs`나 `remoteHosts`가 없으면 빈 값. `now`는 렌더 때 `Date.now()`.
  - `CrossPcCard`: 결과가 비면 `null`. 제목 "다른 PC에서 하던 일". PC 머리 줄 "회사-데스크톱 · 꺼짐 (3시간 전)", 원격 연결이면 "원격 연결됨" 배지. 행은 `<button>`: 프로젝트명, 브랜치(없으면 `—`), 요청(공백 접기, 80자 말줄임, `title`에 300자), `relativeTime(lastActivityAt, now)`. 요청이 null이면 흐린 글씨 "요청 기록 없음"(제 판단). "N개 더 보기"는 그 PC의 나머지를 펼칩니다. 행을 누르면 Task 13 패널을 엽니다(이 Task에서는 열린 행 상태만 두고, 패널 연결은 Task 13).

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  // cross-pc-model.test.ts (now 고정)
  it("shows a PC with a future writtenAt as on and just now");  // RF3: writtenAt now+5분 → "켜져 있음", 행 시각 "방금 전"
  it("groups paths that differ only in case and separators");   // RF4: "D:\\Dev\\x"와 "d:/dev/x" → 프로젝트 1개, others 1건
  it("labels on, stale and off");                               // 14분 → 켜져 있음, 16분 → "응답 없음 (16분 전)", online false 3시간 → "꺼짐 (3시간 전)"
  it("treats an open remote link as on and flags registration"); // online false여도 link open → on, remoteConnected true; 등록만 → remoteRegistered true
  it("keeps only the last seven days and the newest session per project");
  it("sorts PCs and projects by latest activity");
  it("shows five projects per PC and counts the rest");         // 7개 → projects 5, hiddenCount 2
  it("drops PCs without recent work and returns empty");
  // HomeDashboard.test.tsx (window.multiCliWork 직접 목)
  it("hides the cross-PC card when no PC has recent work");
  it("shows other PCs' projects on the home dashboard");        // "다른 PC에서 하던 일", PC 이름, 프로젝트명, 브랜치
  it("renders without the cross-PC preload API");
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/renderer/src/cross-pc-model.test.ts src/renderer/src/HomeDashboard.test.tsx` → FAIL
- [ ] **Step 3: 구현** — CSS는 테마 토큰만, 11px 이상, 한 줄 말줄임, `transition: all` 금지.
- [ ] **Step 4: 통과 확인** — 같은 명령 + `npx vitest run src/renderer` + `npm run typecheck` → PASS(`relativeTime` 기존 사용처 6곳 포함)
- [ ] **Step 5: 커밋** — `feat: show other PCs' recent work on the home dashboard`

### Task 13: 상세 창 `CrossPcHandoffPanel`

**Files:**
- Create: `src/renderer/src/CrossPcHandoffPanel.tsx`
- Modify: `src/renderer/src/CrossPcCard.tsx`(행 클릭 → 패널), `src/renderer/src/index.css`
- Test: `src/renderer/src/CrossPcHandoffPanel.test.tsx`

**Interfaces:**
- Consumes: Task 9 `handoff.read`, Task 11 `buildHandoffPrompt`, Task 12 `CrossPcPcView`·`CrossPcProjectRow`, `window.multiCliWork.clipboard.writeText(text): Promise<void>`, `remoteHosts.open(hostId)`.
- Produces:
  ```ts
  export function CrossPcHandoffPanel(props: {
    hostId: string; pcName: string; statusLabel: string; remoteRegistered: boolean;
    summary: PcSessionSummary; others: PcSessionSummary[]; onClose(): void;
  }): JSX.Element;
  ```
- 규칙(spec §4.6 상세 창, 304–313행 문구 그대로)
  - 마크업 `<div className="modal-backdrop"><section className="confirm-dialog cross-pc-panel" role="dialog" aria-modal="true">`. `HandoffDialog.tsx`는 건드리지 않습니다. Esc와 "닫기"로 닫습니다.
  - 열 때와 세션을 바꿀 때 `read(hostId, sessionId)`. null이면 "아직 Drive에서 받지 못했습니다. 잠시 뒤 다시 여세요."와 요약 `lastPrompt.text`(300자)만 보이고 복사 버튼은 비활성.
  - 머리: PC 이름·상태, 프로젝트명, 업무 프로젝트, 원래 경로, 이 PC 경로(`localPath ?? "이 PC에 없음"`).
  - 본문: 요청·답변 전문, truncated면 "(앞부분만 남음)", 답변 text null이면 "(답변 없음)", `replyMatchesPrompt` false면 "이 답변은 위 요청에 대한 것이 아닐 수 있습니다."
  - git: 브랜치, HEAD 7자, ahead/behind, remote. 경고 "원래 PC에 푸시하지 않은 커밋 N개"(ahead>0), "원래 PC에 커밋하지 않은 변경 N개"(changedCount>0). 변경 파일 표(상태 2자, 경로), null이면 "변경 파일을 읽지 못했습니다".
  - "같은 프로젝트의 다른 세션" 목록: 누르면 그 세션으로 전환.
  - 버튼: "인계문 복사" → `clipboard.writeText(buildHandoffPrompt(file, { localPath }))`, 성공 "복사했습니다", 실패 "복사하지 못했습니다"(창은 열린 채, RF5). "원격으로 열기"는 `remoteRegistered`일 때만, `remoteHosts.open(hostId)`.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("explains a handoff that has not arrived yet");     // read → null: 안내 문구 + 요약 텍스트, 복사 비활성
  it("shows full texts with truncation, missing and mismatch notes");
  it("warns about unpushed and uncommitted work and lists files"); // 경고 2줄, 표 행, changedFiles null → "변경 파일을 읽지 못했습니다"
  it("shows the local path or says it is missing");
  it("switches to another session of the same project"); // others 클릭 → read 두 번째 인자 변경
  it("copies the handoff prompt");                       // writeText 인자 === buildHandoffPrompt(file, { localPath }), "복사했습니다"
  it("keeps the panel open when copying fails");         // RF5: writeText reject → "복사하지 못했습니다", dialog 그대로, onClose 0회
  it("offers remote open only for a registered host");   // 없으면 버튼 없음, 있으면 open("host-1")
  it("closes on Escape and on the close button");
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/renderer/src/CrossPcHandoffPanel.test.tsx` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 + `npx vitest run src/renderer/src/HomeDashboard.test.tsx` + `npm run typecheck` → PASS
- [ ] **Step 5: 커밋** — `feat: add the cross-PC handoff detail panel`

### Task 14: 설정 "다른 PC와 이어 가기"

**Files:**
- Modify: `src/renderer/src/SettingsDialog.tsx`(1047 `PcSettings({ profileSection })` → `PcSettings({ settings, onUpdate, profileSection })`, 1663 사용처), `src/renderer/src/index.css`
- Test: `src/renderer/src/SettingsDialog.test.tsx`

**Interfaces:**
- Consumes: Task 6 `HandoffSettings`, Task 9 `driveStatus`·`onDriveStatusChanged`·`clearOwn`, `useConfirmDialog()`(`confirm-dialog.tsx:22`). 체크박스 마크업은 1304행 지역 `checkboxRow`를 본뜹니다.
- 규칙(spec 343–357행 문구 그대로)
  - "이 PC의 루트" 아래 절 "다른 PC와 이어 가기".
  - PC 이름 입력: placeholder는 `DriveStatus.pcName`, blur·Enter에 `onUpdate({ handoff: { pcName } })`(값이 바뀌었을 때만).
  - 토글 2개: 턴 기록(`turnRecord`) 설명 "끄면 새로 여는 세션부터 기록하지 않습니다. 이미 열린 세션은 닫을 때까지 기록합니다.", Drive 발행(`publish`) 설명 "마지막 요청·답변 발췌와 브랜치·변경 파일 경로가 Drive에 올라갑니다. 답변에 회사 코드가 섞일 수 있습니다."
  - 상태 줄: ok "`<base>` · 마지막 발행 18:40"(아직 없으면 "발행 대기 중"), off "발행 꺼짐", drive-missing "Drive를 찾지 못했습니다. 위에서 Drive 루트를 지정하거나 '다시 찾기'를 누르세요.", write-failed "쓰기 실패: <lastError>"에 마지막 성공 시각이 있으면 " · 마지막 발행 HH:mm". 시각은 로컬 `HH:mm`(제 판단).
  - "이 PC 기록 지우기": `publish`가 켜져 있으면 disabled. danger 확인 "Drive에서 이 PC 폴더(`pcs\<hostId>`)를 지웁니다. 다른 PC 기록은 그대로입니다." 뒤 `clearOwn()`.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  it("saves the PC name on blur and on Enter");
  it("patches the two handoff toggles");                // { handoff: { turnRecord: false } }, { handoff: { publish: false } }
  it("words the four Drive states");                    // ok(시각 있음·없음), off, drive-missing, write-failed + 마지막 발행
  it("updates the status line on drive-status-changed");
  it("disables clearing while publishing");
  it("clears the own folder after confirmation and not on cancel"); // clearOwn 1회 / 0회
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npx vitest run src/renderer/src/SettingsDialog.test.tsx` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령 + `npm run typecheck` → PASS
- [ ] **Step 5: 커밋** — `feat: add cross-PC handoff settings to the PC section`

### Task 15: e2e

**Files:**
- Create: `e2e/cross-pc-handoff.spec.ts`

**Interfaces:**
- Consumes: `e2e/session-turns.spec.ts`의 env 정리(10–13행), USER_DATA(55행), `MULTI_CLI_WORK_${key}` 매핑(63행). 앱 버튼·문구는 Task 12~13.
- 준비: tmp `HANDOFF_DIR`에 `pcs/fake-host/pc.json`(online true, writtenAt 지금, 세션 1개, project 이름 "샘플", branch "main")과 `pcs/fake-host/handoffs/<sid>.json`(긴 답변 포함)을 심고, 두 파일의 mtime을 기록합니다.

- [ ] **Step 1: 실패하는 테스트 작성**
  ```ts
  test("shows another PC's work and copies its handoff", async () => {
    // 홈에 "다른 PC에서 하던 일", PC 이름, "샘플"이 보임
    // 행 클릭 → dialog에 답변 전문의 마지막 문장이 보임
    // "인계문 복사" → "복사했습니다"; electronApp.evaluate(({ clipboard }) => clipboard.readText())의 첫 줄 === "<pcName>에서 하던 작업을 이어받는다. 먼저 `git status`로 아래 상태와 같은지 확인한다."
    // expect.poll(15_000): pcs/ 아래 fake-host가 아닌 폴더에 pc.json 생김(5초 묶기)
    // 심은 두 파일 mtime 불변
  });
  ```
- [ ] **Step 2: 실패 확인** — 실행: `npm run build && npx playwright test e2e/cross-pc-handoff.spec.ts` → FAIL(이 Task 앞에서 기능이 다 들어갔다면 바로 PASS일 수 있음. 그 경우 심은 데이터를 잠시 바꿔 실패하는지 확인)
- [ ] **Step 3: 구현** — 필요하면 Task 12~13 컴포넌트에 `aria-label`만 더합니다.
- [ ] **Step 4: 통과 확인** — `npm run test:e2e` → 전체 PASS
- [ ] **Step 5: 커밋** — `test: cover cross-PC handoff end to end`

### Task 16: 문서

**Files:**
- Modify: `docs/local-data.md`, `docs/development.md`
- Create: `docs/release/v1.66.0.md`

- 내용(spec §4.9, 384–396행)
  - `local-data.md`: 3행 "앱이 만드는 파일은 전부 로컬에 있다. 텔레메트리는 없고, 아래 경로 밖으로 나가는 데이터도 없다."를 Drive 발행 예외가 드러나게 고칩니다. 표에 `handoff/published.json`(발행 해시 캐시, 지워도 됨). 새 절 "Drive에 올라가는 세션 기록": 위치(`<Drive>\_config\multi-cli-work\pcs\<hostId>\`), 올라가는 것, 올라가지 않는 것, 경고 "답변 발췌에 회사 코드나 내부 정보가 섞일 수 있다. Drive 공유 설정을 확인한다.", 끄는 법, 지우는 법(Drive 휴지통).
  - `development.md`: dev와 e2e는 Drive에 쓰지도 읽지도 않는다. 시험하려면 `MULTI_CLI_WORK_HANDOFF_DIR`을 임시 폴더로 준다.
  - `release/v1.66.0.md`: 첫 단락에 기본값이 켜짐이라는 점과 끄는 법. 알려진 한계에 같은 hostId(복제한 userData) 문제.
- [ ] **Step 1: 문서 작성**
- [ ] **Step 2: 확인** — 문서의 설정 이름·채널·경로가 Task 6·7·9와 같은지 Grep으로 대조
- [ ] **Step 3: 커밋** — `docs: describe Drive session publishing for v1.66.0`

### 최종 검증

- 같은 셸에서 env를 지운 뒤 순서대로: `npm run typecheck` → `npm test` → `npm run build` → `npm run test:e2e`. 모두 PASS.
- spec §7 수용 기준과 대조합니다. 수동 확인 4건(두 PC 실측, mtime, 지우기, 종료)은 사용자에게 넘깁니다.
- 버전 올리기·push·merge는 지시를 기다립니다.
