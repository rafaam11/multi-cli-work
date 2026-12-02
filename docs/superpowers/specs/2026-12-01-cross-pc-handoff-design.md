# Drive 발행과 다른 PC 세션 목록 (PC 간 이어받기 P2)

- 작성: 2026-12-01 · 상태: **초안** · 대상 릴리스: v1.66.0
- 상위 계획: `C:\Users\PC\.claude\plans\g-s-agents-pickle-vectorized-dragonfly-of-4dead212-898b-4182-89ed-1d41adc6393f.md`의 Phase 2. 선행: P1 `docs/superpowers/specs/2026-12-01-session-turn-record-design.md`(v1.65.0). 후속: P3 이어받기, P4 퇴근, P5 HM 흡수.
- 출처 요구: `G:\내 드라이브\S_세컨드브레인\Agents\pickle\mcw-spec-draft-261201.md`

## 1. 배경

P1은 세션마다 마지막 요청·답변과 git 상태를 이 PC의 `userData/handoff/local.json`에 남긴다. 이 기록은 아직 이 PC 밖으로 나가지 않는다.

사용자는 PC 3대(회사 데스크톱·랩톱, 집 데스크톱)를 오간다. 다른 PC는 보통 꺼져 있다. 그래서 상대 PC가 켜져 있어야 하는 Tailscale 원격 연결로는 "회사에서 어디까지 했나"를 집에서 볼 수 없다.

P2는 이 PC의 기록을 Google Drive의 자기 폴더에 내보내고, 다른 PC들이 내보낸 기록을 홈 화면에 보여 준다. 사용자는 거기서 인계문을 복사해 새 세션에 붙이거나, 상대 PC가 켜져 있으면 원격 창으로 연다. 원클릭 이어받기는 P3다.

## 2. 목표 · 비목표 · 반목표

**목표**
- 이 PC의 세션 기록을 `<Drive>\_config\multi-cli-work\pcs\<hostId>\`에 발행한다. PC 요약 1개와 세션별 인계 기록이다.
- 다른 PC들의 발행 기록을 읽어 홈 카드 "다른 PC에서 하던 일"에 보여 준다. PC → 프로젝트 순으로 묶고, 프로젝트마다 가장 최근 세션 1건이다(사용자 결정).
- 상세 창에서 마지막 요청·답변 전문, git 상태, 변경 파일을 보여 주고 "인계문 복사"를 제공한다(사용자 결정).
- 같은 PC가 Tailscale 원격 PC로 등록돼 있으면 잇는다. PC 줄에 "원격 연결됨"을 표시하고 "원격으로 열기"를 둔다(사용자 결정).
- 설정 "PC · 프로필"에 PC 이름, "턴 기록"·"Drive 발행" 토글, Drive 상태, "이 PC 기록 지우기"를 둔다(P1 spec §3-3에서 넘어온 몫).
- P1에서 넘어온 결함 3건을 고친다(§4.8).

**비목표**
- 이 PC에서 바로 이어받기(새 세션 생성·인계문 주입·ff-pull)와 `claims.json`. P3다.
- 퇴근 버튼과 authored 인계문. P4다. P2의 형식에는 `authored: null` 자리만 둔다.
- 트랜스크립트 전체, 스크롤백, 토큰 수 발행.
- 다른 PC 폴더에 쓰기. 어떤 경우에도 하지 않는다.

**반목표**(동작은 하지만 이렇게 되면 실패)
- Drive가 없거나 느리거나 쓰기에 실패할 때 앱이 멈추거나 느려진다.
- 다른 PC 폴더의 파일이 바뀐다(mtime 포함).
- 개발 실행(`npm run dev`)이나 테스트 실행(`MULTI_CLI_WORK_USER_DATA`로 격리한 실행)이 실제 Drive에 폴더를 만든다.
- 앱을 다시 켰다는 이유만으로 다른 PC 홈 카드의 시각이 "방금"으로 바뀐다.
- 앱을 켤 때마다 바뀌지 않은 인계 파일 수백 개를 Drive에 다시 쓴다.
- 종료가 눈에 띄게 늦어진다. 기준: 발행 때문에 늘어나는 종료 시간이 3초를 넘는다.

### 접근 방식 (다른 PC와 무엇으로 주고받나)

상위 계획 인터뷰에서 "Google Drive 폴더"로 정했다. 비교는 아래와 같다.

| 방식 | 장점 | 단점 | 결정 |
|---|---|---|---|
| **Drive 폴더에 PC별 JSON 파일** | 상대 PC가 꺼져 있어도 남는다. 이미 프로필 내보내기가 같은 폴더(`_config\multi-cli-work`)를 쓴다. 서버가 필요 없다 | 동기화 지연(수 초~수 분). 파일 단위 충돌 위험 → PC마다 자기 폴더에만 쓰는 규칙으로 없앤다 | **채택** |
| Tailscale 원격으로 상대 PC에 직접 질의 | 실시간이다. 이미 원격 PC 기능이 있다 | 상대 PC가 꺼져 있으면 아무것도 볼 수 없다. 핵심 요구(그냥 퇴근)를 못 채운다 | 보조로만 사용(켜져 있을 때 "원격으로 열기") |
| Drive 안 git 저장소 | 이력이 남는다 | 동기화 클라이언트가 `.git`을 깨뜨린다(전역 지침이 금지) | 기각 |

## 3. 확인한 사실과 스파이크

| 항목 | 결과 | 설계 반영 |
|---|---|---|
| Drive tmp→rename (`G:\내 드라이브`, 스트리밍 모드, P1 스파이크) | 100회 중 100회 성공. 재시도 0, 남은 tmp 0, 중앙값 18~26ms, 최대 61ms | 원자적 쓰기를 그대로 쓴다. 다른 모드·PC에 대비해 EPERM·EBUSY·EACCES 재시도를 더한다 |
| hostId | `RemoteDeviceStore.hostId()`(`remote/device-store.ts:88`)가 `randomUUID()`로 만들어 `userData/remote-devices.json`에 저장한다. 원격 페어링 응답도 같은 값을 준다(`remote/remote-access.ts:66,77`, `remote/remote-session-hub.ts:366`) | 이 값을 Drive 폴더명으로 쓴다. 다른 PC의 폴더명이 이 PC의 `RemoteHostInfo.hostId`(`shared/remote-types.ts:375`)와 같으므로 원격 PC와 그대로 짝지어진다 |
| 세션 환경 변수 | `runtime.ts:388`의 `sessionEnvironment`는 바뀔 수 있는 객체다. coordinator가 세션을 띄울 때마다 펼친다(`terminal-coordinator.ts:887-888`). `runtime.ts:610`도 이 방식으로 값을 늦게 채운다 | "턴 기록" 토글은 이 객체에서 `MULTI_CLI_WORK_TURN_DIR`을 넣고 뺀다. 새로 여는 세션부터 적용된다 |
| 종료 단계 | `runtime-disposal.ts`의 `createRetryableDisposer`는 한 단계가 throw하면 그 자리에서 멈춘다. `coordinator.shutdown()`(`runtime.ts:1406`)이 실패하면 `handoff.stop()`(1407)이 돌지 않는다 | §4.8-3 |
| Drive 루트 탐지 | `detectPcRoots`(`settings/pc-roots.ts:33`)는 **동기** `existsSync`/`statSync`로 약 46개 경로를 본다. `PcRootsProvider`가 결과를 캐시하고, 앱 시작과 설정의 "다시 찾기"(`ipc.ts:305`)만 갱신한다 | 상위 계획의 "60초마다 redetect"를 줄인다(아래 3번) |
| 프로필 경로 | `profile/profile-gateway.ts:44`가 `<drive>\_config\multi-cli-work\profile.json`을 쓴다 | 같은 상위 폴더 아래에 `pcs\`를 둔다 |
| e2e·개발 실행 격리 | 기존 e2e 12개가 모두 `MULTI_CLI_WORK_USER_DATA`를 설정한다. `npm run dev`는 설정하지 않지만 userData 폴더가 설치본과 다르다(`package.json`의 `name`은 `multi-cli-work`, `productName`은 `build` 아래에만 있음). 그래서 hostId도 따로 생긴다. 이 PC에는 실제 `G:\내 드라이브`가 있어 그대로 두면 탐지된다 | 아래 4번 |
| P1 `updatedAt` | `buildSessionRecord`가 갱신할 때마다 현재 시각을 넣는다(`handoff/session-snapshot.ts:74`). 상태 이벤트마다, 그리고 앱을 켤 때 열린 세션마다 바뀐다 | 아래 8번 |
| 앱 종료와 `exit` | `coordinator.shutdown()`(`terminal/terminal-coordinator.ts:792-807`)이 PTY를 멈추면 세션마다 `exit`가 온다 | 아래 9번 |

**상위 계획과 달라진 점**(모두 제 판단)
1. **원격 호스트 모듈 경로 정정.** 계획이 인용한 `src/main/remote/host-registry.ts`는 없다. 원격 PC 목록은 `createRemoteHostsService`(`runtime.ts:887`), IPC `remote-hosts:*`(`ipc.ts:912-924`), preload `remoteHosts`(`preload/index.ts:364-373`), 타입 `RemoteHostView`(`shared/remote-types.ts:393`)에 있다.
2. **원격 링크 상태는 렌더러에서 붙인다.** 계획은 `handoff:list-pcs`가 링크 상태까지 붙인 목록을 준다고 했다. 렌더러에는 이미 `remoteHosts.list()`와 `onChanged`가 있으므로(`RemoteHostsSection.tsx:26-27`) main은 Drive 내용만 주고, 렌더러의 순수 함수가 hostId로 조인한다. main 쪽 결합이 하나 줄고, 링크가 바뀔 때 Drive를 다시 읽지 않아도 된다.
3. **Drive가 없을 때의 재탐지 주기.** 동기 stat 46회를 60초마다 메인 스레드에서 돌리지 않는다. 연결이 끊긴 네트워크 드라이브 문자가 있으면 한 번에 수 초 걸릴 수 있다.
   - 사용자가 Drive 루트를 직접 지정하지 않았고 탐지 결과도 없을 때만 재탐지한다.
   - 앱 시작 뒤 1·2·5·10분에 한 번씩, 그 뒤로는 10분마다 `pcRoots.redetect()`를 부른다. 부팅 직후 Google Drive가 MCW보다 늦게 붙는 경우를 잡기 위한 것이다.
   - 설정의 "다시 찾기"·루트 지정·지우기를 누르면 바로 다시 본다.
4. **격리 실행과 개발 실행은 Drive를 쓰지 않는다.**
   - 조건: `MULTI_CLI_WORK_HANDOFF_DIR`이 없고, `MULTI_CLI_WORK_USER_DATA`가 있거나(e2e) 패키징되지 않은 실행(`!app.isPackaged`, `npm run dev`·`npm start`)이다.
   - 이때는 Drive가 없는 것으로 본다(상태 `drive-missing`).
   - 이유: 그대로 두면 개발 실행마다 따로 생긴 hostId로 가짜 PC가 Drive에 생긴다. 다른 PC 홈 카드에 같은 hostname의 PC가 하나 더 보이게 된다.
   - 개발 중에 발행을 시험하려면 `MULTI_CLI_WORK_HANDOFF_DIR`을 준다. 이 값은 항상 우선한다.
5. **발행 해시를 로컬에 기억한다.** `userData/handoff/published.json`에 파일별 해시를 둔다. 앱을 켤 때 바뀌지 않은 인계 파일을 다시 쓰지 않는다(§4.3).
6. **발행을 끌 때 `online:false`를 한 번 쓴다.** 직전에 발행한 `pc.json`의 `online`만 false로 바꿔 쓴다. 새 세션 내용은 쓰지 않는다. 그러지 않으면 다른 PC에 이 PC가 계속 "응답 없음"으로 남는다. 이번 실행에서 발행한 적이 없으면 쓰지 않는다.
7. **모듈 하나를 더 둔다.** `cross-pc-service.ts`가 Drive 루트·hostId·상태·재탐지를 맡고, publisher와 reader를 묶어 IPC에 하나의 창구로 보인다.
8. **활동 시각은 턴 시각이다.**
   - P1 `updatedAt`을 그대로 발행하면 재시작 직후 열린 세션이 모두 "방금"으로 보인다. 7일 필터를 통과하고, 프로젝트별 최신 1건 선택도 뒤섞인다. 해시도 매번 달라져 인계 파일을 다시 쓴다.
   - 그래서 발행 형식은 `updatedAt` 대신 `lastActivityAt`을 쓴다. 마지막 요청 시각과 답변 시각 중 늦은 것이다.
   - 사용자가 알고 싶은 것은 "어디까지 했나"이므로, 마지막으로 갱신한 시각보다 마지막 턴 시각이 맞다.
9. **종료 중에는 git을 다시 읽지 않는다.**
   - 문제: 앱을 종료하면 세션마다 `exit`가 오고, §4.8-1에 따라 바로 갱신한다. 이때 git을 읽으면(세션마다 최대 3초) Drive flush 3초에 더해 종료가 6초 넘게 늘 수 있다. §2 반목표의 3초를 넘는다.
   - 대책: 종료가 시작되면 갱신은 턴 파일만 다시 읽고, git은 그 세션의 직전 값을 쓴다(§4.8-3).
   - 대가: 마지막 턴이 끝나고 2초 안에 종료하면 git 정보가 한 번 전의 것일 수 있다.

## 4. 설계

### 4.1 흐름

```
[이 PC]
HandoffService(P1) ── onChange ──▶ DrivePublisher ── 5초 묶기, 최소 15초 간격 ──▶ DriveStore.writeOwn
   local.json                         │  해시 비교(published.json)                  pcs/<내 hostId>/
                                      └─ 10분 heartbeat, 종료 때 online:false        handoffs/<sessionId>.json
                                                                                      pc.json (마지막에)
[다른 PC들]
DriveStore.listOtherPcs ◀── 60초 폴링 ── CrossPcReader ── 바뀌면 handoff:pcs-changed ──▶ 렌더러
  pcs/<다른 hostId>/pc.json (mtime·size가 같으면 다시 파싱하지 않음)

[렌더러]
handoff.listPcs() + remoteHosts.list() ──▶ cross-pc-model(순수) ──▶ 홈 카드
카드 클릭 ──▶ handoff.read(hostId, sessionId) ──▶ CrossPcHandoffPanel ──▶ buildHandoffPrompt ──▶ 클립보드
```

### 4.2 Drive 레이아웃과 형식

**레이아웃**

```
<base> = MULTI_CLI_WORK_HANDOFF_DIR ?? <Drive 루트>\_config\multi-cli-work
<base>\
  profile.json                      (기존, 손대지 않음)
  pcs\<hostId>\
    pc.json                         PC 요약 = 세션 등록부
    handoffs\<sessionId>.json       세션별 인계 기록
```

- 이 PC는 `pcs\<자기 hostId>\` 아래에만 쓰고 지운다.
- `hostId`와 `sessionId`는 모두 `^[A-Za-z0-9-]{1,64}$`에 맞아야 한다. 맞지 않는 세션은 발행하지 않는다(P1 `TURN_FILE_PATTERN`과 같은 문자 집합).
- `claims.json`은 P3에서 만든다.

**형식** (`src/shared/cross-pc-types.ts`, 입력은 P1 `LocalHandoffSnapshot`)

```ts
export const PC_SNAPSHOT_FORMAT = "multi-cli-work-pc";
export const PC_HANDOFF_FORMAT = "multi-cli-work-handoff";
export const CROSS_PC_VERSION = 1;
export const CROSS_PC_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

export interface PcSessionSummary {
  sessionId: string;
  kind: string;                       // LocalSessionRecord.kind
  provider: TurnProvider | null;
  label: string;
  status: TerminalStatus;
  lastActivityAt: string;             // 마지막 요청·답변 시각 중 늦은 것 (§3 달라진 점 8)
  closedAt: string | null;
  project: { name: string; path: string; pathKind: "logical" | "absolute" };
  workProject: string | null;         // 업무 프로젝트 이름
  git: { branch: string; head: string; remote: string | null;
         changedCount: number | null; ahead: number | null; behind: number | null } | null;
  lastPrompt: { text: string; at: string } | null;   // 300자로 자름
  lastReplyAt: string | null;
}

export interface PcSnapshot {        // pc.json
  format: typeof PC_SNAPSHOT_FORMAT;
  version: 1;
  hostId: string;
  pcName: string;
  appVersion: string;                 // app.getVersion()
  online: boolean;
  writtenAt: string;
  sessions: PcSessionSummary[];       // lastActivityAt 최신순
}

export interface PcHandoffFile {     // handoffs/<sessionId>.json
  format: typeof PC_HANDOFF_FORMAT;
  version: 1;
  hostId: string;
  pcName: string;
  writtenAt: string;
  session: PcSessionSummary;
  lastPrompt: LocalSessionRecord["lastPrompt"];      // P1 그대로(4,000자)
  lastReply: LocalSessionRecord["lastReply"];        // P1 그대로(12,000자)
  replyMatchesPrompt: boolean;
  git: GitContext | null;                            // changedFiles 포함
  authored: null;                                    // P4 전까지 항상 null
}
```

- **경로**: `toLogicalPath(projectRoot ?? cwd, pcRoots.logicalRoots())`(`shared/logical-path.ts:25`)가 값을 주면 그것을 쓰고 `pathKind:"logical"`이다. null이면 절대 경로를 그대로 쓰고 `pathKind:"absolute"`이다.
- **프로젝트 이름**: runtime이 `projectId`로 등록 프로젝트(`readProjectRegistry`, `runtime.ts:365`)와 업무 프로젝트(`members`에 그 `projectId`가 있는 것)를 찾아 넘긴다.
  - 이름은 `displayName`을 다듬은 값, 비면 루트 폴더명이다(렌더러 `projectName`, `session-labels.ts:49`와 같은 규칙).
  - 프로젝트를 못 찾으면 cwd 폴더명, 경로는 cwd다.
- **활동 시각**: `lastPrompt.at`과 `lastReply.at`을 `Date.parse`로 비교해 늦은 쪽의 ISO 문자열을 그대로 쓴다. 둘 다 없으면 P1 `updatedAt`을 쓴다. P1은 턴이 있어야 레코드를 만들므로 이 경우는 드물다. P1 `updatedAt`은 발행 형식에 들어가지 않으므로 해시에도 들어가지 않는다.
- **300자 자르기**: UTF-16 기준 300자. 서로게이트 쌍을 가르지 않는다. 공백은 접지 않는다(표시 쪽이 접는다).
- **보존**: `pc.json`의 세션 목록은 `local.json`과 같다(닫힌 세션 14일, 최대 200개). `local.json`에 없는 세션의 인계 파일은 자기 폴더에서 지운다.
- **읽는 쪽 규칙**: 모르는 필드는 무시한다. `version`이 1보다 크면 그 PC를 건너뛴다. `format`이 다르거나 `hostId`가 폴더명과 다르면 건너뛴다.

### 4.3 main 쪽 모듈 (`src/main/handoff/`)

| 파일 | 역할 |
|---|---|
| `atomic-write.ts` | P1 `handoff-service.ts:50`의 `writeFileAtomic`을 옮긴다. 선택 인자로 재시도(EPERM·EBUSY·EACCES, 50ms 간격 최대 5회)를 받는다. `HandoffService`는 재시도 없이 그대로 쓴다 |
| `drive-store.ts` | `<base>`와 hostId를 받아 경로를 조립한다. 자기 폴더 쓰기·지우기, 다른 PC 읽기, tmp 청소 |
| `pc-snapshot.ts` | 순수 함수. `LocalHandoffSnapshot` + 프로젝트 조회 결과 + 논리 루트 + PC 정보 → `PcSnapshot`과 `PcHandoffFile[]` |
| `drive-publisher.ts` | 언제·무엇을 쓸지. 묶어 쓰기, 해시 비교, heartbeat, 끄기, 종료 flush |
| `cross-pc-reader.ts` | 다른 PC 폴링, 캐시, 변경 이벤트 |
| `cross-pc-service.ts` | `<base>` 결정, hostId, Drive 상태, 재탐지 일정. publisher·reader를 묶고 IPC 창구가 된다 |

**`drive-store.ts`**
- **자기 폴더 보호**: 쓰기·지우기 함수는 `pc.json` 또는 `handoffs/<id>.json`이라는 상대 이름만 받는다. 조립한 절대 경로가 `pcs\<자기 hostId>\` 아래인지 `isUnderRoot`(`shared/logical-path.ts:58`)로 한 번 더 확인하고, 아니면 throw한다. 다른 PC 폴더에 쓰는 함수는 만들지 않는다.
- **tmp 청소**: 시작할 때 자기 폴더(`handoffs\` 포함)에서 60초 넘은 `*.tmp`를 지운다.
- **다른 PC 목록**: `pcs\` 아래 폴더 중 이름이 id 패턴에 맞고 자기 hostId가 아닌 것만 본다. `pc.json`을 `stat`하고, 호출자가 넘긴 직전 `mtimeMs`·`size`와 같으면 읽지 않는다.
- **인계 파일 읽기**: `(hostId, sessionId)`를 패턴으로 검사하고 경로는 여기서만 조립한다. 없거나 깨졌거나 `format`·`hostId`·`session.sessionId`가 맞지 않으면 null.
- **자기 폴더 지우기**: `pcs\<자기 hostId>\`를 통째로 지운다. Drive for desktop은 지운 파일을 Drive 휴지통으로 옮긴다.

**`drive-publisher.ts`**
- **계기**: `HandoffService`의 `onChange`, 설정 변경(PC 이름·발행 켜기), Drive 루트 변경, 시작. 계기가 오면 5초 뒤 한 번 돈다. 직전 실행 시작에서 15초가 지나지 않았으면 15초가 될 때까지 미룬다. 실행 중에 계기가 오면 끝난 뒤 한 번 더 돈다.
- **한 번의 실행**
  1. `cross-pc-service`에서 `<base>`·hostId를 받는다. 없으면 상태만 갱신하고 끝낸다.
  2. `handoff.local()`과 프로젝트 조회로 `pc-snapshot`을 만든다.
  3. 인계 파일마다 `writtenAt`을 뺀 내용의 sha256을 `published.json`의 값과 비교해 바뀐 것만 쓴다.
  4. `local.json`에 없는 세션의 인계 파일을 지운다.
  5. 마지막으로 `pc.json`을 쓴다. `writtenAt`을 뺀 해시가 같고 heartbeat 때가 아니면 건너뛴다. 인계 파일을 먼저 쓰는 것은 읽는 쪽이 목록에 있는 파일을 찾을 확률을 높이기 위해서다. 동기화 순서는 보장되지 않으므로 읽는 쪽은 파일이 없을 수 있다고 본다.
  6. 성공하면 `published.json`을 갱신하고 `lastPublishedAt`을 적는다. 하나라도 실패하면 상태를 `write-failed`로 두고 오류 메시지를 남긴다. 다음 계기에 다시 시도한다.
- **`published.json`**(`userData/handoff/published.json`): `{format:"multi-cli-work-published", version:1, base, hostId, pcHash, handoffs:{[sessionId]: hash}}`.
  - `base`나 `hostId`가 지금과 다르면 무시하고 비운다.
  - 시작 후 첫 실행에서 자기 `handoffs\`를 `readdir`해 실제로 없는 항목은 해시에서 지운다. 다른 경로로 지워진 파일을 다시 쓰기 위해서다.
  - 깨졌으면 비운 것으로 본다. 그러면 한 번 전부 다시 쓴다.
- **heartbeat**: 발행이 켜져 있으면 10분마다 `pc.json`을 다시 쓴다(`writtenAt` 갱신).
- **끄기**(`setEnabled(false)`): 타이머를 멈추고, 이번 실행에서 발행한 `pc.json`이 있으면 `online:false`로 한 번 쓴다(§3 달라진 점 6). 상태는 `off`.
- **종료**(`stop({ timeoutMs: 3000 })`): 타이머를 멈추고, 진행 중 실행을 기다린 뒤 `online:false`로 마지막 실행을 한 번 한다. 전체를 3초로 자른다. 시간이 넘으면 기다리지 않고 돌아간다. 남은 tmp는 다음 시작의 청소가 지운다.
- **실패**: 어떤 실패도 throw로 앱에 올리지 않는다. 로그와 상태에만 남긴다.

**`cross-pc-reader.ts`**
- 시작할 때 한 번, 그 뒤 60초마다 `listOtherPcs`를 부른다. PC별로 `{mtimeMs, size, snapshot}`을 캐시한다.
- JSON이 깨졌으면 그 PC의 직전 정상 값을 유지한다. 폴더가 사라지면 캐시에서 뺀다.
- 목록이 바뀌었으면(추가·삭제·재파싱) 한 번 알린다 → runtime이 `handoff:pcs-changed`를 보낸다.
- `<base>`가 바뀌면 캐시를 비우고 바로 다시 읽는다.
- 발행 토글과 무관하게 돈다. 발행을 꺼도 다른 PC 기록은 볼 수 있다.
- 스트리밍 모드에서도 읽는 순간 파일을 받아 오므로 따로 처리하지 않는다.

**`cross-pc-service.ts`**
- **`<base>` 결정**
  1. `MULTI_CLI_WORK_HANDOFF_DIR`이 있으면 그 값을 쓴다.
  2. 없고, `MULTI_CLI_WORK_USER_DATA`가 있거나 `app.isPackaged`가 false면 null이다(격리·개발 실행, §3 달라진 점 4).
  3. 그 밖에는 `pcRoots.info().effective.drive`에 `_config\multi-cli-work`를 붙인다. Drive 루트가 null이거나 실제 폴더가 아니면(비동기 `stat`) null이다.
- **재탐지**: §3 달라진 점 3의 일정을 따른다. 사용자가 루트를 바꾸면 `rootsChanged()`를 불러 바로 다시 본다. 들어오는 경로는 둘이다.
  - "다시 찾기": `pc-roots:redetect`(`ipc.ts:305`) → runtime 게이트웨이 `redetect`(`runtime.ts:1083`). 그 뒤에 부른다.
  - 루트 지정·지우기: `pc-roots:choose`·`pc-roots:clear`(`ipc.ts:306-316`) → `settings.update({ pcRoots })` → `updateSettings`(`runtime.ts:907`). `if (patch.pcRoots)` 분기에서 부른다.
- **hostId**: `remoteDevices.hostId()`(`runtime.ts:741`)를 한 번 받아 둔다. 실패하면 상태를 `write-failed`로 두고 Drive 기능 전체를 쉰다(다른 PC와 자기 폴더를 구분할 수 없으므로).
- **상태**(`DriveStatus`):
  ```ts
  { state: "ok" | "off" | "drive-missing" | "write-failed";
    base: string | null; hostId: string | null; pcName: string;
    lastPublishedAt: string | null; lastError: string | null }
  ```
  - 우선순위: `<base>` 없음 → `drive-missing`, 발행 꺼짐 → `off`, 마지막 시도 실패 → `write-failed`, 그 밖 → `ok`.
  - 바뀌면 runtime이 `handoff:drive-status-changed`를 보낸다.
- **PC 이름**: `settings.handoff.pcName ?? os.hostname()`.

### 4.4 설정

`shared/settings-types.ts`에 새 절을 더한다. 바꿀 곳은 6곳이다: 인터페이스(`AppSettings` 183), Patch(203), `DEFAULT_SETTINGS`(252), `parseSettings`(436), `mergeSettingsPatch`(586), 테스트.

```ts
export interface HandoffSettings {
  turnRecord: boolean;   // 기본 true
  publish: boolean;      // 기본 true
  pcName: string | null; // 기본 null → os.hostname()
}
```

- **`pcName` 규칙**: 앞뒤 공백을 지운 1~40자, 제어 문자 없음. 빈 문자열은 null로 저장한다. `parseSettings`는 규칙에 안 맞으면 null로 읽는다. IPC 검증(`ipc-validation.ts:377` `validateSettingsPatch`, 허용 키 목록 380행에 `"handoff"` 추가)은 40자 초과·제어 문자를 거부한다.
- **프로필 제외**: PC마다 다른 값이므로 `PROFILE_EXCLUDED_SETTINGS`(`shared/profile-types.ts:15`)에 `"handoff"`를 더한다.
- **반영**(`runtime.ts:907` `updateSettings`에 `if (patch.handoff)` 분기 추가)
  - `turnRecord`: `sessionEnvironment`에서 `MULTI_CLI_WORK_TURN_DIR`을 넣거나 뺀다. 앱 시작 때(`runtime.ts:395`)도 이 값에 따른다. 이미 열린 세션은 닫을 때까지 기록한다. `HandoffService`는 계속 돈다(열린 세션의 턴 파일을 계속 받는다).
  - `publish`: `publisher.setEnabled(next.handoff.publish)`. 로컬 `local.json`은 계속 쓴다.
  - `pcName`: 발행 계기를 하나 보낸다. 모든 파일에 PC 이름이 들어가므로 한 번 전부 다시 쓴다.

### 4.5 IPC · preload

P1 `handoff:local`과 같은 배선(`ipc.ts:816`, `ipc-gateways.ts:370`, `preload/index.ts:314-319`, `shared/api-types.ts:354`)에 더한다.

| 채널 | 인자 → 결과 |
|---|---|
| `handoff:drive-status` | 없음 → `DriveStatus` |
| `handoff:list-pcs` | 없음 → `CrossPcEntry[]` = 다른 PC별 `{hostId, pcName, appVersion, online, writtenAt, sessions}`. 캐시를 그대로 준다 |
| `handoff:read` | `hostId`, `sessionId` → `{ file: PcHandoffFile, localPath: string \| null } \| null` |
| `handoff:clear-own` | 없음 → `DriveStatus`. 발행이 켜져 있으면 "Drive 발행을 먼저 끄세요"로 reject |
| 이벤트 `handoff:pcs-changed`, `handoff:drive-status-changed` | 페이로드 없음. 렌더러가 다시 읽는다 |

- **검증**: `ipc-validation.ts`에 `crossPcId(value, label)`을 더한다(`CROSS_PC_ID_PATTERN`). 파일 경로는 main만 조립한다.
- **`localPath`**: `pathKind`가 `logical`이면 `fromLogicalPath(path, pcRoots.logicalRoots())`(`shared/logical-path.ts:41`), `absolute`면 그 값. 그 경로가 실제 폴더면 돌려주고 아니면 null.
- **preload**: `window.multiCliWork.handoff`에 `driveStatus()`, `onDriveStatusChanged(cb)`, `listPcs()`, `onPcsChanged(cb)`, `read(hostId, sessionId)`, `clearOwn()`를 더한다.

### 4.6 UI

**렌더러 모델 `cross-pc-model.ts`**(순수 함수, 입력: `CrossPcEntry[]`, `RemoteHostView[]`, 현재 시각)
- **PC 상태**
  - 원격 링크가 `open`이면 "켜져 있음"이다(제 판단: 원격으로 붙어 있으면 켜진 것이 확실하다).
  - 아니면 `online`이고 `writtenAt`이 15분 이내면 "켜져 있음", `online`인데 15분을 넘었으면 "응답 없음 (N분 전)"(강제 종료·동기화 지연), `online:false`면 "꺼짐 (N시간 전)". 시각은 `relativeTime`(`session-labels.ts:54`).
- **원격**: 같은 hostId의 `RemoteHostView`가 있으면 "원격으로 열기"를 쓸 수 있다. 링크가 `open`이면 PC 줄에 "원격 연결됨" 배지를 붙인다.
- **프로젝트 묶기**: `lastActivityAt`이 7일 이내인 세션만 쓴다. `project.path`(같은 PC 안에서) 기준으로 묶고, 묶음마다 `lastActivityAt`이 가장 최근인 1건을 대표로 둔다. 나머지 세션은 상세 창의 "같은 프로젝트의 다른 세션"으로 넘긴다.
- **정렬·개수**: PC는 가장 최근 활동순, 프로젝트는 `lastActivityAt` 최신순. PC마다 5개까지 보이고 나머지는 "N개 더 보기"로 접는다(제 판단). 최근 7일 기록이 없는 PC는 보이지 않는다(제 판단). 남는 PC가 없으면 카드를 그리지 않는다.

**홈 카드 "다른 PC에서 하던 일"**(`HomeDashboard.tsx`, "세션 모니터" 카드(203행) 바로 다음)

```
다른 PC에서 하던 일
회사-데스크톱 · 꺼짐 (3시간 전)
  multi-cli-work   feat/cross-pc-handoff   P2 spec을 써 줘…            3시간 전
  harness-manager  dev                     HANDOFF.md 정리해 줘         1일 전
집-데스크톱 · 켜져 있음 · 원격 연결됨
  R_바이브코딩     —                       오늘 회의록 요약해 줘        12분 전
```

- 프로젝트 줄은 버튼이다. 항목: 프로젝트명, 브랜치(없으면 `—`), 마지막 요청 한 줄(공백 접기, 80자 말줄임, `title`에 300자), 상대 시각.
- 데이터는 새 훅 `useCrossPcHandoff()`가 `handoff.listPcs()`·`onPcsChanged`와 `remoteHosts.list()`·`onChanged`를 읽는다. preload에 `handoff`가 없어도 빈 목록으로 견딘다(P1 `use-local-handoff.ts`와 같은 방식).

**상세 창 `CrossPcHandoffPanel.tsx`**
- 모양: 기존 `<div className="modal-backdrop"><section className="confirm-dialog …" role="dialog" aria-modal="true">` 패턴. 보드 인계용 `HandoffDialog.tsx`는 그대로 둔다.
- 열 때 `handoff.read(hostId, sessionId)`를 부른다. null이면 "아직 Drive에서 받지 못했습니다. 잠시 뒤 다시 여세요."를 보이고, 요약에 있는 마지막 요청 300자만 보여 준다.
- **머리**: PC 이름·상태, 프로젝트명, 업무 프로젝트, 원래 경로, 이 PC 경로(`localPath`, 없으면 "이 PC에 없음").
- **본문**(스크롤)
  - 마지막 요청 전문, 마지막 답변 전문. `truncated`면 "(앞부분만 남음)", 답변이 null이면 "(답변 없음)". `replyMatchesPrompt`가 false면 "이 답변은 위 요청에 대한 것이 아닐 수 있습니다."
  - git: 브랜치, HEAD 7자, ahead/behind, remote. `ahead > 0`이면 "원래 PC에 푸시하지 않은 커밋 N개", `changedCount > 0`이면 "원래 PC에 커밋하지 않은 변경 N개"를 경고로 보인다.
  - 변경 파일 표(상태 2자, 경로). `changedFiles`가 null이면 "변경 파일을 읽지 못했습니다".
  - 같은 프로젝트의 다른 세션 목록. 누르면 그 세션의 인계 파일로 바꿔 보여 준다.
- **버튼**: "인계문 복사"(→ `clipboard.writeText`, 성공하면 "복사했습니다"), "원격으로 열기"(같은 hostId의 원격 PC가 있을 때만, `remoteHosts.open(hostId)`), "닫기". Esc로 닫힌다.

**인계문 `src/shared/handoff-prompt.ts`**: `buildHandoffPrompt(file: PcHandoffFile, options: { localPath: string | null }): string`. 순수 함수이고 P3가 그대로 쓴다.

```
<pcName>에서 하던 작업을 이어받는다. 먼저 `git status`로 아래 상태와 같은지 확인한다.

## 프로젝트
- 이름: <project.name> (업무 프로젝트: <workProject>)        ← workProject가 null이면 괄호 생략
- 원래 PC 경로: <project.path>
- 이 PC 경로: <localPath | "이 PC에 없음">
- 브랜치: <branch> @ <head 7자>                               ← git이 null이면 "git 정보 없음" 한 줄
- 원격: <remote | "없음">
- upstream 대비: ahead <n> / behind <n>                       ← null이면 "upstream 없음"
- 주의: 원래 PC에 푸시하지 않은 커밋 <n>개가 있다. 이 PC에는 없다.     ← ahead > 0일 때만
- 주의: 원래 PC에 커밋하지 않은 변경 <n>개가 있다. 이 PC로 넘어오지 않았다. ← changedCount > 0일 때만

## 마지막 요청 (<at>)
<text>                                                        ← truncated면 끝에 "(앞부분만 남음)"

## 마지막 답변 (<at>)
<text | "(답변 없음)">                                        ← replyMatchesPrompt false면 첫 줄에 주의 문구

## 원래 PC의 변경 파일
- <XY> <path>                                                 ← 없으면 절 생략, null이면 "(읽지 못함)"
```

- 전체 상한 16,000자. 넘치면 답변 본문 → 변경 파일 목록 → 요청 본문 순으로 뒤를 잘라 맞추고, 자른 자리에 "…(줄임)"을 붙인다. 서로게이트 쌍을 가르지 않는다.
- 시각(`at`)은 ISO 문자열 그대로 둔다. 받는 쪽이 사람과 모델 모두이므로 지역 시간 변환을 하지 않는다(제 판단).

**설정 "PC · 프로필"**(`SettingsDialog.tsx`의 `PcSettings`, 1047행)
- 지금 `PcSettings`는 `settings`를 받지 않는다. `settings`와 `onUpdate`를 넘기도록 바꾼다(1663행).
- "이 PC의 루트" 절 아래에 새 절 "다른 PC와 이어 가기"를 둔다.
  - **PC 이름** 입력란. 자리 표시는 지금 쓰는 이름(`DriveStatus.pcName`). 포커스를 잃거나 Enter일 때 저장한다.
  - **턴 기록** 토글. 설명: "끄면 새로 여는 세션부터 기록하지 않습니다. 이미 열린 세션은 닫을 때까지 기록합니다."
  - **Drive 발행** 토글. 설명: "마지막 요청·답변 발췌와 브랜치·변경 파일 경로가 Drive에 올라갑니다. 답변에 회사 코드가 섞일 수 있습니다."
  - **Drive 상태** 한 줄
    - `ok`: "`<base>` · 마지막 발행 18:40"(아직 없으면 "발행 대기 중")
    - `off`: "발행 꺼짐"
    - `drive-missing`: "Drive를 찾지 못했습니다. 위에서 Drive 루트를 지정하거나 '다시 찾기'를 누르세요."
    - `write-failed`: "쓰기 실패: <lastError>"(마지막 성공 시각이 있으면 덧붙임)
  - **이 PC 기록 지우기** 버튼. 발행이 꺼져 있을 때만 누를 수 있다. `useConfirmDialog()`(`confirm-dialog.tsx:22`)의 위험 확인을 거친다. 확인 문구: "Drive에서 이 PC 폴더(`pcs\<hostId>`)를 지웁니다. 다른 PC 기록은 그대로입니다."
- **빼는 것**: 상위 계획 초안의 타이틀바 명령 "다른 PC 작업 보기". 홈 카드로 충분하다(계획 단계에서 정함).

**스타일**: 기존 홈 카드·모니터 행 스타일을 따른다. 테마 토큰만, 11px 이상, 한 줄 말줄임, `transition: all` 금지.

### 4.7 runtime 배선

- `HandoffService`(`runtime.ts:613`)의 `onChange`에서 기존 `handoff:local-changed` 전송과 함께 `crossPc.publisher.notify()`를 부른다.
- `CrossPcService`는 `remoteDevices`(`runtime.ts:741`)를 만든 뒤에 만든다. 프로젝트 조회는 runtime이 `readProjectRegistry`·`readWorkProjectRegistry`로 한 번의 발행 실행마다 읽어 함수로 넘긴다.
- `appVersion`은 `app.getVersion()`(`runtime.ts:516`과 같은 방식).
- 종료 단계는 §4.8-3.

### 4.8 P1에서 넘어온 결함

1. **닫기 직전 답변 누락**(`handoff-service.ts:153-157`)
   - `exit` 이벤트에서는 디바운스를 기다리지 않고 그 세션의 대기 타이머를 지운 뒤 바로 갱신한다. `status`·`removed`는 지금처럼 2초 디바운스다.
   - `stop()`은 대기 중인 세션 타이머를 버리지 않고 한 번씩 바로 실행한 뒤 멈춘다. 새 이벤트는 받지 않는다. 앱 종료 직전에 끝난 턴도 `local.json`과 마지막 발행에 들어가게 하려는 것이다. 앱 종료 중이면 git은 다시 읽지 않는다(3번).
2. **감시 복구**(`handoff-service.ts:41-48`): 감시자가 `error`를 내면 닫고, 30초 뒤 다시 만든 다음 살아 있는 세션 전체를 다시 갱신한다. 다시 만들기도 실패하면 30초 뒤 또 시도한다. 멈추면(`stop`) 재시도 타이머도 지운다.
3. **종료 단계 막힘**(`runtime.ts:1394-1409`)
   - `coordinator.shutdown`·`handoff.stop`·Drive 종료를 한 단계로 묶는다. coordinator가 throw해도 `finally`에서 나머지 둘이 돈다.
   - 나머지 둘은 한 번만 도는 함수로 감싼다. 디스포저가 실패한 단계를 다시 시도해도 두 번 돌지 않는다.
   - 이 단계는 맨 처음에 `handoff.beginShutdown()`을 부른다(§3 달라진 점 9).
     - 그 뒤의 갱신은 턴 파일만 다시 읽고, git은 그 세션 레코드의 직전 값을 쓴다. 레코드가 없으면 null이다.
     - 세션 하나를 닫을 때는 지금처럼 git을 읽는다.
   - 순서: `handoff.beginShutdown()` → `coordinator.shutdown` → `handoff.stop` → `crossPc.stop({ timeoutMs: 3000 })`(publisher 종료 flush + reader 정지).
   - 그래서 발행 때문에 늘어나는 종료 시간은 Drive flush 상한 3초와 로컬 턴 파일을 읽는 시간뿐이다.
   - 정상 종료 뒤 다른 PC에는 이 PC가 "꺼짐"으로 보이고, 그때 열려 있던 세션은 상태 `exited`로 보인다. 의도한 동작이다.

### 4.9 문서

**`docs/local-data.md`**
- 3행 "앱이 만드는 파일은 전부 로컬에 있다. 텔레메트리는 없고, 아래 경로 밖으로 나가는 데이터도 없다."를 고친다. 텔레메트리는 없고, "Drive 발행"이 켜져 있으면 세션 기록 발췌가 사용자의 Google Drive 폴더로 나간다고 밝힌다.
- 표에 `handoff/published.json`(발행 해시 캐시, 지워도 됨) 행을 더한다.
- 새 절 "Drive에 올라가는 세션 기록"
  - 위치: `<Drive>\_config\multi-cli-work\pcs\<hostId>\`
  - 올라가는 것: PC 이름, 앱 버전, 세션 이름·종류, 프로젝트 이름·경로, 마지막 요청(4,000자)·답변(12,000자) 발췌, 브랜치·HEAD·remote URL(사용자 정보 제거됨)·ahead/behind, 변경 파일 경로(50개까지).
  - 올라가지 않는 것: 토큰·자격 증명, 트랜스크립트 전체, 터미널 스크롤백, 파일 내용.
  - 경고: 답변 발췌에 회사 코드나 내부 정보가 섞일 수 있다. Drive 공유 설정을 확인한다.
  - 끄는 법: 설정 > PC · 프로필 > "Drive 발행". 지우는 법: 끈 뒤 "이 PC 기록 지우기". 지운 파일은 Drive 휴지통으로 간다.

**`docs/development.md`**: 개발 실행과 e2e는 Drive에 쓰지도 읽지도 않는다는 점, 시험하려면 `MULTI_CLI_WORK_HANDOFF_DIR`을 임시 폴더로 준다는 점을 적는다.

**`docs/release/v1.66.0.md`**: 새 기능, 기본값이 켜짐이라는 점과 끄는 법을 첫 단락에 쓴다.

## 5. 실패와 경계

| 상황 | 동작 |
|---|---|
| Drive 루트 없음 | 상태 `drive-missing`. 발행·읽기 모두 쉼. 재탐지 일정대로 다시 봄 |
| `npm run dev`·e2e 실행 | `MULTI_CLI_WORK_HANDOFF_DIR`이 없으면 `drive-missing`. 있으면 그 경로를 씀 |
| Drive 쓰기 실패(EPERM 등) | 50ms 간격 5회 재시도. 그래도 실패하면 `write-failed`와 오류 메시지. 앱 동작은 그대로. 다음 계기에 다시 시도 |
| 다른 PC `pc.json`이 깨짐 | 그 PC의 직전 정상 값 유지. 처음부터 깨졌으면 그 PC를 보이지 않음 |
| `pc.json`에 있는 세션의 인계 파일이 아직 없음(동기화 중) | 상세 창에 "아직 Drive에서 받지 못했습니다" |
| 같은 hostId를 두 PC가 씀(`userData` 통째 복사) | 감지하지 않는다. 알려진 한계로 릴리스 노트에 적는다 |
| 이 PC 경로에 프로젝트 폴더 없음 | `localPath: null`, "이 PC에 없음". 인계문에도 그대로 적음 |
| 다른 PC가 더 새 버전 형식(`version: 2`)을 씀 | 그 PC를 건너뛴다. 로그 한 줄 |
| PC 시계 차이 | 판정 기준이 15분이라 몇 초~몇 분 차이는 무시한다 |
| 종료가 3초 안에 안 끝남 | 기다리지 않고 종료. 다른 PC에는 "응답 없음"으로 보였다가 다음 실행에서 고쳐진다 |

## 6. 테스트

| 파일 | 확인할 것 |
|---|---|
| `atomic-write.test.ts` | 성공 시 tmp 없음, 실패 시 tmp 지움, EPERM 두 번 뒤 성공, 5회 넘으면 throw |
| `drive-store.test.ts` | 자기 폴더 쓰기·지우기, `..`·다른 hostId 경로 거부, 60초 넘은 tmp만 청소, 다른 PC 목록에서 자기·잘못된 이름 폴더 제외, mtime·size가 같으면 읽지 않음, 인계 파일 `format`·`hostId`·`sessionId` 불일치는 null, `clearOwn`이 다른 PC 폴더를 건드리지 않음 |
| `pc-snapshot.test.ts` | 논리/절대 경로, 프로젝트 이름 대체값(등록 프로젝트 → 폴더명), 업무 프로젝트 이름, 300자 자르기와 서로게이트, `changedFiles: null` 보존, 패턴에 안 맞는 sessionId 제외, `authored: null`, `lastActivityAt`은 요청·답변 중 늦은 시각(둘 다 없으면 `updatedAt`), 세션 순서는 `lastActivityAt` 최신순 |
| `drive-publisher.test.ts`(가짜 시계·가짜 store) | 5초 묶기, 15초 간격, 실행 중 계기 → 한 번 더, 해시 같으면 안 씀, `writtenAt`만 다르면 안 씀, P1 `updatedAt`만 바뀐 갱신은 안 씀, 인계 파일이 `pc.json`보다 먼저, `local.json`에 없는 파일 지움, heartbeat 10분, `published.json`의 base·hostId 불일치 무시, 시작 시 사라진 파일 다시 씀, 끄면 `online:false` 한 번(발행 이력 없으면 안 씀), 종료 시 `online:false`와 3초 상한, 실패 시 상태 `write-failed`이고 throw 없음 |
| `cross-pc-reader.test.ts` | 60초 폴링, mtime 같으면 재파싱 안 함, 바뀌면 이벤트 한 번, 깨진 JSON은 직전 값 유지, 폴더 사라지면 제거, `version: 2` 건너뜀, base 변경 시 캐시 비움 |
| `cross-pc-service.test.ts` | `HANDOFF_DIR` 우선(패키징 안 된 실행에서도), `HANDOFF_DIR` 없이 `USER_DATA`가 있거나 패키징 안 된 실행이면 `drive-missing`, Drive 없을 때 1·2·5·10분 뒤 재탐지, 사용자 지정 루트가 있으면 재탐지 안 함, `rootsChanged()` 즉시 반영, 상태 우선순위, `clearOwn`은 발행 중이면 reject |
| `handoff-prompt.test.ts` | 절 구성, git null, ahead·미커밋 경고, `localPath` 없음 표기, `replyMatchesPrompt: false` 주의, 16,000자 상한과 줄이는 순서, 서로게이트 |
| `handoff-service.test.ts`(기존에 추가) | `exit`는 즉시 갱신, `stop()`이 대기 갱신을 실행, `beginShutdown()` 뒤 갱신은 git을 읽지 않고 직전 값을 씀(턴 파일은 다시 읽음), 감시자 오류 → 30초 뒤 재생성과 전체 갱신, 재생성 실패 시 다시 예약 |
| `settings-types.test.ts`, 프로필 테스트 | 기본값, `pcName` 다듬기·길이·제어 문자, 병합, 프로필 내보내기에 `handoff` 없음 |
| `ipc-validation`·`ipc.test.ts` | 새 채널 배선, id 패턴 거부, `handoff` 설정 patch 검증 |
| `runtime-disposal` 관련 테스트 | coordinator 단계가 throw해도 handoff·Drive 종료가 한 번 돌고, 재시도해도 두 번 돌지 않음 |
| `cross-pc-model.test.ts`(렌더러) | 7일 필터, 프로젝트별 최신 1건, 켜짐·응답 없음·꺼짐 판정, 링크 `open`이면 켜짐, 원격 등록 여부, 5개 초과 접기, 빈 결과 |
| `HomeDashboard`·`CrossPcHandoffPanel`·`SettingsDialog` 테스트 | 카드 숨김/표시, 줄 클릭 → 상세, null 파일 안내, 복사 버튼이 `clipboard.writeText` 호출, 원격 버튼 표시 조건, 설정 토글·이름 저장·지우기 버튼 비활성 조건과 확인창 |
| e2e `cross-pc-handoff.spec.ts` | `MULTI_CLI_WORK_HANDOFF_DIR`에 가짜 다른 PC 폴더(`pc.json` + 인계 파일)를 심는다. 홈 카드에 PC·프로젝트가 보이고, 상세 창에 답변 전문이 보이고, "인계문 복사" 뒤 클립보드에 인계문 첫 줄이 있다. 앱이 자기 hostId 폴더에 `pc.json`을 만든다. 심은 폴더의 파일 mtime은 그대로다 |

**수동 확인**
1. **두 PC 실측**: v1.66.0을 깐 두 PC에서 한 턴씩 돌린 뒤, 각 PC 설정의 Drive 상태가 "마지막 발행 …"인지, 상대 PC 홈 카드에 그 프로젝트가 보이는지 본다. 나머지 PC는 설치 뒤 같은 방법으로 확인한다(상위 계획: 별도 스파이크 없음).
2. **mtime**: 두 PC의 `pcs\` 아래 폴더 mtime을 비교해 각 PC가 자기 폴더만 바꿨는지 본다.
3. **지우기**: 발행을 끄고 "이 PC 기록 지우기"를 누른 뒤 자기 폴더만 사라지고 Drive 휴지통에 들어갔는지 본다.
4. **종료**: Drive가 붙은 상태로 앱을 정상 종료한 뒤 다른 PC에서 그 PC가 "꺼짐"으로 보이는지 본다.

## 7. 수용 기준

- PC A에서 턴이 끝나고 Drive가 동기화되면, PC B 홈 카드에 그 프로젝트와 마지막 요청이 보인다.
- "인계문 복사"를 새 세션에 붙이면 프로젝트·브랜치·마지막 요청·답변·경고가 들어 있어 바로 이어 갈 수 있다.
- Drive를 빼거나 쓰기에 실패해도 앱은 정상이고, 상태는 설정에 보인다.
- 다른 PC 폴더의 파일과 mtime은 바뀌지 않는다.
- 발행을 끄고 "지우기"를 누르면 자기 폴더만 사라진다.
- 앱을 다시 켜도 내용이 바뀌지 않은 인계 파일은 다시 쓰지 않는다(지난 실행 전에 이미 닫힌 세션). 다른 PC 홈 카드의 시각도 바뀌지 않는다.
- e2e와 개발 실행(`npm run dev`)이 실제 Drive에 폴더를 만들지 않는다.
- `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`가 통과한다.

## 8. 구현자에게 맡기는 것

- 타입·함수의 세부 이름과 파일 안 구성. 단 §4.2의 Drive 형식(필드명, `format` 문자열, 폴더 구조)은 P3·P4와 다른 PC가 그대로 읽으므로 바꾸지 않는다.
- `useCrossPcHandoff`를 둘 위치(App 또는 HomeDashboard).
- 상세 창과 카드의 CSS 세부.
- 해시 입력을 만드는 방법(키 순서를 고정한 직렬화면 된다).
- 재탐지·폴링 타이머를 주입하는 방식(테스트에서 가짜 시계로 돌릴 수 있으면 된다).
