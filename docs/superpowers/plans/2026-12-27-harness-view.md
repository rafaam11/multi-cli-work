# MCW 하네스 화면: PC마다 설치할 것을 비교하고 맞추기

> 승인 2026-12-27. `2026-12-11-harness-engine-move.md`의 Task 6~13을 대신한다.
>
> **1차 구현에서 달라진 점**
> - 캡처는 관리 키 목록만 든 빈 폴더를 본다. 개인 값이 든 로컬 오버레이는 임시 파일로도 쓰지 않는다. 전역 문서는 `global-docs.ts`가 `USER:이름` 블록이나 제목 단위로 맞춘다.
> - Drive 목록의 도구·패키지는 id만 쓰고 설치 명령은 앱 번들에서 가져온다.
> - 내용이 같아도 하루에 한 번은 다시 쓴다. 그러지 않으면 바뀐 것이 없는 PC가 7일 뒤 "오래됨"으로 보인다.
> - `harness:refresh` 대신 `harness:preview`(올라갈 내용)를 두었다. "이 PC에만 있음"은 표가 아니라 접히는 목록이다.

## Context

PC를 바꾸거나 새로 쓸 때 플러그인, MCP, 스킬, 도구, CLI 설정, qmd 같은 로컬 서비스를 지금은 전부 손으로 맞춘다. 예전에 이 일을 하던 harness-manager는 보관됐고, 엔진은 MCW `src/main/harness/`로 옮겨 왔지만 화면과 IPC에 연결돼 있지 않아 쓸 수 없다. 기존 계획 `docs/superpowers/plans/2026-12-11-harness-engine-move.md`의 Task 6~11이 남아 있다.

**결과:** MCW에서 "하네스" 화면을 열어 다른 PC(또는 앱 기본 목록)를 고르면 차이가 표로 나오고, 고른 항목만 설치하거나 맞춘다.

**사용자 결정**
- 릴리스를 둘로 나눈다. 1차는 플러그인·MCP·스킬·도구·설정, 2차는 qmd 같은 로컬 서비스의 설치·상태·제거다.
- qmd는 개인 PC에만 설치한다. 회사 PC에서는 설치를 막고, 나머지 항목은 그대로 쓴다.

**지키는 원칙**
- 자동으로 설치하지 않는다. 미리보기에서 고른 것만 실행한다.
- 로그인, 토큰, 비밀값은 옮기지 않는다.
- 렌더러는 PC id, 토큰, step id만 보낸다. 명령은 main이 정한다.
- 관리 키와 마커 블록 밖은 바꾸지 않는다.
- 레포가 공개이므로 회사 낱말, 메모 이름, 개인 경로를 커밋하지 않는다.

## 기존 계획에서 바꾸는 점

| 코드에서 확인한 문제 | 대응 |
|---|---|
| `url` 방식 MCP를 버린다(`capture/targets.ts` `observedMcp`). 이 PC에서는 qmd와 cloudflare 5개가 빠진다 | `McpEntry`를 command형과 url형으로 나눈다 |
| MCP `args`를 그대로 옮긴다. 토큰이 든 인자나 주소가 Drive에 올라갈 수 있다 | 비밀값이 의심되면 그 서버는 이름만 남긴다 |
| 캡처는 항목을 더하기만 해서, 지운 플러그인이 정의에 남는다 | 매번 빈 폴더에서 새로 만든다 |
| 패키지·도구는 캡처 대상이 아니다 | 앱 기본 목록 중 doctor가 `ok`로 본 것만 이 PC의 정의에 넣는다 |
| 전역 `CLAUDE.md`는 전체를 마커 블록으로 덧붙인다. 내용이 중복되고, 실행 뒤에도 "다름"으로 남는다 | `AGENTS.md`처럼 섹션 단위로 비교하고 맞춘다 |
| `defaultDoctorContext`는 HM 프로필 저장소를 읽고 만든다 | 정의 폴더를 직접 받는 컨텍스트를 따로 만든다 |
| "이 PC에만 있음"을 doctor가 알려 주지 않는다 | 두 정의의 항목 목록을 따로 비교한다 |

---

## 1차 릴리스: 비교와 설치

### 1. 엔진 보완 (`src/main/harness/`)
- **MCP:** `src/shared/harness/manifest-types.ts`의 `McpEntry`에 url형(`url`, `targets`, `profiles`)을 더한다. 같은 변경을 `capture/targets.ts`, `manifest/validate.ts`, `doctor/doctor.ts`의 `checkMcp`, `install/engine.ts`의 `mcpStep`에 넣는다.
  - Claude: `claude mcp add --transport http --scope user <이름> <url>`
  - Codex: `codex mcp add <이름> --url <url>`
  - 헤더 값은 옮기지 않고, 로그인이 필요할 수 있다고 표시한다.
  - Codex가 스스로 관리하는 서버(`node_repl`, `cua_repl`, `codex_app`)는 `MCP_SKIP`에 넣는다.
  - `localhost`·`127.0.0.1`·`[::1]` 주소는 로컬 서비스의 것이므로 일반 MCP 설치에서 뺀다.
- **비밀값:** `profile-document.ts`의 `transferProblem`을 다시 쓰고, `--token 값` 형태의 인자와 주소의 키 매개변수 검사를 더한다.
- **CLAUDE.md:** `splitMarkdownSections`와 `adoptSectionsIntoBlock`을 재사용한다. `USER:QMD` 블록처럼 서비스가 소유한 부분은 비교에서 뺀다.

### 2. 이 PC의 정의 만들기 (`harness/pc-definition.ts` 신규)
- 임시 폴더에 번들의 `managed-keys.json`과 현재 전역 문서를 깔고 `TARGET_PLANNERS`를 **차례로** 계획하고 쓴다. 세 대상이 `manifest.local.json`을 함께 쓰므로 병렬로 돌리지 않는다.
- 패키지·도구는 번들(`harnessResourcesDir()`)로 `runDoctorWith`를 돌린 결과로 채운다. 설치 범위는 `full`로 고정한다.
- 개인 오버레이(`local/`)는 올리지 않는다. 옮기지 않은 항목은 이름과 이유만 메타에 적는다.

### 3. Drive 공유 (`harness/definition-store.ts` 신규)
- PC마다 파일 하나로 올린다: `<Drive>/_config/multi-cli-work/harness/<hostId>.json`. 폴더 대신 파일 하나라서 반쯤 동기화된 상태를 읽을 일이 없다.
- 위치는 `resolveHandoffBase`, 쓰기는 `handoff/atomic-write.ts`의 `writeFileAtomic`, PC id는 기존 cross-PC `hostId`를 쓴다. 개발 실행과 E2E는 `MULTI_CLI_WORK_HANDOFF_DIR`을 따른다.
- 읽을 때는 정해진 파일 이름만 받고, 크기와 `validateManifest`를 확인한 뒤 `~/.harness-manager/pc-cache/<hostId>/`에 푼다. 깨진 파일은 이유와 함께 건너뛴다. 7일 넘게 갱신이 없으면 "오래됨"으로 표시한다.
- **올리기는 기본 꺼짐이다.** 처음 켤 때 무엇이 올라가는지 보여 준다. 내용이 같으면 다시 쓰지 않는다. 끄면 이 PC의 파일을 지울지 묻는다.

### 4. 비교와 적용 (`harness/harness-service.ts` 신규)
- `compare(source)`: 대상은 다른 PC 또는 `앱 기본 목록`이다. 올라온 PC가 없는 상태에서도 새 PC 설치를 시작할 수 있다. `planInstallWith` 결과에 "이 PC에만 있음"을 합쳐 돌려준다.
- `apply(token, stepIds)`: 비교 때 만든 지문을 다시 계산해, 정의나 이 PC의 상태가 바뀌었으면 거절하고 다시 비교하게 한다. `runInstallWith`와 `InstallSession`으로 한 번에 하나만 돈다. 끝나면 이 PC의 정의를 다시 만든다.
- 이 PC에만 있는 항목은 보여 주기만 하고 지우지 않는다.

### 5. IPC와 화면
- 채널은 `harness:state`, `harness:refresh`, `harness:set-publish`, `harness:compare`, `harness:apply`, `harness:cancel`, `harness:event`다. 관례대로 `src/shared/api-types.ts`, `src/main/ipc-validation.ts`, `src/main/ipc-gateways.ts`, `src/main/ipc.ts`, `src/preload/index.ts`, `src/main/runtime.ts`에 연결한다.
- 화면은 `src/renderer/src/harness/HarnessView.tsx`에 만들고 필요할 때만 불러온다. 여는 곳은 **설정 › PC · 프로필의 "하네스 열기"**와 명령 팔레트(`commands.ts`) 두 곳이다.
- 구성
  - 위: 비교할 PC 선택, 마지막 갱신, Drive에 올리기 스위치
  - 가운데: 종류별 표(이름 / 이 PC / 고른 PC / 상태). "차이만 보기"가 기본이고, 항목을 펼치면 실행할 명령이나 파일 diff가 보인다
  - 아래: 고른 항목 실행(`confirm-dialog.tsx`로 확인), 로그, 취소, 끝난 뒤 직접 할 로그인 목록
- 실행 중 종료는 기존 종료 확인에 합치고, 진행 막대는 `window-progress.ts`를 쓴다.

### 6. 문서와 스킬
- `docs/installation.md`에 "새 PC 준비" 절을 넣는다. 순서는 MCW 설치 → 프로필 불러오기 → 하네스 비교·설치 → 로그인이다. `docs/local-data.md`에는 올라가는 내용을, `docs/development.md`에는 엔진 원칙을 적는다.
- `jinmin-setup` 스킬은 "MCW 하네스 화면을 여세요" 안내로 바꾼다. 별도 CLI(Task 12·13)는 만들지 않는다.
- 기존 계획서에 이 계획이 Task 6~13을 대체한다고 적고, 본 계획을 `docs/superpowers/plans/`에 옮긴다.

---

## 2차 릴리스: 로컬 서비스 (qmd)

> 구현 2026-12-27(`src/main/harness/services/`). 계획과 다른 점:
> - 제외 비율 확인은 예약 작업 직전이 아니라 문서를 고른 직후에 한다. 모델 2GB를 받기 전에 확인할 수 있다.
> - 멈춤은 `kb.mjs stop`을 쓰지 않는다. 저장된 pid는 재부팅 뒤 다른 프로그램 것일 수 있어, 명령줄에 설치 폴더가 있는 node만 끈다.
> - 시작은 앱의 자식 프로세스가 아니라 예약 작업으로 한다. 앱의 환경 변수가 퍼지지 않고 앱과 함께 꺼지지 않는다.
> - npm은 고정 커밋만이 아니라 잠금 파일(`npm-lock.json`)로 하위 패키지까지 고정한다.

### 7. PC 구분
- 설정에 이 PC의 구분(`개인` / `회사` / 미지정)을 더한다. `pcRoots`처럼 프로필 내보내기에서 뺀다.
- **회사와 미지정은 개인 자료 서비스의 설치를 막는다.** 버튼만이 아니라 main의 `apply`에서도 거절한다.

### 8. 서비스 레시피 (`harness/services/` 신규)
- 레시피는 앱 코드에 둔다. Drive에서 받은 스크립트는 실행하지 않는다. 공통 형태는 `inspect`, `plan`, `install`, `uninstall`이고, 첫 레시피는 qmd 하나다.
- 레포에 넣는 것: `resources/harness/services/qmd/kb.mjs`(지금 설치본과 SHA-256이 같은 것)와 고정 커밋 번호.
- Drive에만 두는 것: `harness/services/qmd.json`. 원본 폴더, 제외 낱말, `allow`가 들어간다. 회사 낱말과 위키 파일 이름이 있어 공개 레포에 넣을 수 없다. 경로는 `drive/…` 논리 경로로 적어 드라이브 글자가 다른 PC에서도 맞게 한다. 검증 질의(`queries.json`)는 옮기지 않는다.
- **설치 순서:** 사전 확인(개인 PC, Node 22 이상, 여유 8GB, 원본 폴더, 8181 포트) → npm 설치 → 설정 쓰기 → 정제 → 컬렉션 등록 → 모델 내려받기 → 임베딩 → 예약 작업 → MCP 등록 → 안내글 블록. 실패하면 멈춘 자리에서 이어서 할 수 있게 단계마다 상태를 확인한다.
- **제외 비율이 20%를 넘으면** 예약 작업과 MCP 등록 전에 멈추고 이유별 개수를 보여 준 뒤 확인받는다.
- **상태:** 설치됨, 실행 중, 마지막 갱신, 버전 차이, 문서 수. 시작·멈춤·지금 갱신 버튼을 둔다.
- **제거:** 지울 것을 먼저 보여 주고 확인받는다. 서버 멈춤 → 예약 작업 → MCP → `USER:QMD` 블록 → 폴더 순서다. 폴더 안 `backup/`은 `~/.harness-manager/backups`로 먼저 옮긴다. G: 원본은 건드리지 않는다.
- **이 PC의 기존 qmd**는 다시 깔지 않고 그대로 인식한다. "설정을 Drive에 저장"을 누르면 다른 개인 PC에서 쓸 수 있다.

---

## 작업 방식

- `main`에 단계별로 커밋한다. 커밋 직전에 팀 보드를 확인하고 내 변경만 올린다. 워크트리와 서브에이전트 분업은 쓰지 않는다.
- 푸시와 릴리스는 사용자 확인을 받은 뒤에 한다. 2차는 1차를 실제로 써 본 뒤 시작한다.

## 검증

**매 단계:** `npm test`(이 PC 샌드박스에서는 `--pool=threads --maxWorkers=2`), `npm run typecheck`, `npm run build`

**1차**
- 단위: url형 MCP의 캡처·비교·명령, 토큰이 든 인자·주소·헤더가 정의에 없음, 지운 플러그인이 다음 정의에서 사라짐, `CLAUDE.md`를 맞춘 뒤 `ok`이고 두 번째 실행에서 변화 없음.
- 두 PC: 임시 홈 두 개로 플러그인·MCP는 "없음", 관리 키는 "다름", 한쪽만 있는 것은 "이 PC에만"으로 나오는지 본다. 비교 뒤 정의를 바꾸면 적용이 거절되어야 한다.
- E2E `e2e/harness.spec.ts`: 임시 홈(`HM_HOME`, `HM_CLAUDE_HOME`, `HM_CODEX_HOME`)과 임시 Drive, 가짜 `claude`·`codex`로 화면을 열어 관리 키 하나를 맞추고 다른 키가 그대로인지 확인한다. 실제 홈은 건드리지 않는다.
- 이 PC에서: 만든 정의 파일을 열어 비밀값이 없는지 직접 확인한 뒤 올리기를 켠다. 설치본에서 `resources/harness`가 들어갔는지도 본다.
- 회사 PC에서 실제로 비교하고 항목 하나를 설치하는 확인은 사용자가 한다.

**2차**
- 단위: 회사·미지정 PC 거절, 논리 경로 변환, 단계별 이어 하기, 제거 순서.
- 실제 설치: 지금 쓰는 qmd와 부딪치지 않게 다른 폴더, 포트 8182, 다른 작업 이름으로 설치 → 검색 1건 → 제거까지 한다. 끝난 뒤 기존 8181 서버와 원본 폴더가 그대로인지 확인한다.
- 공개 레포 점검: 커밋할 파일에 회사 낱말과 위키 파일 이름이 없는지 검색한다.

## 이번에 하지 않는 것

- 로그인 대행과 비밀값 이동, 항목 자동 설치, 다른 PC에 원격 설치
- 플러그인이나 `npx skills`로 깔지 않은 로컬 스킬 폴더 옮기기(목록에만 표시)
- Linux의 로컬 서비스 설치, Antigravity 설정 비교
