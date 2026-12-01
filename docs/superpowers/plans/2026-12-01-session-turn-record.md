# 세션 턴 기록 (PC 간 이어받기 P1) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude·Codex 대화(셸 패인에서 직접 띄운 것 포함)의 마지막 요청·답변을 훅이 `userData/session-turns/`에 남긴다. main은 이를 git 요약과 함께 `userData/handoff/local.json`에 모으고, 홈 세션 모니터 각 행에 마지막 요청 한 줄을 보여 준다.

**Architecture:**
- 기존 상태 훅 3개(ps1·py·Node)가 status 쓰기 바로 뒤에 턴 파일을 원자적으로 쓴다. 실패는 훅 안에서 삼킨다.
- `src/main/handoff/`의 `HandoffService`가 턴 디렉터리 감시와 coordinator 이벤트를 세션별 2초로 묶는다. 턴 파일·세션 정보·git 문맥으로 레코드를 만들고, 메모리 Map을 정본으로 두어 `local.json`을 통째로 원자 교체한다.
- 렌더러는 `handoff:local`로 읽고 `handoff:local-changed`가 오면 다시 읽는다. `App.tsx`가 `useLocalHandoff()` 결과를 `HomeDashboard` prop으로 넘긴다(내 판단: HomeDashboard 테스트의 최소 API 스텁을 깨지 않기 위해).

**Tech Stack:** Electron 43 · TypeScript 5.7 · React 18 · vitest 3 · Playwright · PowerShell 5.1 / Python 3 / Node 훅

**Spec:** `docs/superpowers/specs/2026-12-01-session-turn-record-design.md`

## Global Constraints

- 세션 계층(`src/main/terminal/terminal-coordinator.ts`, `app-state.ts`)은 고치지 않는다. `coordinator.list()`와 `coordinator.onEvent()`만 쓴다.
- 턴 파일 필드명(spec 4.2)과 `local.json` 구조(Task 3의 타입)는 P2가 그대로 읽는다. 바꾸지 않는다.
- 잘라내기: prompt 4,000, message 12,000 **UTF-16 코드 단위**. 자른 끝이 high surrogate면 한 단위 앞에서 자르고 `truncated: true`. 세 훅 모두 같은 규칙이다(내 판단: Python도 UTF-16 단위로 세서 플랫폼별 결과를 같게 한다).
- 훅의 턴 쓰기는 자체 try/catch 안에서 돌고 종료 코드는 0이다. status 파일, SessionStart 브리프 출력, Linear 분기, Codex Stop 출력 `{}`는 바꾸지 않는다. `MULTI_CLI_WORK_TURN_DIR`이 비어 있으면 건너뛴다.
- 쓰기 방식: 실행마다 고유한 tmp → 교체. ps1은 `Move-Item -Force -ErrorAction Stop`을 20ms 간격 5회, py는 `tempfile.mkstemp` + `os.replace`, Node는 `writeFileSync` + `renameSync`. 실패하면 tmp를 지운다. BOM 없는 UTF-8.
- `at`은 UTC ISO-8601이고 `Z`로 끝난다(ps1 `[DateTime]::UtcNow.ToString("o")`, py `...isoformat().replace("+00:00", "Z")`, Node `toISOString()`).
- PS1 훅 본문에 한글 리터럴을 넣지 않는다. BOM 없는 .ps1에서 깨진다. 테스트의 한글은 stdin 페이로드로만 넣는다.
- 훅의 stdin 읽기 방식(`[Console]::In.ReadToEnd()`)은 바꾸지 않는다(spec 스파이크 결과). node가 띄운 powershell의 입력 인코딩이 이 PC에서 utf-8임을 확인했다. 다른 PC에서 한글 왕복 테스트만 깨지면 콘솔 코드 페이지 문제이므로, 훅을 고치지 말고 보고한다.
- 훅 시간: 확장한 ps1의 Stop 중앙값 339ms 이하(현재 289ms + 50ms).
- main 상수: 세션 디바운스 2,000ms, 파일 디바운스 25ms, git 호출당 3,000ms, 변경 파일 50개, 닫힌 레코드 14일, 레코드 200개, 고아 턴 파일 14일, tmp 60초.
- UI: 테마 토큰만, 글자 11px 이상(`--type-caption-size`가 11px), `transition: all` 금지.
- 커밋은 사용자가 지시할 때만 한다. 각 Task의 커밋 단계는 지시가 있을 때 쓸 명령이다. `--amend`는 쓰지 않는다.

## Review Focus

1. **턴 디렉터리에 쓸 수 없음**(경로가 일반 파일, 권한 없음): 훅은 exit 0이고 status 파일과 stdout(Linear block, Codex `{}`)이 지금과 같아야 한다. → Task 1, Task 2
2. **세션 cwd가 사라진 폴더**(지운 폴더, 꺼진 Drive): `readGitContext`는 throw 없이 null이고, 레코드는 `git: null`로 남아야 한다. → Task 4
3. **coordinator가 모르는 세션 id의 턴 파일**(지난 실행의 잔재, MCW env를 물려받은 외부 프로세스): 레코드를 만들지 않고 오류도 내지 않아야 한다. → Task 6
4. **공백뿐이거나 여러 줄인 요청, 80자 경계의 이모지**: 홈 줄은 한 줄로 접히고, 접은 뒤 비면 그리지 않으며, 이모지를 반쪽으로 자르지 않아야 한다. → Task 8
5. **앱 종료(stop) 중 대기 디바운스·진행 중 갱신, `fs.watch` 오류 이벤트**: stop 뒤에는 `local.json` 쓰기나 변경 알림이 없어야 하고, 감시자 오류로 main이 죽지 않아야 한다. → Task 6

---

### Task 1: Claude 훅 턴 기록 (ps1·py) + 세션 env

**Files:**
- Modify: `src/main/providers/claude-integration.ts` — ps1(`CLAUDE_STATUS_HOOK`)은 status 쓰기 `} catch { }`(135행)와 SessionStart 브리프(137행) 사이, py(`CLAUDE_STATUS_HOOK_PYTHON`)는 status 쓰기(233–247행)와 브리프(248행) 사이
- Modify: `src/main/runtime.ts:387-398` (`sessionEnvironment`)
- Test: `src/main/providers/claude-integration.test.ts`

**Interfaces:**
- Produces: `<turnDir>/<sessionId>.prompt.json`(UserPromptSubmit, `prompt`가 문자열일 때만), `<turnDir>/<sessionId>.reply.json`(Stop·StopFailure). 필드는 spec 4.2 그대로이며 출처는 아래와 같다.
  - `provider: "claude"`
  - `providerConversationId` = 페이로드 `session_id`, 없으면 null
  - `generation` = `MULTI_CLI_WORK_GENERATION`, 비면 null
  - `turnKey` = `prompt_id`, 없으면 null
  - reply의 `event` = `hook_event_name`, `message` = `last_assistant_message`(문자열이 아니면 null)
- Produces: env `MULTI_CLI_WORK_TURN_DIR = path.join(userData, "session-turns")`. coordinator가 `...this.options.env`로 펼친다(`terminal-coordinator.ts:888`).

- [ ] **Step 1: 실패하는 테스트 작성** — `describe("turn records")`를 추가한다. 헬퍼 `turnFixture({ turnDir?: string | null })`는 기존 실행 방식(win32 `powershell.exe -File`, 그 밖 `python3`)을 그대로 쓴다. env는 `MULTI_CLI_WORK_SESSION_ID: "s-1"`, `MULTI_CLI_WORK_GENERATION: "g-1"`, `MULTI_CLI_WORK_STATUS_DIR`, `MULTI_CLI_WORK_TURN_DIR`이고, `{ turnDir, statusDir, run(payload) → { stdout } }`를 돌려준다. 훅 테스트 타임아웃은 기존대로 20,000ms다.

```ts
it("records the prompt with its turn key and conversation id, keeping Korean and emoji", async () => {
  const { turnDir, run } = await turnFixture();
  await run({ hook_event_name: "UserPromptSubmit", session_id: "conv-1", prompt_id: "p-1", prompt: "한글 요청 🚀\n둘째 줄" });
  expect(JSON.parse(await fs.readFile(path.join(turnDir, "s-1.prompt.json"), "utf8"))).toEqual({
    sessionId: "s-1", provider: "claude", providerConversationId: "conv-1", generation: "g-1",
    turnKey: "p-1", at: expect.stringMatching(/Z$/), prompt: "한글 요청 🚀\n둘째 줄", truncated: false,
  });
  expect(await fs.readdir(turnDir)).toEqual(["s-1.prompt.json"]);
});

it("truncates at 4,000 / 12,000 code units without splitting a surrogate pair", async () => {
  // prompt "a"×3999 + "😀" + "tail" → "a"×3999, truncated true
  // Stop last_assistant_message "b"×12001 → message.length 12000, truncated true, event "Stop", turnKey from prompt_id
});

it("writes message null for a Stop without an assistant message and StopFailure as its own event", ...);
// Stop {} → message null; StopFailure {last_assistant_message:"x"} → event "StopFailure"

it("writes no turn file for subagent events, SessionEnd, or an unset turn directory", ...);
// UserPromptSubmit + agent_id → 파일 없음 / reply 뒤 SessionEnd → reply 내용 바이트 동일 / turnDir: null → 디렉터리 생성 안 됨

it("keeps the status file and exit code when the turn directory cannot be written", ...); // Review Focus 1
// MULTI_CLI_WORK_TURN_DIR = 일반 파일 경로 → 오류 없이 종료, status 파일 {sessionId:"s-1", status:"working", event:"UserPromptSubmit"} 존재

it("keeps the Linear Stop block output identical with turn records on", ...);
// 기존 Linear fixture(pending 있는 Stop)를 turnDir 없이 한 번, 있게 한 번 실행해 stdout이 같고 reply 파일이 생겼는지 본다.
// fixture의 run에 추가 env 인자(선택)를 받게 한다. 인자가 없으면 지금과 같다.
```

- [ ] **Step 2: 실패 확인** — `npx vitest run src/main/providers/claude-integration.test.ts -t "turn"` → FAIL (`ENOENT ... s-1.prompt.json`)

- [ ] **Step 3: ps1 구현** — 위치는 Files에 적은 곳이다. 블록 전체를 `if ($turnDir -and $eventName -in @("UserPromptSubmit","Stop","StopFailure")) { try { … } catch { } }`로 감싼다. 정해진 것은 아래와 같다.
  - prompt는 `$inputValue.prompt -is [string]`일 때만 쓴다. message는 문자열이 아니면 `$null`이다.
  - 잘라내기는 `if ($text.Length -gt $limit) { $cut = $limit; if ([char]::IsHighSurrogate($text[$cut - 1])) { $cut-- } … }`.
  - `[ordered]@{}` 해시를 `ConvertTo-Json -Compress`로 직렬화한다. null 필드도 키를 남긴다.
  - tmp 이름, 재시도, finally 정리는 바로 위 status 쓰기 패턴을 그대로 쓴다.

- [ ] **Step 4: py 구현** — 같은 위치에 `try: … except Exception: pass`로 둔다. 잘라내기는 아래 헬퍼를 쓴다(UTF-16 단위로 맞추는 알고리즘이라 본문을 적는다).

```python
def _clip(text, limit):
    units = text.encode("utf-16-le", "surrogatepass")
    if len(units) <= limit * 2:
        return text, False
    cut = limit * 2
    if 0xD800 <= int.from_bytes(units[cut - 2:cut], "little") <= 0xDBFF:
        cut -= 2
    return units[:cut].decode("utf-16-le", "surrogatepass"), True
```

- [ ] **Step 5: env 추가** — `runtime.ts` `sessionEnvironment`의 `MULTI_CLI_WORK_LINEAR_STATE_DIR` 다음 줄에 `MULTI_CLI_WORK_TURN_DIR: path.join(userData, "session-turns"),`를 넣는다.

- [ ] **Step 6: 통과 확인** — `npx vitest run src/main/providers/claude-integration.test.ts` → 기존 테스트 포함 전부 PASS

- [ ] **Step 7: 커밋**
```bash
git add src/main/providers/claude-integration.ts src/main/providers/claude-integration.test.ts src/main/runtime.ts
git commit -m "feat: record Claude turn prompt and reply from status hooks"
```

### Task 2: Codex 훅 턴 기록

**Files:**
- Modify: `src/main/providers/codex-integration.ts` (`HOOK_SCRIPT`: `writeTurn(event)` 함수 추가, `end` 핸들러의 `try { writeStatus(event); } catch {}` 바로 뒤에 `try { writeTurn(event); } catch {}`)
- Test: `src/main/providers/codex-integration.test.ts`

**Interfaces:**
- Produces: Codex 턴 파일. 정해진 것은 아래와 같다.
  - `provider: "codex"`, `turnKey` = `turn_id`(없으면 null), `providerConversationId` = `session_id`(없으면 null)
  - UserPromptSubmit → prompt 파일, Stop → reply(`message` = `last_assistant_message`, 문자열이 아니면 null), Interrupt → reply(`event: "Interrupt"`, `message: null`)
  - `MULTI_CLI_WORK_SESSION_ID`가 `^[a-zA-Z0-9-]+$`가 아니면 건너뛴다.
- `HOOK_SCRIPT`는 JS 템플릿 리터럴이라 역슬래시가 두 번 들어간다. 서로게이트 판정은 `charCodeAt(cut - 1)`의 범위(0xD800–0xDBFF) 비교로 해서 이스케이프를 피한다.

- [ ] **Step 1: 실패하는 테스트 작성** — 기존 패턴을 쓴다. `ensureCodexIntegration({ userData: root, codexHome })`로 만든 `hookScriptPath`를 `process.execPath`로 실행하고, env에 `MULTI_CLI_WORK_SESSION_ID: "s-1"`, `MULTI_CLI_WORK_GENERATION: "g-1"`, `MULTI_CLI_WORK_TURN_DIR`을 넣는다.

```ts
it("records Codex prompt, reply and interrupt with turn_id and conversation id", ...);
// UserPromptSubmit {session_id:"codex-c1", turn_id:"t-1", prompt:"코덱스 요청"} → prompt 파일 {provider:"codex", turnKey:"t-1", providerConversationId:"codex-c1", prompt:"코덱스 요청", truncated:false}
// Stop {turn_id:"t-1", last_assistant_message:"완료"} → reply {event:"Stop", message:"완료"}
// Interrupt {turn_id:"t-2"} → reply {event:"Interrupt", message:null, turnKey:"t-2"}

it("writes message null for a null last_assistant_message and still prints {} on Stop", ...);
// stdout === "{}"

it("truncates a Codex prompt without splitting a surrogate pair", ...);
// "a"×3999 + "😀" → "a"×3999, truncated true

it("prints {} on Stop and writes no turn file when the turn directory cannot be written", ...); // Review Focus 1
```

- [ ] **Step 2: 실패 확인** — `npx vitest run src/main/providers/codex-integration.test.ts` → 새 테스트 FAIL
- [ ] **Step 3: `writeTurn(event)` 구현** — 위 Interfaces의 규칙대로 쓴다. tmp 이름은 `target + "." + process.pid + "." + Date.now() + "." + Math.random().toString(16).slice(2) + ".tmp"`이고, `writeSnapshot`과 같이 finally에서 `rmSync(tmp, { force: true })`로 지운다.
- [ ] **Step 4: 통과 확인** — `npx vitest run src/main/providers/codex-integration.test.ts` → PASS
- [ ] **Step 5: 커밋**
```bash
git add src/main/providers/codex-integration.ts src/main/providers/codex-integration.test.ts
git commit -m "feat: record Codex turn prompt and reply from hooks"
```

### Task 3: 공용 타입 + turn-store

**Files:**
- Create: `src/shared/handoff-types.ts`
- Create: `src/main/handoff/turn-store.ts`
- Test: `src/main/handoff/turn-store.test.ts`

**Interfaces:**
- Produces (`src/shared/handoff-types.ts`):
```ts
export const LOCAL_HANDOFF_FORMAT = "multi-cli-work-local-handoff" as const;
export const LOCAL_HANDOFF_VERSION = 1 as const;
export type TurnProvider = "claude" | "codex";
interface TurnRecordBase { sessionId: string; provider: TurnProvider; providerConversationId: string | null;
  generation: string | null; turnKey: string | null; at: string; truncated: boolean }
export interface TurnPromptRecord extends TurnRecordBase { prompt: string }
export interface TurnReplyRecord extends TurnRecordBase { event: string; message: string | null }
export interface TurnFiles { prompt: TurnPromptRecord | null; reply: TurnReplyRecord | null }
export interface GitChangedFile { status: string; path: string }   // status: porcelain XY 두 글자
export interface GitContext { branch: string; head: string; changedFiles: GitChangedFile[]; changedCount: number;
  ahead: number | null; behind: number | null; remote: string | null }
export interface LocalSessionRecord {   // spec 4.3 그대로. TerminalStatus는 ./terminal-types
  sessionId: string; kind: string; provider: TurnProvider | null; label: string; status: TerminalStatus;
  cwd: string; projectId: string | null; providerConversationId: string | null;
  lastPrompt: { text: string; at: string; turnKey: string | null; truncated: boolean } | null;
  lastReply: { text: string | null; at: string; event: string; turnKey: string | null; truncated: boolean } | null;
  replyMatchesPrompt: boolean; git: GitContext | null; updatedAt: string; closedAt: string | null;
}
export interface LocalHandoffSnapshot { format: typeof LOCAL_HANDOFF_FORMAT; version: typeof LOCAL_HANDOFF_VERSION;
  writtenAt: string | null; sessions: LocalSessionRecord[] }   // sessions: updatedAt 내림차순
export function emptyLocalHandoffSnapshot(): LocalHandoffSnapshot;   // writtenAt null, sessions []
```
  `local.json`의 봉투(`writtenAt`, `sessions` 배열)는 spec이 정하지 않아 내가 정했다. P2도 이 형식을 읽는다.
- Produces (`turn-store.ts`):
  - `TURN_FILE_PATTERN = /^([a-zA-Z0-9-]+)\.(prompt|reply)\.json$/`
  - `readTurns(dir: string, sessionId: string): Promise<TurnFiles>`
  - `cleanupTurns(dir: string, liveIds: ReadonlySet<string>, now: number): Promise<void>`
- 검증 규칙: 아래 중 하나라도 어기면 그 파일은 null로 본다.
  - `sessionId`가 인자와 같다.
  - `provider`는 claude·codex 중 하나다.
  - `at`은 `Date.parse`로 읽힌다.
  - `truncated`는 boolean이다.
  - prompt 파일의 `prompt`는 string이다. reply 파일의 `event`는 string, `message`는 string 또는 null이다.
  - `turnKey`·`providerConversationId`·`generation`은 string 또는 null이다. 키가 없으면 null로 채운다.

- [ ] **Step 1: 실패하는 테스트 작성**
```ts
it("reads a valid prompt and reply pair", ...);                       // toEqual 두 레코드
it("treats broken JSON, a foreign sessionId or a non-string prompt as missing", ...); // 각각 prompt: null
it("returns nulls when the directory or files do not exist", ...);    // { prompt: null, reply: null }
it("cleans only stale files of gone sessions and old temp files", ...);
// fs.utimes로 mtime 설정: gone 15일 → 삭제, gone 13일 → 유지, live 30일 → 유지,
// "x.prompt.json.1.abc.tmp" 61초 → 삭제, 30초 → 유지, "notes.txt" → 유지
```
- [ ] **Step 2: 실패 확인** — `npx vitest run src/main/handoff/turn-store.test.ts` → FAIL (module not found)
- [ ] **Step 3: 타입과 `readTurns`·`cleanupTurns` 구현** — 파일 시각은 `fs.stat().mtimeMs`로 본다. 개별 삭제가 실패하면 넘어간다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋**
```bash
git add src/shared/handoff-types.ts src/main/handoff/turn-store.ts src/main/handoff/turn-store.test.ts
git commit -m "feat: read and clean session turn files"
```

### Task 4: git 문맥 읽기

**Files:**
- Create: `src/main/handoff/git-context.ts`
- Test: `src/main/handoff/git-context.test.ts`

**Interfaces:**
- Consumes: `runReadOnlyGit(["-C", cwd, ...args], { windowsHide: true, timeout: 3_000 })` (`src/main/projects/read-only-git.ts`)
- Produces: `readGitContext(cwd: string): Promise<GitContext | null>`, `stripUrlCredentials(remote: string): string`
- 규칙:
  - 다섯 호출(spec 4.3 표)은 `Promise.allSettled`로 병렬 실행한다. branch·head 중 하나라도 실패하면 null이다.
  - 분리된 HEAD면 branch는 `"HEAD"` 그대로다.
  - porcelain `-z`는 `\0`으로 나눈다. 각 항목은 `XY path`이고, X 또는 Y가 `R`·`C`면 다음 항목(원래 경로)을 건너뛴다. `changedCount`는 전체 개수, `changedFiles`는 앞 50개다.
  - rev-list 출력 `"<left>\t<right>"`는 left = `@{upstream}` 쪽 = behind, right = HEAD 쪽 = ahead다. 실패하면 둘 다 null이다.
  - remote 실패는 null이다.
  - `stripUrlCredentials`: `new URL()`로 읽히고 username·password가 있으면 둘 다 비운다. 그 밖의 형식(SCP `git@host:o/r.git` 등)은 그대로 둔다.

- [ ] **Step 1: 실패하는 테스트 작성** — 실제 임시 저장소를 쓴다. `vi.stubEnv("GIT_CEILING_DIRECTORIES", root)`를 걸고, 커밋은 `git -c user.name=t -c user.email=t@example.invalid commit`, init은 `git init -b main`으로 한다.
```ts
it("reads branch, head and changed files with Korean names unquoted", ...);
// a.txt 커밋 후 수정 + "한글.txt" 추가 → branch "main", head /^[0-9a-f]{40}$/,
// changedFiles ⊇ [{status:" M", path:"a.txt"}, {status:"??", path:"한글.txt"}], changedCount 2, ahead null, behind null, remote null
it("caps changed files at 50 and keeps the full count", ...);     // 55개 → length 50, changedCount 55
it("counts ahead and behind against the upstream", ...);           // bare origin에 push, 로컬 커밋 1 → ahead 1, behind 0, remote = origin 경로
it("returns null for a folder that is not a repository or no longer exists", ...); // Review Focus 2: 빈 폴더, 없는 경로 → null (throw 없음)
it("strips user info from remote URLs", () => {
  expect(stripUrlCredentials("https://user:tok@github.com/o/r.git")).toBe("https://github.com/o/r.git");
  expect(stripUrlCredentials("git@github.com:o/r.git")).toBe("git@github.com:o/r.git");
  expect(stripUrlCredentials("https://github.com/o/r.git")).toBe("https://github.com/o/r.git");
});
```
- [ ] **Step 2: 실패 확인** — `npx vitest run src/main/handoff/git-context.test.ts` → FAIL
- [ ] **Step 3: 구현** — `readGitContext`와 `stripUrlCredentials`를 Interfaces 규칙대로 만든다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋**
```bash
git add src/main/handoff/git-context.ts src/main/handoff/git-context.test.ts
git commit -m "feat: read git context for session handoff records"
```

### Task 5: 세션 레코드 조립

**Files:**
- Create: `src/main/handoff/session-snapshot.ts`
- Test: `src/main/handoff/session-snapshot.test.ts`

**Interfaces:**
- Consumes: Task 3 타입, `sessionLabel` (`src/main/control/delivery-queue.ts:72`)
- Produces:
```ts
export type SnapshotSession = Pick<TerminalSessionView,
  "id" | "kind" | "name" | "title" | "status" | "cwd" | "projectId" | "providerConversationId">;
export function hasTurns(turns: TurnFiles): boolean;   // prompt나 reply 중 하나라도 있으면 true
export function buildSessionRecord(session: SnapshotSession, turns: TurnFiles, git: GitContext | null, now: string): LocalSessionRecord;
```
- 규칙:
  - 대화 필터는 spec 4.3대로 하고, 필터를 통과한 턴만 쓴다.
  - `provider` = 남은 prompt의 provider ?? 남은 reply의 provider ?? (kind가 `claude`·`codex`면 kind, 아니면 null).
  - `providerConversationId` = 세션 값 ?? 남은 prompt 값 ?? 남은 reply 값 ?? null.
  - `replyMatchesPrompt`는 spec 4.3 판정을 따른다.
  - `closedAt`은 null, `updatedAt`은 now다.

- [ ] **Step 1: 실패하는 테스트 작성**
```ts
it("matches a reply to its prompt by turn key", ...);                  // 같은 키 true, 다른 키 false
it("falls back to conversation and time without a turn key", ...);     // 같은 대화·reply.at ≥ prompt.at → true, reply가 이르면 false, 한쪽 대화 id null → 시각만 비교
it("is false when the prompt or the reply is missing", ...);
it("ignores another conversation's turn files but takes a shell pane's as they are", ...);
// 세션 conv "A" + 턴 conv "B" → lastPrompt null, lastReply null
// kind "powershell", conv null + claude 턴 → provider "claude", providerConversationId = 턴 값
it("labels like the delivery queue and keeps an earlier reply after an interrupted prompt", ...);
// name·title null, id "abcd1234-…" → label "powershell-abcd"; prompt turnKey p-2, reply turnKey p-1 → lastReply 유지, replyMatchesPrompt false
```
- [ ] **Step 2: 실패 확인** — `npx vitest run src/main/handoff/session-snapshot.test.ts` → FAIL
- [ ] **Step 3: 구현** — `hasTurns`와 `buildSessionRecord`를 Interfaces 규칙대로 만든다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋**
```bash
git add src/main/handoff/session-snapshot.ts src/main/handoff/session-snapshot.test.ts
git commit -m "feat: build local handoff records from turns and git"
```

### Task 6: HandoffService

**Files:**
- Create: `src/main/handoff/handoff-service.ts`
- Test: `src/main/handoff/handoff-service.test.ts`

**Interfaces:**
- Consumes: `readTurns`·`cleanupTurns`·`TURN_FILE_PATTERN`(Task 3), `readGitContext`(Task 4), `buildSessionRecord`·`hasTurns`(Task 5), `TerminalEvent`·`TerminalSessionView`
- Produces:
```ts
export interface HandoffServiceOptions {
  turnDir: string;
  storePath: string;                                         // userData/handoff/local.json
  listSessions(): TerminalSessionView[];
  onCoordinatorEvent(listener: (event: TerminalEvent) => void): () => void;
  onChange?(): void;
  now?(): number;                                            // 기본 Date.now
  readGit?(cwd: string): Promise<GitContext | null>;         // 기본 readGitContext
  watch?(dir: string, listener: (filename: string) => void): { close(): void };  // 기본 createTurnWatcher
  writeFile?(target: string, text: string): Promise<void>;   // 기본: 같은 폴더 고유 tmp → rename
  log?(message: string, error?: unknown): void;              // 기본 console.error
}
export function createTurnWatcher(dir: string, listener: (filename: string) => void, log: (m: string, e?: unknown) => void): FSWatcher;
export class HandoffService {
  constructor(options: HandoffServiceOptions);
  start(): Promise<void>;     // IO 실패로 reject하지 않는다
  stop(): Promise<void>;
  local(): LocalHandoffSnapshot;
}
```
- 동작:
  - **start**
    1. `turnDir`와 `dirname(storePath)`를 recursive mkdir한다.
    2. store를 읽는다. 없거나 깨졌거나 format·version이 다르면 빈 상태로 둔다.
    3. `cleanupTurns(turnDir, liveIds, now)`를 돌린다.
    4. 감시를 시작하고 coordinator 이벤트를 구독한다.
    5. 재조정: 살아 있는 세션마다 즉시 refresh한다. 목록에 없고 `closedAt`이 null인 레코드는 `closedAt`을 now로 채운다.
    6. write하고 `onChange`를 부른다.
  - **계기**
    - 감시 파일명이 `TURN_FILE_PATTERN`에 맞으면 파일별 25ms 뒤 `schedule(sessionId)`.
    - 이벤트 `status`·`exit`·`removed`면 `schedule(event.sessionId)`.
    - `schedule`은 세션별 2,000ms 디바운스이고, 새 계기가 오면 다시 잰다.
  - **refresh(id)**
    - 세션별로 직렬이다. 진행 중에 다시 불리면 끝난 뒤 한 번만 더 돈다.
    - 목록에 세션이 없을 때: 열린 기존 레코드가 있으면 `closedAt` = now로 바꾸고 다른 값은 유지한다. 기존 레코드가 없으면 아무것도 하지 않는다. "레코드나 턴 파일이 있을 때만 반응" 규칙이 여기서 지켜진다.
    - 세션이 있을 때: `hasTurns`가 false이고 기존 레코드도 없으면 아무것도 하지 않는다. 그 밖에는 `readGit(cwd)`(실패하면 null)를 읽고 `buildSessionRecord`로 교체한다.
    - 끝나면 prune → write → `onChange`.
  - **prune**: `closedAt`이 14일 넘은 레코드를 지운 뒤, `updatedAt`이 최근인 200개만 남긴다.
  - **write**: 하나의 promise 체인으로 직렬화한다. 실행 시점의 메모리 상태를 updatedAt 내림차순으로 쓰고 `writtenAt` = now. 실패하면 log만 남긴다.
  - **stop**: 구독을 끊고, 감시자를 닫고, 타이머를 모두 지운 뒤, 진행 중인 refresh와 write를 기다린다. 진행 중인 start가 있으면 그것도 기다린다. 그 뒤에는 write도 `onChange`도 없다.
  - **createTurnWatcher**: `fs.watch(dir)`에 `"error"` 리스너를 달아 log만 남긴다. 파일별 묶기는 `src/main/providers/provider-status.ts:165-189`와 같은 방식이다.

- [ ] **Step 1: 실패하는 테스트 작성** — 환경은 아래와 같다.
  - 타이머: `vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })`.
  - 파일: 임시 폴더에 턴 파일과 store를 실제로 둔다.
  - 가짜 감시자: `emit(filename)`. 가짜 coordinator: `sessions` 배열과 `emit(event)`.
  - 가짜 시계: `now = () => clock`.
```ts
it("refreshes a session two seconds after its turn file changes", ...);
// prompt 파일 작성 + watcher.emit → 1,999ms 진행: sessions 비어 있음 → +1ms: lastPrompt.text "요청 1", 디스크 local.json 동일, onChange 호출
it("records a shell pane only once it has turn files", ...);
// powershell 세션 + status 이벤트, 턴 파일 없음 → 레코드 없음 / claude prompt 파일 생기면 → kind "powershell", provider "claude"
it("keeps the record with git null when the git reader fails", ...);
it("closes a removed session and keeps its last values", ...);           // closedAt = now ISO, label·lastPrompt 유지
it("reconciles on start: closes vanished records and rebuilds a broken store", ...);
// (a) store에 "gone" 열린 레코드 → start 뒤 closedAt 채움 (b) store "{broken" → 살아 있는 세션 레코드로 다시 씀
it("never throws when the store cannot be written", ...);                // writeFile reject → start resolve, log 호출, local()에는 레코드 있음
it("prunes closed records after 14 days and keeps at most 200", ...);    // 15일 전 닫힘 1개 삭제, 1일 전 닫힘 205개 → 최신 200개
it("serializes one session's refreshes and reruns once for a mid-refresh event", ...);
// readGit이 지연 promise를 반환 → 진행 중 이벤트 2번 → resolve 뒤 readGit 총 2회
it("ignores turn files of sessions the coordinator does not know", ...);  // Review Focus 3: "stranger" 파일 → 레코드 없음, log 없음
it("stops cleanly with pending work and survives watcher errors", ...);    // Review Focus 5
// emit 뒤 2초 전에 stop → 3초 진행 → stop 이후 writeFile·onChange 0회
// createTurnWatcher(dir, …).emit("error", new Error("x")) → log 호출, throw 없음
```
- [ ] **Step 2: 실패 확인** — `npx vitest run src/main/handoff/handoff-service.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 동작대로 만든다. 기본 `writeFile` tmp 이름은 `target + "." + process.pid + "." + randomUUID() + ".tmp"`이고, 실패하면 tmp를 지운다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS. 이어서 `npx vitest run src/main/handoff` → 전부 PASS
- [ ] **Step 5: 커밋**
```bash
git add src/main/handoff/handoff-service.ts src/main/handoff/handoff-service.test.ts
git commit -m "feat: keep a local handoff snapshot of each session's last turn"
```

### Task 7: runtime·IPC·preload 연결

**Files:**
- Modify: `src/main/runtime.ts` — `await coordinator.initialize();`(609행) 바로 뒤에서 생성하고 시작한다. `registerMainIpc` 의존성(938행 부근)에 `handoff`를, `createRetryableDisposer([...])`(1381행 부근)에 `() => handoff.stop()`을 추가한다.
- Modify: `src/main/ipc-gateways.ts:337-396` — `handoff?: { local(): LocalHandoffSnapshot }`
- Modify: `src/main/ipc.ts` — `usage:history`(813행) 옆에 `ipc.handle("handoff:local", () => dependencies.handoff?.local() ?? emptyLocalHandoffSnapshot())`
- Modify: `src/shared/api-types.ts:322` — `MultiCliWorkApi`에 `handoff: { local(): Promise<LocalHandoffSnapshot>; onChanged(listener: () => void): () => void }`
- Modify: `src/preload/index.ts` — usage 블록(304–311행) 패턴으로 `handoff.local`은 `ipcRenderer.invoke("handoff:local")`, `handoff.onChanged`는 `"handoff:local-changed"` 구독과 해제 함수 반환
- Modify: `src/renderer/src/App.test.tsx` — `createApi`의 `usage` 스텁(463행) 옆에 `handoff: { local: vi.fn(async () => emptyLocalHandoffSnapshot()), onChanged: vi.fn(() => () => undefined) }`. `MultiCliWorkApi` 객체 리터럴은 preload와 이 파일 두 곳뿐이다.
- Test: `src/main/ipc.test.ts`

**Interfaces:**
- Consumes: `HandoffService`(Task 6), `emptyLocalHandoffSnapshot`(Task 3), `sendToMainWindow`(`src/main/main-window.ts`)
- Produces: invoke 채널 `handoff:local`, 이벤트 채널 `handoff:local-changed`(페이로드 없음), `window.multiCliWork.handoff`
- runtime 생성 코드:
```ts
const handoff = new HandoffService({
  turnDir: path.join(userData, "session-turns"),
  storePath: path.join(userData, "handoff", "local.json"),
  listSessions: () => coordinator.list(),
  onCoordinatorEvent: (listener) => coordinator.onEvent(listener),
  onChange: () => sendToMainWindow(host.getMainWindow(), "handoff:local-changed"),
});
void handoff.start().catch((error) => console.error("[handoff] start failed", error));
```
  `start()`를 기다리지 않는다(내 판단). 재조정의 git 읽기가 창·IPC 등록을 늦추지 않게 하기 위해서다. 렌더러는 재조정이 끝날 때 오는 `handoff:local-changed`로 다시 읽는다.

- [ ] **Step 1: 실패하는 테스트 작성** — `ipc.test.ts`의 `setup()`에서 `registerMainIpc`에 `handoff: { local: vi.fn(() => snapshot) }`를 넘긴다.
```ts
it("answers the local handoff snapshot read-only", async () => {
  await expect(Promise.resolve(handlers.get("handoff:local")!({}))).resolves.toEqual(snapshot);
});
```
- [ ] **Step 2: 실패 확인** — `npx vitest run src/main/ipc.test.ts -t "handoff"` → FAIL (handler undefined)
- [ ] **Step 3: Files 목록대로 연결한다**
- [ ] **Step 4: 확인** — `npx vitest run src/main/ipc.test.ts src/renderer/src/App.test.tsx` → PASS, `npm run typecheck` → 오류 0
- [ ] **Step 5: 커밋**
```bash
git add src/main/runtime.ts src/main/ipc.ts src/main/ipc-gateways.ts src/main/ipc.test.ts src/shared/api-types.ts src/preload/index.ts src/renderer/src/App.test.tsx
git commit -m "feat: expose the local handoff snapshot to the renderer"
```

### Task 8: 홈 세션 모니터의 마지막 요청 줄

**Files:**
- Create: `src/renderer/src/use-local-handoff.ts`
- Test: `src/renderer/src/use-local-handoff.test.ts`
- Modify: `src/renderer/src/HomeDashboard.tsx` — props(90행 부근)에 `lastPrompts?: Readonly<Record<string, string>>` 추가. 모니터 행 `monitor-copy`(204–207행) 안 마지막에 줄을 넣는다.
- Modify: `src/renderer/src/index.css` — `.monitor-project`(6319행) 뒤
- Modify: `src/renderer/src/App.tsx` — `<HomeDashboard …>`(2732행)
- Test: `src/renderer/src/HomeDashboard.test.tsx`

**Interfaces:**
- Consumes: `window.multiCliWork.handoff`(Task 7), `LocalHandoffSnapshot`(Task 3)
- Produces:
  - `useLocalHandoff(): Readonly<Record<string, string>>`: sessionId → `lastPrompt.text`. `lastPrompt`가 있는 레코드만 넣는다.
    - 마운트할 때 읽고, `onChanged`가 오면 다시 읽는다.
    - `window.multiCliWork.handoff`가 없으면 빈 객체를 돌려준다.
    - 읽기가 실패하면 무시하고, 언마운트할 때 구독을 끊는다.
  - `promptPreview(text: string): { line: string; title: string } | null` (HomeDashboard.tsx에서 export)
    - `/\s+/g`를 공백 하나로 접고 trim한다. 비면 null이다.
    - `line`: 코드 포인트(`Array.from`) 기준 80개를 넘으면 앞 80개 + `"…"`.
    - `title`: 앞 300 코드 포인트.
- 마크업: `{preview ? <span className="monitor-last-prompt" title={preview.title}>{preview.line}</span> : null}`
- CSS: `.monitor-last-prompt`는 `.monitor-project`와 같다(`color: var(--quiet)`, `font-size: var(--type-caption-size)`, `overflow: hidden`, `text-overflow: ellipsis`, `white-space: nowrap`).
- App: `const lastPrompts = useLocalHandoff();` → `lastPrompts={lastPrompts}`

- [ ] **Step 1: 실패하는 테스트 작성**
```ts
// HomeDashboard.test.tsx
it("shows the last prompt under the session row on one line, ellipsized at 80", ...);
// lastPrompts {[id]: "첫 줄\n\n  둘째 줄 " + "가".repeat(100)} → .monitor-last-prompt 텍스트가 "첫 줄 둘째 줄 가"로 시작,
// Array.from(text).length === 81, "…"로 끝남, title 길이 ≤ 300
it("draws no last-prompt line without a record or for a whitespace-only prompt", ...); // Review Focus 4
it("keeps an emoji whole at the 80-character boundary", ...);
// "a".repeat(79) + "😀" + "b" → "a".repeat(79) + "😀…"

// use-local-handoff.test.ts (renderHook)
it("maps records to their last prompt and reloads on change", ...);
// local() 1차 {s1: "요청 1"}, onChanged 콜백 호출 → 2차 {s1: "요청 2"}; lastPrompt null 레코드는 빠짐
it("returns an empty map when the preload has no handoff API", ...);
```
- [ ] **Step 2: 실패 확인** — `npx vitest run src/renderer/src/HomeDashboard.test.tsx src/renderer/src/use-local-handoff.test.ts` → FAIL
- [ ] **Step 3: 구현** — Interfaces대로 만든다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS, `npx vitest run src/renderer/src/App.test.tsx` → PASS
- [ ] **Step 5: 커밋**
```bash
git add src/renderer/src/use-local-handoff.ts src/renderer/src/use-local-handoff.test.ts src/renderer/src/HomeDashboard.tsx src/renderer/src/HomeDashboard.test.tsx src/renderer/src/index.css src/renderer/src/App.tsx
git commit -m "feat: show each session's last prompt in the home monitor"
```

### Task 9: e2e — 훅이 남긴 요청이 홈에 보인다

**Files:**
- Create: `e2e/session-turns.spec.ts`

**Interfaces:**
- Consumes: 앱이 만든 훅 스크립트 `userData/hooks/claude-status.ps1`(win32) 또는 `claude-status.py`, Task 7·8의 화면과 `local.json`. 훅은 앱 시작 때 만들어지므로(`runtime.ts:238` `ensureClaudeIntegration`) 첫 창이 뜬 뒤에 실행한다.

- [ ] **Step 1: 테스트 작성** — 준비 단계는 `e2e/session-activity.spec.ts`의 패턴을 따른다.
  - `projects.json`과 `state.json`을 심는다. 세션은 복원되는 종료 상태의 셸 세션 1개다(`name: "Session 1"`, `kind`는 win32에서 `powershell`, 그 밖은 `bash`). 환경변수 오버라이드도 같은 패턴이다.
  - 실행 전에 `userData/session-turns/<id>.prompt.json`을 `{ sessionId, provider: "claude", providerConversationId: null, generation: null, turnKey: "p-1", at, prompt: "첫 요청", truncated: false }`로 심는다.
```ts
await page.getByRole("button", { name: "홈 대시보드 열기" }).click();
const row = page.getByRole("button", { name: "Session 1 세션으로 이동" });
await expect(row.locator(".monitor-last-prompt")).toHaveText("첫 요청");           // 시작 재조정
// 앱이 만든 훅을 CLI처럼 실행: env SESSION_ID=id, STATUS_DIR=userData/provider-status, TURN_DIR=userData/session-turns
// stdin {hook_event_name:"UserPromptSubmit", session_id:"conv-e2e", prompt_id:"p-2", prompt:"두 번째\n요청 🚀"}
await expect(row.locator(".monitor-last-prompt")).toHaveText("두 번째 요청 🚀", { timeout: 10_000 }); // 감시 → 2초 → 알림
await expect.poll(async () => JSON.parse(await fs.readFile(path.join(userData, "handoff", "local.json"), "utf8")).sessions[0])
  .toMatchObject({ sessionId: id, provider: "claude", lastPrompt: { turnKey: "p-2" }, closedAt: null });
```
  종료할 때는 `codex-indicators.spec.ts`처럼 `app.close()`를 부르고, `fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })`로 지운다.
- [ ] **Step 2: 실행** — `npm run build && npx playwright test e2e/session-turns.spec.ts` → PASS. 실패하면 Task 6–8로 돌아가 원인을 고친다. spec을 느슨하게 바꾸지 않는다.
- [ ] **Step 3: 커밋**
```bash
git add e2e/session-turns.spec.ts
git commit -m "test: cover hook-recorded last prompts on the home monitor"
```

### Task 10: 문서 · 전체 검증 · 수동 확인

**Files:**
- Modify: `docs/local-data.md` — 표의 `provider-status/` 행 바로 뒤에 두 행
- Create: `docs/release/v1.65.0.md`
- Modify: `docs/superpowers/specs/2026-12-01-session-turn-record-design.md` 3행 상태 → `승인됨(2026-12-01)`

- [ ] **Step 1: `docs/local-data.md` 두 행**
```markdown
| `session-turns/` | 세션별 마지막 요청(`<sessionId>.prompt.json`)과 답변(`<sessionId>.reply.json`). Claude·Codex 훅이 남긴다. 요청은 4,000자, 답변은 12,000자까지만 남기고 임시 파일에서 원자적으로 교체된다. 사라진 세션의 파일은 14일 뒤 지운다 |
| `handoff/local.json` | 세션별 마지막 턴과 git 요약(브랜치·HEAD·변경 파일 50개까지·ahead/behind·origin, 주소의 사용자 정보는 지움). 턴 파일과 git에서 다시 만들 수 있는 캐시다. 닫힌 세션은 14일 보존하고 최대 200개 |
```
- [ ] **Step 2: 전체 검증** — `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`를 차례로 돌려 모두 통과하는지 본다. 파일 수, 테스트 수, e2e 건수를 적어 둔다.
- [ ] **Step 3: 수동 확인 4건**(spec 5). 결과를 릴리스 노트 "검증"에 적는다.
  1. **훅 시간**: 스크래치패드에 측정 스크립트를 둔다(저장소에 넣지 않는다). 앱이 만든 `claude-status.ps1`을 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File`로 10회 실행하고, Stop 페이로드(12,001자 메시지)를 넣어 Stopwatch로 잰다. 중앙값 339ms 이하면 통과다.
  2. **강제 종료**: Claude·Codex 세션에서 한 턴씩 돌린 뒤 작업 관리자로 MCW를 끝낸다. `session-turns/`와 `handoff/local.json`에 마지막 턴이 있는지 본다.
  3. **Codex 실측**: `prompt`·`last_assistant_message`·`turn_id`가 실제로 오는지 본다. 하위 대화가 턴 파일을 덮어쓰는지도 본다. 덮어쓴다면 홈 줄이 틀린 내용 대신 비어 보이는지 확인한다.
  4. **셸 패인**: PowerShell 패인에서 `claude`로 한 턴을 돌린 뒤, 홈 세션 모니터의 그 셸 행에 마지막 요청이 보이는지 본다.
- [ ] **Step 4: 릴리스 노트** — `docs/release/v1.64.2.md`의 구성을 따른다(제목, 한 단락 개요, 변경 묶음, **호환성**, **검증**).
  - 호환성에는 아래를 적는다.
    - 새 저장 경로 2개.
    - 새 IPC `handoff:local`·`handoff:local-changed`.
    - 새 세션 env `MULTI_CLI_WORK_TURN_DIR`.
    - 기존 저장 형식과 설정은 그대로라는 점.
  - 검증 수치는 Step 2·3의 실제 결과만 적는다.
  - 버전 올리기(`package.json`·`package-lock.json`·README)는 사용자가 릴리스를 지시할 때 하는 `chore: prepare v1.65.0 release` 커밋의 몫이다. 이 계획에서는 하지 않는다.
- [ ] **Step 5: 커밋**
```bash
git add docs/local-data.md docs/release/v1.65.0.md docs/superpowers/specs/2026-12-01-session-turn-record-design.md docs/superpowers/plans/2026-12-01-session-turn-record.md
git commit -m "docs: describe session turn records for v1.65.0"
```
