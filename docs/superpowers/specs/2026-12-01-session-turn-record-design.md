# 세션 턴 기록 (PC 간 이어받기 P1)

- 작성: 2026-12-01 · 상태: **승인됨(2026-12-01)** · 대상 릴리스: v1.65.0
- 상위 계획: `C:\Users\PC\.claude\plans\g-s-agents-pickle-vectorized-dragonfly-of-4dead212-898b-4182-89ed-1d41adc6393f.md`의 Phase 1. 후속 단계: P2 Drive 발행, P3 이어받기, P4 퇴근, P5 HM 흡수.
- 출처 요구: `G:\내 드라이브\S_세컨드브레인\Agents\pickle\mcw-spec-draft-261201.md`

## 1. 배경

사용자는 PC 3대(회사 데스크톱·랩톱, 집 데스크톱)를 오간다. 퇴근할 때 아무것도 적지 않고 MCW를 꺼도, 다른 PC에서 "어디서 멈췄는지"를 보고 이어 가고 싶다.

지금 MCW는 세션의 상태(작업 중·입력 대기)만 안다. **마지막에 무엇을 시켰고 무엇을 답했는지**는 남기지 않는다.
- `provider-status/<id>.json`은 훅마다 통째로 덮어쓴다.
- 스크롤백과 트랜스크립트는 기계가 다시 읽기 어렵다.

P1은 이 빈칸을 로컬에서 채운다. 다른 PC로 보내는 일(P2)과 이어받기(P3)는 이 기록 위에 올린다.

## 2. 목표 · 비목표 · 반목표

**목표**
- Claude·Codex 대화의 매 턴마다 다음을 `userData`에 남긴다. 앱이 강제 종료돼도 남는다.
  - 마지막 요청(prompt)
  - 마지막 답변(assistant 최종 메시지)
- 기록 대상은 두 가지다.
  - Claude·Codex 세션
  - PowerShell 패인에서 직접 실행한 `claude`·`codex` 대화(사용자 결정, 2026-12-01). 이렇게 실행해도 MCW 프록시가 `--settings`·`--profile`을 붙이므로 훅이 돈다(`providers/powershell-integration.ts:33-50`).
- 턴이 시작하거나 끝날 때마다 세션별 스냅샷을 `userData/handoff/local.json`에 모은다. 스냅샷에는 세션, 경로, 마지막 요청·답변, git 상태가 들어간다.
- 홈 "세션 모니터"의 각 행에 마지막 요청 한 줄을 보여 준다.

**비목표**
- Drive 발행, 다른 PC 목록, 이어받기, 퇴근 버튼(P2~P4).
- 명령만 실행하는 셸 세션. 턴 파일이 없는 세션에는 레코드를 만들지 않는다.
- 트랜스크립트 전체 보관이나 검색.

**반목표**(동작은 하지만 이렇게 되면 실패)
- 훅이 느려져 세션 상태 표시가 늦어진다. 기준: 훅 실행 시간 중앙값 증가 50ms 이상.
- 훅 실패가 세션 상태나 Linear 리마인드 동작을 바꾼다.
- 세션 계층(`terminal-coordinator.ts`, `app-state.ts`)을 고친다.

### 접근 방식 (요청·답변을 어디서 얻나)

상위 계획 인터뷰에서 정한 대로 "매 턴 기계 기록"이다. 요청과 답변을 어디서 얻을지는 아래처럼 비교했다.

| 방식 | 장점 | 단점 | 결정 |
|---|---|---|---|
| **CLI 훅 페이로드** | 원문 그대로이고 턴 상관키가 있다. 앱이 죽어도 훅은 돈다 | 훅 스크립트 3개를 고쳐야 하고 실행 시간이 늘어난다 | **채택** |
| 트랜스크립트 jsonl 파싱 | 훅을 고치지 않는다 | CLI 버전마다 형식이 바뀐다. 파일 전체를 읽어야 한다 | 보조 경로 후보(지금은 뺌) |
| 터미널 스크롤백 | 모든 세션에 쓸 수 있다 | ANSI가 섞여 요청과 답변의 경계를 알 수 없다 | 기각 |

## 3. 스파이크 결과 (2026-12-01, 이 PC)

| 항목 | 결과 | 설계 반영 |
|---|---|---|
| Claude 2.1.333 `UserPromptSubmit` | `prompt`(원문), `prompt_id`, `session_id`, `transcript_path`, `cwd`, `permission_mode` | prompt를 훅에서 바로 기록 |
| Claude `Stop` | `last_assistant_message`(최종 답변 원문), `stop_hook_active`, `prompt_id`, `effort`, `background_tasks`, `session_crons` | 13,891자 답변이 `-p` 결과와 **완전히 같았다**(잘림 없음) |
| Claude `SessionEnd` | `reason`, `prompt_id`. 답변 없음 | SessionEnd는 건드리지 않음 |
| 턴 상관키 | `prompt_id`가 같은 턴의 UserPromptSubmit·Stop·SessionEnd에 공통 | `turnKey`로 기록해 요청·답변을 정확히 짝짓는다 |
| Codex 0.172.0 (바이너리 내장 JSON 스키마) | `user-prompt-submit.command.input.prompt`: string, 필수<br>`stop.command.input.last_assistant_message`: NullableString, 필수<br>`turn_id`: 모든 턴 이벤트에 있음<br>`interrupt`에는 메시지 없음 | 같은 방식으로 기록하되 null 허용. **실행 실측은 하지 않았다**(사용자 Codex 설정을 바꾸지 않기 위해). P1 수동 검증에서 확인 |
| 훅 stdin 한글 | Claude가 띄운 powershell.exe의 입력 인코딩은 utf-8. 한글·이모지 왕복 정상. MCW 세션의 기존 `provider-status` 기록에도 `G:\내 드라이브\…` 경로가 깨지지 않고 남아 있음 | stdin 읽기 방식은 바꾸지 않는다 |
| ps1 훅 실행 시간(10회) | 빈 ps1: 중앙값 139ms<br>현재 `claude-status.ps1`(Stop): 중앙값 289ms(276~309) | 증가 허용치 +50ms(중앙값 339ms 이하) |
| Drive tmp→rename (`G:\내 드라이브`, 스트리밍 모드) | 100회 중 100회 성공(20ms 간격 60회, 2.5초 간격 40회). 재시도 0, 남은 tmp 0, 중앙값 18~26ms, 최대 61ms | P2 설계 근거. 나머지 PC 2대는 P2 착수 때 확인 |

**상위 계획과 달라진 점**(4번은 사용자 결정, 나머지는 제 판단)
1. **트랜스크립트 보조 경로(`last-turn.ts`)를 P1에서 뺀다.**
   - Claude는 답변 원문을 훅으로 준다.
   - Codex도 스키마상 필드가 필수다.
   - 기존 `readTranscriptTail`은 첫 호출에 파일 전체를 읽으므로 "64KB 꼬리 읽기"로 쓸 수 없다. 새 리더가 필요해진다.
   - 실사용에서 답변이 비는 경우가 보이면 그때 추가한다.
2. **`agent-edits.ts`를 재사용하지 않는다.**
   - 이 모듈은 모든 세션의 편집을 경로별 한 맵에 모으므로 세션별 목록이 나오지 않는다.
   - 변경 파일은 `git status --porcelain`으로 얻는다. 이어받는 쪽에 필요한 것도 이것이다.
3. **P1에는 설정 토글을 두지 않는다.**
   - 기록은 로컬 `userData`에만 남는다. 같은 내용은 이미 `~/.claude`·`~/.codex` 트랜스크립트에 있다.
   - 끄는 스위치는 P2의 "PC · 프로필" 설정 절에서 "턴 기록"·"Drive 발행" 두 토글로 함께 낸다.
4. **셸 패인 대화를 포함하고, 갱신 계기를 턴 파일 감시로 바꾼다.**
   - 셸 세션에서는 coordinator가 상태 이벤트를 내지 않는다(`terminal-coordinator.ts:732-735`).
   - 그래서 `session-turns/`를 감시하는 방식이 기본 계기다. 기존 `provider-status.ts:165-189`와 같은 방식이다.
   - 덕분에 작업 중에도 마지막 요청이 바로 갱신된다.
5. **`local.json`은 `updateJsonStore`로 쓰지 않는다.**
   - `local.json`은 턴 파일과 git에서 언제든 다시 만들 수 있는 캐시다.
   - `updateJsonStore`는 본 파일이 깨지고 `.bak`만 남으면 읽기 전용이 된다(`json-store.ts:62-70`). 그러면 이후 갱신이 모두 실패한다(`:122`).
   - 대신 메모리 상태를 두고 파일 전체를 원자적으로 교체한다. 자세한 내용은 4.3에 있다.

## 4. 설계

### 4.1 흐름

```
CLI 훅 (UserPromptSubmit) ──▶ userData/session-turns/<sessionId>.prompt.json
CLI 훅 (Stop/StopFailure/Interrupt) ──▶ userData/session-turns/<sessionId>.reply.json
                                     └▶ provider-status/<id>.json (기존, 변경 없음)
session-turns/ 감시 ─┐
coordinator 이벤트 ──┴▶ HandoffService (세션별 2초 디바운스)
  (status·exit·removed)
   └ turn 파일 2개 읽기 + git 문맥 읽기(3초 제한) ─▶ 메모리 상태 ─▶ userData/handoff/local.json (원자적 교체)
   └ 렌더러에 handoff:local-changed 알림 ─▶ 홈 세션 모니터 행에 마지막 요청
앱 시작 ─▶ 재조정(local.json 읽기 → 살아 있는 세션 다시 읽기 → 사라진 세션에 closedAt)
```

### 4.2 훅이 쓰는 파일

새 환경변수 `MULTI_CLI_WORK_TURN_DIR`을 둔다. 값은 `path.join(userData, "session-turns")`이고, `runtime.ts` `sessionEnvironment` 블록(390행 부근)에 넣는다. 변수가 없으면 훅은 턴 기록을 건너뛴다.

**`<sessionId>.prompt.json`** (UserPromptSubmit)
```json
{ "sessionId": "…", "provider": "claude", "providerConversationId": "<payload session_id | null>",
  "generation": "…", "turnKey": "<prompt_id | turn_id>",
  "at": "ISO-8601 UTC", "prompt": "…", "truncated": false }
```

**`<sessionId>.reply.json`** (Claude: Stop·StopFailure / Codex: Stop·Interrupt)
```json
{ "sessionId": "…", "provider": "claude", "providerConversationId": "…",
  "generation": "…", "turnKey": "…",
  "at": "…", "event": "Stop", "message": "… | null", "truncated": false }
```

**규칙**
- **필드 출처**
  - `sessionId`는 `MULTI_CLI_WORK_SESSION_ID`에서 온다. 셸 패인이면 셸 세션 id다.
  - `providerConversationId`는 페이로드의 `session_id`다.
  - `generation`은 `MULTI_CLI_WORK_GENERATION`에서 오며, 진단용으로만 남긴다. main은 P1에서 이 값을 비교하지 않는다. 현재 generation이 coordinator 밖으로 공개되지 않기 때문이다(`terminal-coordinator.ts:739`).
- **잘라내기**: prompt는 앞 4,000자, message는 앞 12,000자까지만 남긴다.
  - 자른 위치가 서로게이트 쌍의 앞 절반이면 한 글자 앞에서 자른다.
  - 잘랐으면 `truncated: true`.
- **필드 누락**: 필드가 없거나 문자열이 아니면 prompt 파일은 쓰지 않는다. reply 파일은 `message: null`로 쓴다. 이렇게 하면 턴이 끝났다는 사실은 남는다.
- **서브에이전트 이벤트**
  - Claude는 지금처럼 무시한다. `agent_id`가 있으면 종료한다(ps1 95행).
  - Codex 훅에는 이런 필터가 없다. 다른 대화가 같은 파일을 덮어쓰면 main이 `providerConversationId`로 걸러 낸다(4.3). 이 경우 틀린 내용을 보여 주는 대신 기록이 비어 보인다. 수동 확인 3에서 실제로 일어나는지 본다.
- **쓰기 방식**: status 쓰기와 같다.
  - 실행마다 고유한 tmp에 쓴 뒤 `Move-Item -Force`로 바꾼다. 5회 재시도하고 실패하면 tmp를 지운다.
  - 인코딩은 BOM 없는 UTF-8.
  - Python은 `tempfile.mkstemp` + `os.replace`, Node는 `writeFileSync` + `renameSync`.
- **위치**: status 쓰기 바로 뒤, SessionStart 브리프 출력 앞이다. 자체 `try { } catch { }` 안에서 실행하고 종료 코드는 0으로 둔다. Linear 리마인드 분기는 그대로 둔다.
- **Linear block 뒤의 Stop**: Stop이 Linear block을 내면 Claude가 한 턴을 더 돌고, 두 번째 Stop(`stop_hook_active: true`)이 온다. 이때 reply는 두 번째 답변으로 덮어쓴다. "마지막 답변"이라는 정의에 맞는다. 인계 답변을 고정하는 일은 P4에서 main이 맡는다.

**대상 스크립트 3개**
1. `CLAUDE_STATUS_HOOK`(ps1)
2. `CLAUDE_STATUS_HOOK_PYTHON`
3. `codex-integration.ts`의 `HOOK_SCRIPT`(Node)
   - Codex는 UserPromptSubmit·Stop·Interrupt만 쓴다.
   - Interrupt는 `message: null`, `event: "Interrupt"`로 쓴다.

### 4.3 main 쪽 모듈 (`src/main/handoff/`)

| 파일 | 역할 |
|---|---|
| `src/shared/handoff-types.ts` | `TurnPromptRecord`, `TurnReplyRecord`, `GitContext`, `LocalSessionRecord`, `LocalHandoffSnapshot` 타입과 버전 상수 |
| `turn-store.ts` | `readTurns(dir, sessionId)`: 두 파일을 읽어 검증한 뒤 `{prompt, reply}`를 돌려준다. 깨진 JSON이나 형식이 틀린 파일은 null로 처리한다<br>`cleanupTurns(dir, liveIds, now)`: 살아 있는 세션 목록에 없고 14일 넘게 바뀌지 않은 파일과 60초 넘은 `.tmp`를 지운다. 시작할 때 한 번 실행한다 |
| `git-context.ts` | `readGitContext(cwd)`: `runReadOnlyGit`으로 아래를 병렬 실행한다. 각각 타임아웃 3초<br>· `rev-parse --abbrev-ref HEAD` → branch<br>· `rev-parse HEAD` → head<br>· `-c core.quotepath=false status --porcelain=v1 -z` → 변경 파일. 최대 50개와 전체 개수<br>· `rev-list --left-right --count @{upstream}...HEAD` → behind/ahead. upstream이 없으면 null<br>· `remote get-url origin` → remote. URL의 사용자 정보(`user:token@`)는 지운다<br>저장소가 아니거나 첫 두 호출이 실패하면 null. 나머지 실패는 해당 필드만 null |
| `session-snapshot.ts` | 순수 함수 `buildSessionRecord(session, turns, git, now)`<br>· `session`은 `TerminalSessionView`에서 필요한 필드만 받는다<br>· 대화 필터와 `replyMatchesPrompt` 판정(아래)은 이 함수에서 한다 |
| `handoff-service.ts` | `HandoffService`<br>· **계기 1**: `session-turns/`를 `fs.watch`로 감시한다. 파일명 `^([a-zA-Z0-9-]+)\.(prompt\|reply)\.json$`만 받고, 파일별 25ms로 묶는다(`provider-status.ts:165-189`와 같은 방식)<br>· **계기 2**: `coordinator.onEvent`의 `status`·`exit`·`removed`. 해당 세션에 레코드나 턴 파일이 있을 때만 반응한다<br>· 두 계기 모두 세션별 2초 디바운스 뒤 갱신한다. 갱신은 턴 파일 2개, `coordinator.list()`의 세션 정보, git 문맥(`session.cwd`)을 읽는다<br>· `removed`면 `closedAt`을 지금으로 정하고, 세션 정보는 직전 레코드 값을 유지한다<br>· 턴 파일이 하나도 없는 세션에는 레코드를 만들지 않는다. 셸 세션이든 아니든 같다<br>· 시계·IO·git 리더·감시자는 주입한다(테스트용) |

**`local.json`** (`format: "multi-cli-work-local-handoff"`, `version: 1`)
```ts
interface LocalSessionRecord {
  sessionId: string;
  kind: string;                 // 세션 종류 (claude, codex, powershell, bash, …)
  provider: "claude" | "codex" | null;  // 턴 파일을 쓴 CLI. 셸 패인 대화를 구분하고 P3에서 에이전트를 고를 때 쓴다
  label: string;                // main sessionLabel (control/delivery-queue.ts:72): name || title || kind-id4
  status: TerminalStatus;
  cwd: string;
  projectId: string | null;
  providerConversationId: string | null;  // 세션 값, 없으면(셸 패인) 턴 파일 값
  lastPrompt: { text: string; at: string; turnKey: string | null; truncated: boolean } | null;
  lastReply: { text: string | null; at: string; event: string; turnKey: string | null; truncated: boolean } | null;
  replyMatchesPrompt: boolean;  // lastReply가 lastPrompt 턴의 답인가
  git: GitContext | null;
  updatedAt: string;
  closedAt: string | null;      // removed 이벤트 또는 재조정 시각
}
```

**대화 필터**
- 세션의 `providerConversationId`와 턴 파일의 `providerConversationId`가 둘 다 있는데 서로 다르면, 그 턴 파일은 없는 것으로 친다.
- Claude에서 `/clear`를 하면 대화 id가 바뀐다. 그러면 새 요청이 들어오기 전까지 `lastPrompt`가 비어 보인다. 이는 의도한 동작이다.
- 셸 패인은 세션 쪽 값이 없으므로 턴 파일을 그대로 받는다.

**`replyMatchesPrompt` 판정**
- 두 `turnKey`가 모두 있으면 같은지만 본다.
- 하나라도 없으면 두 가지를 확인한다. 대화 id가 같거나 한쪽이 없어야 하고, `reply.at >= prompt.at`이어야 한다.
- prompt나 reply 중 하나가 없으면 false다.
- 앞 턴의 답변은 버리지 않고 `lastReply`에 둔다. 예를 들어 Esc로 중단해서 Stop이 오지 않으면, prompt는 N+1번째 턴이고 reply는 N번째 턴이다. P3 이어받기 프롬프트에서 "마지막 요청은 답을 받기 전에 끊겼다"고 쓸 수 있도록 판정 결과만 따로 남긴다.

**저장 방식**
- 메모리 `Map<sessionId, LocalSessionRecord>`가 정본이다. 갱신할 때마다 파일 전체를 tmp에 쓰고 rename으로 교체한다.
- 쓰기는 한 줄로 세운다. 실패하면 로그만 남기고 throw하지 않는다.
- main 프로세스만 쓰므로 파일 잠금은 두지 않는다.

**앱 시작 재조정**
1. `local.json`을 읽는다. 없거나 깨졌거나 `format`·`version`이 다르면 빈 상태로 시작한다.
2. 턴 파일 청소(`cleanupTurns`)를 돌린다.
3. `coordinator.list()`의 세션 중 턴 파일이나 기존 레코드가 있는 것을 하나씩 다시 읽는다. git도 함께 읽는다.
4. 목록에 없는데 `closedAt`이 비어 있는 레코드는 `closedAt`을 지금으로 채운다.
5. 정리한 뒤 쓴다.

재조정 덕분에 종료할 때 대기 중이던 디바운스를 flush할 필요가 없다. 강제 종료로 빠진 갱신은 다음 시작에서 메워진다. 재조정은 coordinator가 저장된 세션을 복원한 뒤에 시작한다.

**나머지**
- **보존 정리**: 갱신할 때마다 실행한다. 닫힌 지 14일이 지난 항목을 지우고, 전체는 최근 200개까지만 남긴다.
- **git 읽기 실패**: `git: null`로 두고 레코드는 그대로 쓴다.
- **동시성**: 같은 세션의 갱신은 한 번에 하나만 돈다. 진행 중에 새 이벤트가 오면 끝난 뒤 한 번 더 돈다.
- **감시 이벤트 누락**: Windows의 `fs.watch`는 생성 이벤트를 놓칠 수 있다(`terminal-coordinator.ts:975-979`).
  - 갱신할 때 두 파일을 함께 읽으므로, 한쪽 이벤트를 놓쳐도 다음 쓰기에서 메워진다.
  - Claude·Codex 세션은 계기 2도 받는다.
  - 남는 손실은 셸 패인 대화의 첫 턴 표시가 한 턴 늦어지는 정도다.

### 4.4 IPC · preload

- **`handoff:local`**(invoke, 인자 없음) → `LocalHandoffSnapshot`. 읽기 전용이다.
- **`handoff:local-changed`**(main → renderer 이벤트, 페이로드 없음) → 렌더러가 다시 읽는다.
- **preload**: `window.multiCliWork.handoff.local()`, `window.multiCliWork.handoff.onChanged(cb)`.
- **위치**: 등록은 `ipc.ts`·`ipc-gateways.ts`의 기존 패턴을 따른다.

### 4.5 UI

**`HomeDashboard.tsx` 세션 모니터**
- 각 행의 `monitor-copy` 아래에 `monitor-last-prompt` 한 줄을 붙인다.
- 공백은 하나로 접고, 80자에서 말줄임한다. `title` 속성에는 300자까지 넣는다.
- 기록이 없으면 아무것도 그리지 않는다.

**데이터 연결**: 새 훅 `useLocalHandoff()`가 마운트할 때 읽고, `onChanged`가 오면 다시 읽는다.

**스타일**: 기존 모니터 행 스타일을 따른다. 테마 토큰만 쓰고, 글자 크기는 11px 이상, 한 줄 말줄임이다.

### 4.6 문서

**`docs/local-data.md`**에 두 행을 추가한다.
- `session-turns/`: 세션별 마지막 요청·답변. 잘라서 저장하고, 원자적으로 교체한다.
- `handoff/local.json`: 세션별 마지막 턴과 git 요약. 닫힌 세션은 14일 보존한다.

"밖으로 나가는 데이터" 문구 수정은 P2에서 한다.

**`docs/release/v1.65.0.md`**도 쓴다.

## 5. 테스트

| 파일 | 확인할 것 |
|---|---|
| `claude-integration.test.ts` (기존 방식: 생성한 스크립트를 실제로 실행) | · UserPromptSubmit → prompt 파일. 한글·이모지 왕복, `turnKey`=`prompt_id`, `providerConversationId`=`session_id`<br>· Stop → reply 파일, 4,000자/12,000자 잘라내기와 `truncated`, 서로게이트 경계<br>· `agent_id` 이벤트는 파일을 만들지 않는다<br>· `MULTI_CLI_WORK_TURN_DIR`이 없으면 파일을 만들지 않는다<br>· status 파일 내용은 그대로다<br>· Linear block 출력도 그대로다(pending이 있는 Stop)<br>· SessionEnd는 turn 파일을 바꾸지 않는다 |
| `codex-integration.test.ts` | · UserPromptSubmit·Stop·Interrupt 기록과 `providerConversationId`<br>· `last_assistant_message: null` 처리<br>· `turn_id` 기록<br>· Stop 출력 `{}` 유지 |
| `turn-store.test.ts` | 깨진 JSON, 형식 위반, 청소 규칙(살아 있는 세션 보호, tmp 60초) |
| `git-context.test.ts` | 실제 임시 저장소로 확인한다<br>· branch, head, 변경 파일. 한글 파일명은 quotepath 없이 나와야 한다<br>· upstream 없음 → ahead/behind null<br>· 저장소 아님 → null<br>· remote 사용자 정보 제거 |
| `session-snapshot.test.ts` | · `replyMatchesPrompt`: `turnKey` 일치·불일치, `turnKey` 없음과 시각 비교, 한쪽 누락<br>· 대화 필터: 다른 대화의 턴 파일 무시, 셸 패인은 그대로 받음<br>· `provider`·라벨 |
| `handoff-service.test.ts` (가짜 시계·가짜 감시자) | · 턴 파일 이벤트 → 2초 디바운스 뒤 갱신<br>· 셸 세션: 턴 파일이 있으면 레코드(`kind: powershell`, `provider: claude`), 없으면 레코드 없음<br>· git 실패해도 레코드 생성<br>· removed → `closedAt`<br>· 재조정: 사라진 세션에 `closedAt`, 깨진 `local.json` → 다시 만듦<br>· 파일 쓰기 실패해도 throw 없음<br>· 14일·200개 정리<br>· 동시 갱신 직렬화 |
| `HomeDashboard` 테스트 | 마지막 요청 줄 표시와 말줄임. 기록이 없으면 그리지 않음 |
| e2e (`fake CLI` 훅 경로) | 가짜 세션이 prompt·reply 파일을 남기면 홈 카드에 마지막 요청이 보인다 |

**수동 확인**
1. **훅 시간**: 스파이크 스크립트 방식(`time-hook.ps1`, Stop 페이로드, 10회)으로 확장한 ps1의 중앙값을 잰다. 339ms 이하면 통과.
2. **강제 종료**: Claude·Codex 세션에서 한 턴씩 돌린 뒤 작업 관리자로 MCW를 강제 종료한다. `userData/session-turns/`와 `handoff/local.json`에 마지막 턴이 남았는지 본다.
3. **Codex 실측**
   - MCW가 띄운 Codex 세션에서 `prompt`와 `last_assistant_message`가 실제로 오는지 확인한다. 스파이크에서 실행 실측을 하지 않은 항목이다.
   - Codex 하위 대화가 턴 파일을 덮어쓰는지도 함께 본다.
4. **셸 패인**: PowerShell 패인에서 `claude`를 실행해 한 턴을 돌린 뒤, 홈 세션 모니터의 그 셸 행에 마지막 요청이 보이는지 확인한다.

## 6. 수용 기준

- 강제 종료 뒤에도 마지막 턴의 요청과 답변이 `userData`에 남는다.
- ps1 훅 중앙값 증가가 50ms 미만이다.
- 훅의 턴 기록이 실패해도(디렉터리 쓰기 불가 등) 세션 상태 표시와 Linear 리마인드는 지금과 같다.
- 홈 세션 모니터에서 Claude·Codex 세션과 셸 패인 `claude`·`codex` 대화의 마지막 요청이 보인다. 작업 중에도 방금 보낸 요청으로 갱신된다.
- `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`가 통과한다.

## 7. 구현자에게 맡기는 것

- 타입과 함수의 세부 이름, 파일 안 구성.
- `useLocalHandoff`를 둘 위치(HomeDashboard 안 또는 상위).
- 말줄임 CSS의 세부.
- 단, 기록 형식(4.2의 필드명, `local.json` 구조)은 P2가 그대로 읽으므로 바꾸지 않는다.
