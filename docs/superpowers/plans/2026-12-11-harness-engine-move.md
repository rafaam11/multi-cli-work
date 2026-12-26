# HM 폐기 실행 계획: PC별 하네스 목록·설치·설정 맞추기

> 작성 2026-12-11, 같은 날 방향 변경. 상위 계획: `2026-12-11-harness-manager-absorption.md`. 기준선: `2026-12-11-harness-absorption-baseline.md`.

**Goal:** MCW 하나로 다음을 할 수 있게 한 뒤 harness-manager(HM)를 archive한다.
1. 이 PC와 다른 PC의 하네스(플러그인·마켓플레이스, MCP, 외부 스킬, 전역 지침, CLI 관리 설정)를 본다.
2. 다른 PC에는 있고 이 PC에는 빠진 항목을 설치한다.
3. 다른 PC의 관리 설정(모델·언어 같은 관리 키, 공통 AGENTS.md 블록 등)을 이 PC에 맞춘다.

**방향 변경(2026-12-11 사용자 결정)**
- 거창한 기능은 만들지 않는다. HM 전체를 옮기거나 HM CLI와 출력을 똑같이 맞추는 일은 목표에서 뺀다.
- 설정 맞추기는 넣는다.
- AI 셋업 경로("설치해줘" → `jinmin-setup` → CLI)는 간단할 때만 만든다(Task 13의 조건).
- **단일 브랜치 원칙.** 작업 브랜치와 PR 없이 `main`에 바로 커밋한다. 푸시와 릴리스는 사용자 확인을 받고 한다.

**Architecture: "PC 정의"**
- 각 PC가 자기 하네스를 HM manifest 형식의 정의 폴더로 뽑는다. HM capture의 `TARGET_PLANNERS`가 출력 폴더를 인자로 받으므로 그대로 쓴다.
- 이 폴더를 MCW가 이미 쓰는 Drive PC 공유 위치(`_config/multi-cli-work`, `src/main/handoff/drive-publisher.ts` 방식)에 PC별로 올린다.
- 다른 PC의 정의를 **templateRoot**로 넘겨 HM doctor를 돌리면, 이 PC와의 차이가 step 상태(ok / missing / drift)로 나온다. 같은 정의로 HM install을 돌리면 고른 step만 설치하거나 맞춘다.
- 새 동기화 방식이나 새 비교 엔진을 만들지 않는다. HM의 검증된 엔진(capture, doctor, install)과 MCW의 기존 Drive 공유를 잇기만 한다.

**옮기는 철학(불변 원칙)**
- **사용자 설정 불가침:** JSON은 관리 키만, TOML은 관리 줄만, 텍스트는 마커 블록만 바꾼다.
- **쓰기 경로:** 모든 쓰기는 `writeFileChecked`를 거친다(원본 대조 → `~/.harness-manager/backups` 백업 → temp → rename).
- **실행 명령은 main이 정한다:** 렌더러는 step id만 보낸다. 명령과 인자는 main이 정의에서 만든다.
- **엔진은 Electron에 의존하지 않는다:** 테스트는 `HM_HOME`, `HM_CLAUDE_HOME`, `HM_CODEX_HOME` 임시 홈으로 격리한다.
- **비밀값을 올리지 않는다:** MCP env는 `${이름}` 자리표시로 바꾼다. 인증 파일은 읽지 않는다.
- **MCW 소유 파일:** `~/.codex/multi-cli-work.config.toml`과 Codex profile toml은 엔진이 쓰지 않는다.

**공통 검증(모든 Task 끝):** `npm test` → `npm run typecheck` → `npm run build`
- `src/main/providers/claude-integration.test.ts`의 turn records 2개 실패는 이 PC 환경 문제라 무시한다.
- git을 쓰는 테스트가 시간 제한에 걸리면 그 파일만 다시 돌린다.

## 옮기는 것과 버리는 것

| 옮긴다 | 버린다(HM archive와 함께 끝냄) |
|---|---|
| capture/{capture, targets, exposure, text}, doctor/, install/{engine, exec, merge, journal, session}, manifest/validate, dotfiles, node-runtime, jinmin-source, settings | 사용자 프로필 UI와 CLI, GitHub 프로필 동기화(profile-sync), `.hmprofile.json` 이동 |
| 엔진이 import해서 같이 오는 것: setup-profiles, profile-document, cli-settings/{definition, catalog, toml, extensions, projection}, workbench/{definition, projection, history}, cleanup-targets(검출만) | 작업대 서비스(components, updates, history, restore, 예제·인식·PC 상태 보고·MCP 검사), cli-settings 편집 서비스, 자동 적용 타이머 |
| repo-sync(MCW 사본을 HM 원본으로 교체) | AI 복구(repair), 외부 API, 카탈로그, 정리 실행(archive), 셋업 위저드 |
| manifest/·home/ → `resources/harness/`(extraResources 번들) | `hm` 심(`~/.harness-manager/bin`)과 writer 우선권, HM v5.3.2 패치, HM CLI와의 출력 동등성 비교 |

**알려진 한계:** 플러그인이나 `npx skills`로 깔지 않은 로컬 스킬 폴더는 정의에 내용이 없으므로 다른 PC에 설치할 수 없다. 목록에는 "이 PC에만 있음"으로 보인다.

## 유틸 합치기 표

| HM | MCW | 결정 |
|---|---|---|
| `storage/json-store.ts` | 같음 | MCW 것을 쓴다 |
| `providers/provider-launch.ts`(`findOnPath`) | 같은 함수가 있음 | MCW 것을 쓴다. HM 테스트 케이스로 동작이 같은지 먼저 확인한다 |
| `platform-env.ts`(`refreshWindowsEnvironment`, `mergeWindowsEnvironment`) | 없음 | `harness/lib/windows-env.ts`에 둔다. 앱 기동 경로를 건드리지 않기 위해서다 |
| `ipc-validation.ts`(`RequestError` 등 70줄) | IPC 전용 815줄 | 합치지 않는다. `harness/lib/request.ts`로 옮긴다 |
| `lib/lock.ts`, `lib/safe-write.ts` | 용도가 다른 `handoff/atomic-write.ts` | `harness/lib/`에 따로 둔다 |
| `window-progress.ts`(`ProgressReport`) | `SessionProgress` | 타입만 `harness/install/`에 둔다. 작업표시줄은 Task 11에서 MCW 것을 쓴다 |
| HM `src/shared/*` | `api-types.ts`, `workbench-types.ts`와 이름이 겹침 | `src/shared/harness/`에 둔다. `repo-sync-types.ts`는 HM 원본으로 바꾼다 |
| `lib/{path-guard, path-scope, archive, cc-detect, process-detect, open-external, time, toml-validate}`, HM `providers/` | | 옮기지 않는다 |

## 경로 규칙

**`resources/harness`**: `src/main/harness/paths.ts`의 `harnessResourcesDir(mainDir = __dirname, env)` 하나가 정한다. Electron은 import하지 않는다.
1. `HM_HARNESS_RESOURCES`가 있으면 그 경로를 쓴다.
2. `mainDir`에 `app.asar`가 있으면 `<app.asar가 든 폴더>/harness`를 쓴다(extraResources `{ from: "resources/harness", to: "harness" }`).
3. 그 밖에는 `<mainDir>/../../resources/harness`를 쓴다(개발 실행).

번들 정의에서 쓰는 것은 기본 관리 키 목록(`home/managed-keys.json`)과 템플릿뿐이다. PC 정의에 관리 키가 없을 때 이것을 기준으로 쓴다.

**PC 정의**
- 이 PC의 것은 `~/.harness-manager/pc-definition/`에 만든다. 정의(`definition/`)와 개인 오버레이(`local/`)로 나뉜다.
- Drive에는 `<Drive>/_config/multi-cli-work/harness/<pcId>/`로 올린다. `pcId`는 MCW cross-PC id를 그대로 쓴다.
- 다른 PC의 정의를 읽을 때는 `~/.harness-manager/pc-cache/<pcId>/`로 복사한 뒤 쓴다. Drive가 동기화하는 도중에 엔진이 파일을 읽지 않게 하기 위해서다.
- Drive가 꺼진 PC에서는 이 PC 목록만 보인다.
- `repo.json`은 읽지도 쓰지도 않는다.

**jinmin directory 소스**: `HM_JINMIN_DIR` → 개발 실행이면 레포 루트 → `known_marketplaces.json`의 `jinmin` directory 경로 → 없으면 GitHub 소스 `rafaam11/multi-cli-work`.

---

## 1단계. 엔진 이전 (MCW 앱 동작은 바뀌지 않음)

### Task 0: 기준선
- [x] `main`이 원격과 같은지 확인한다. `npm test` 통과 수(알려진 실패 2개 포함)를 기록한다.
  - 2026-12-11 측정(`c643024`, Node 22.20.0, Windows 11): 테스트 파일 289개(실패 1), 테스트 3,123개 중 3,121개 통과.
  - 실패 2개는 모두 `claude-integration.test.ts`의 turn records("records the prompt with its turn key…", "truncates at 4,000 / 12,000 code units…")다. 이 PC 환경 문제이고 CI에서는 통과한다.
  - 이후 Task에서는 실패가 이 2개뿐이어야 하고, 통과 수는 HM에서 옮긴 테스트 수만큼만 늘어야 한다.

### Task 1: 빌드 기반
- [x] electron-vite main과 preload에 `@shared` 별칭을 넣는다. `tsconfig.node.json`에 `baseUrl`, `paths["@shared/*"]`, `resolveJsonModule`을 넣는다. (`b36d64c`)
- [x] 옮긴 테스트 파일 머리에 `// @vitest-environment node`를 단다. git이나 파일 I/O가 많은 파일은 `vi.setConfig({ testTimeout: 20_000 })`를 쓴다. 옮길 테스트가 생기는 Task 2부터 적용한다. (Task 2의 `harness/lib/windows-env.test.ts`에 적용. 이후 Task에서도 계속 지킨다)
- 검증: 공통 검증. 기존 테스트 수가 그대로여야 한다.
  - 2026-12-11 검증(`b36d64c`, Node 22.23.5, Linux): `npm run typecheck` 통과, `electron-vite build` 통과, `npm test` 테스트 파일 289개(288 통과, 1 건너뜀), 테스트 3,123개 중 3,121개 통과·2개 건너뜀·실패 0. Task 0 기준선과 통과 수가 같다.
  - 별칭 동작 확인: main에서 `@shared` 값 import와 `package.json` import, preload에서 `@shared` 값 import를 임시로 넣어 tsc, vitest(`// @vitest-environment node`), main·preload 번들이 모두 통과하는 것을 확인하고 되돌렸다. 지금 main·preload 코드는 아직 `@shared`를 쓰지 않는다.
  - Linux 클라우드 환경이라 `postinstall`(electron-builder install-app-deps)은 건너뛰었다. node-pty 네이티브 빌드는 이 검증에 쓰이지 않는다.

### Task 2: 공유 타입과 잎 라이브러리
- [x] HM 타입을 `src/shared/harness/`로 옮긴다: manifest, doctor, install, setup-profile, cli-settings(카탈로그 JSON 포함), workbench, provider. 엔진이 쓰는 DTO는 `dto.ts`에 둔다.
- [x] `harness/config.ts`(엔진이 쓰는 상수만)와 `harness/lib/{lock, safe-write, request, windows-env}.ts`를 테스트와 함께 옮긴다.
- 상세 지시서: `2026-12-11-harness-engine-move-task2.md`
- 결과(HM `c96f23c` 기준):
  - 타입 7개는 파일 이름(`*-types.ts`)을 HM 그대로 두었다. Task 4에서 import를 `@shared/X` → `@shared/harness/X`로 바꾸기만 하면 된다. 타입 7개, 카탈로그 JSON 3개, `lock.ts`, `safe-write.ts`는 HM 원본과 바이트까지 같다.
  - `dto.ts`: 엔진이 HM `api-types.ts`에서 쓰는 것은 `CleanupCandidate` 하나다.
  - `config.ts`: 엔진과 repo-sync가 쓰는 상수 9개(`HM_USER_HOME`, `CLAUDE_HOME`, `CLAUDE_JSON`, `CODEX_HOME`, `APP_STATE_DIR`, `PROFILE_DIR`, `APP_SETTINGS_FILE`, `AGENTS_SKILL_LOCK`, `BACKUP_DIR`). `REPO_LOCATION_FILE`은 레포 탐색 전용이라 뺐다.
  - `request.ts`: 엔진이 쓰는 `RequestError`, `exactObject`, `nonEmptyString`만 옮겼다. IPC 검증은 Task 9에서 MCW `ipc-validation.ts`에 넣는다.
  - `windows-env.ts`: `refreshWindowsEnvironment`, `mergeWindowsEnvironment`만 옮겼다. `prependPath`, `discoverSessionEnvironment`는 MCW `platform-env.ts`에 이미 있다. HM 테스트는 이 두 함수를 검사하는 1개만 옮겼다(`lock`, `safe-write`, `request`는 HM에 테스트가 없다).
  - 카탈로그가 Apache-2.0이라 `THIRD_PARTY_NOTICES.md`와 `docs/licenses/`를 HM에서 가져왔다.
  - 앱 코드는 아직 `src/shared/harness`, `src/main/harness`를 import하지 않는다. `package.json` 변경 없음.
- 검증: 공통 검증. 옮긴 테스트 수(1개)만큼만 통과 수가 늘어야 한다.
  - 2026-12-11 검증(Node 22.23.5, Linux): `npm test` 테스트 파일 290개(289 통과, 1 건너뜀), 테스트 3,124개 중 3,122개 통과·2개 건너뜀·실패 0. `npm run typecheck` 통과, `electron-vite build` 통과. `npx vitest run src/main/harness` 1개 통과.

### Task 3: repo-sync 원본으로 교체
- [x] `src/main/repo-sync/engine/*`를 HM 원본으로 덮는다. 줄끝은 LF로 하고 "출처" 주석을 지운다. MCW 테스트 보정 2건(8.3 경로, testTimeout)은 유지한다.
- [x] `repo-sync-service.ts`는 HM CLI 분기를 지우고 프로세스 안 엔진만 쓴다. 상태 파일과 잠금은 HM과 같은 자리라서, HM 앱이 함께 떠 있어도 중복 제거와 쿨다운이 이어진다.
- 검증: `npx vitest run src/main/repo-sync`, 그다음 공통 검증.
- 결과(HM `c96f23c` 기준):
  - 엔진 소스 9개는 HM 원본과 바이트까지 같다(`@shared/repo-sync-types`, `./x.js` import 그대로). 테스트 3개는 HM 원본에 머리 `// @vitest-environment node`와 MCW 보정 2건(`vi.setConfig({ testTimeout: 30_000 })`, `sync-repo.test.ts`의 링크 종류 `win32 ? "junction" : "dir"`)만 더했다. `runner.test.ts`의 빠른 레포 대기는 HM 쪽 수정(고정 시계, 결과가 나올 때까지 보는 루프)을 그대로 쓴다.
  - `src/shared/repo-sync-types.ts`는 HM 원본 뒤에 MCW 전용 타입(`WorkProjectRepoSync`, `RepoSyncSessionNotice`)만 남겼다. 결과를 만든 쪽을 뜻하던 `WorkProjectRepoSync.source`(`"hm" | "fallback"`)는 지웠다.
  - `hm-cli.ts`와 테스트를 지웠다. `~/.harness-manager/bin/hm-cli.json`이 있어도 MCW는 읽지 않는다. 서비스 옵션은 `findCli`·`runCli`·`startFallback` 대신 `start` 하나다.
  - 업무 프로젝트 화면의 최신화 카드는 항상 "내장 엔진"으로 표시한다.
  - 2026-12-12 검증(Node 22.23.5, Linux): `npx vitest run src/main/repo-sync` 통과. `npm test` 테스트 파일 291개(290 통과, 1 건너뜀), 테스트 3,139개 중 3,137개 통과·2개 건너뜀·실패 0(v1.72.0 3,143개 − hm-cli 7개 + 서비스 1개). `npm run typecheck` 통과, `npm run build` 통과.

### Task 4: 엔진 모듈
- [x] 잎에서 위로 옮긴다: `capture/text` → `install/{exec, merge, journal}`, `dotfiles`, `jinmin-source`(경로 규칙대로 고침), `node-runtime`, `settings`, `manifest/validate` → 순환 묶음(`cli-settings/*`, `workbench/{definition, history, projection}`, `profile-document`, `capture/*`, `setup-profiles`) → `cleanup-targets`, `doctor/`, `install/{engine, session}`.
- [x] `capture.ts`에서 레포 탐색(`resolveRepoRoot`, `discoverRepoRoot`, `cloneRepo`)은 옮기지 않는다.
- [x] 옮긴 모듈이 import하는 패키지만 `dependencies`에 추가한다(`diff`, `smol-toml`, `toml-eslint-parser`, 필요하면 `ajv`). 버전은 HM과 같게 한다.
- 검증: HM에서 옮긴 doctor·install·capture 테스트가 임시 홈에서 통과해야 한다.
- 결과(HM `c96f23c` 기준):
  - 소스 26개를 `src/main/services/X` → `src/main/harness/X`로 옮겼다. 20개는 import 줄만 다르다(`@shared/X` → `@shared/harness/X`, `@shared/api-types` → `@shared/harness/dto`, `config`·`lib/*` → `harness/config`·`harness/lib/*`, `ipc-validation` → `harness/lib/request`, `platform-env` → `harness/lib/windows-env`). `providers/provider-launch`(`findOnPath`)와 `mods/*/plugin.json`은 깊이가 같아 경로가 그대로다. MCW `findOnPath`는 HM 것과 본문이 같다.
  - import 말고 바뀐 곳은 세 군데다. `capture.ts`는 "레포 위치" 절(`isHarnessRepo`, `resolveRepoRoot`, `REPO_CLONE_URL`, `defaultCloneTarget`, `cloneRepo`, `discoverRepoRoot`, `rememberRepoRoot`)을 지웠다. `jinmin-source.ts`는 경로 규칙(`HM_JINMIN_DIR` → 개발 실행이면 레포 루트(`out/main`의 두 단계 위, `app.asar` 밖) → `known_marketplaces.json`의 `jinmin` directory → GitHub)으로 다시 썼고, 인자가 `repoRoot` 대신 `claudeHome`이다. package.json 이름이 `harness-manager`인 폴더는 마켓플레이스가 있어도 후보에서 뺀다. doctor·install은 이 함수에 `ctx.claudeHome`을 넘긴다.
  - `window-progress.ts`의 `ProgressReport`는 타입만 `harness/install/progress.ts`에 두었다.
  - `scripts/node-runtime.ps1`을 HM에서 바이트 그대로 가져왔다(BOM 포함). `node-runtime.ts`의 개발 실행 경로와 Windows 테스트가 이 파일을 쓴다. 번들(asarUnpack·emitFile)은 Task 5에서 한다.
  - `dependencies`에 `ajv` 8.20.0, `diff` 8.0.4, `smol-toml` 1.7.0, `toml-eslint-parser` 1.0.3을 HM lock과 같은 버전으로 고정해 넣었다.
  - 테스트 15개 파일을 옮기고 머리에 `// @vitest-environment node`를 달았다. git·파일 I/O가 많은 8개는 `vi.setConfig({ testTimeout: 20_000 })`를 쓴다. 옮기지 않은 모듈을 쓰는 케이스는 뺐다: `capture` 레포 판별 1개, `settings` CLI 인자 1개, `cleanup-targets` 아카이브 2개(나머지 2개는 `scan.ts` 대신 `scanV3Candidates`를 직접 부른다), `cli-settings`는 작업대 서비스를 거치지 않는 TOML 패치 3개만, `node-runtime`의 bootstrap.ps1 검사(BOM 검사만 남김). `workbench.test.ts`는 작업대 서비스 테스트라 옮기지 않았다.
  - `manifest/validate.test.ts`의 "레포에 커밋된 manifest" 케이스는 `it.skip`이다. Task 5에서 `resources/harness`를 검사하게 바꾸면서 되살린다.
  - `install/engine.test.ts`는 jinmin 폴더를 "레포 옆 multi-cli-work" 대신 `HM_JINMIN_DIR`로 준다. 새 경로 규칙은 `jinmin-source.test.ts`(5개)가 검사한다.
  - `src/main/harness/test-setup.ts`를 vitest `setupFiles` 맨 앞에 넣었다. HM 테스트 설정처럼 `HM_HOME`을 임시 폴더로 바꾸고 `HM_CLAUDE_HOME`·`HM_CODEX_HOME`·`HM_JINMIN_DIR`·`CODEX_HOME`을 지운다. `standalone.test.ts`처럼 `config.ts` 상수를 그대로 쓰는 테스트가 실제 홈을 건드리지 않게 하기 위해서다.
  - 앱 코드는 아직 `src/main/harness`의 엔진을 import하지 않는다. 앱 동작은 그대로다.
  - 2026-12-12 검증(Node 22.23.5, Linux): `npx vitest run src/main/harness` 94개 통과·12개 건너뜀(Windows 전용 `node-runtime` 10개, `exec` .cmd 1개, manifest 1개). `npm test` 테스트 파일 313개(311 통과, 2 건너뜀), 테스트 3,273개 통과·14개 건너뜀·실패 0(Task 3 뒤 3,180개 + 93개). `npm run typecheck` 통과, `electron-vite build` 통과.

### Task 5: `resources/harness`와 번들
- [x] HM `manifest/`와 `home/`을 `resources/harness/`로 복사한다. 넣기 전에 노출 점검 스캔을 돌린다.
- [x] `harness/paths.ts`를 테스트와 함께 만든다. 테스트는 env 지정, asar 경로, 개발 경로 세 갈래를 확인한다.
- [x] `manifest/validate.test.ts`가 `resources/harness`를 검사하게 바꾼다.
- [x] `package.json`의 build 설정을 고친다: `extraResources`에 harness를 넣고 `asarUnpack`에 `out/main/node-runtime.ps1`을 넣는다. `scripts/node-runtime.ps1`을 복사하고 main 빌드에서 emitFile한다.
- 검증: 공통 검증, `npm run dist:win` 뒤 설치본의 `resources/harness/manifest`가 있는지 확인한다.
- 결과(HM `c96f23c` 기준):
  - `resources/harness/`에 HM `manifest/` 5개와 `home/` 7개를 바이트 그대로 복사했다. 노출 점검은 `capture/exposure.ts`의 `scanExposure`를 홈 경로 4가지(`C:\Users\jinmin` 등)와 회사·기관 낱말로 돌렸다. 걸린 것은 `tools.json`의 npm 패키지 지정(`@schpet/linear-cli@3.1.0`)을 이메일로 본 1건뿐이고 개인 정보가 아니다. 토큰·키 같은 비밀값 문자열도 없다. HM이 이미 공개 레포라 새로 드러나는 내용은 없다.
  - `harness/paths.ts`의 `harnessResourcesDir(mainDir, env)`는 경로 규칙 그대로다. `app.asar`는 두 구분자를 모두 보고, `app.asar.unpacked`는 asar로 보지 않는다. 앱 코드와 doctor·install은 아직 이 함수를 부르지 않는다(연결은 2·3단계).
  - `manifest/validate.test.ts`의 커밋된 manifest 케이스를 되살려 `resources/harness`의 5개 파일을 검사한다(순서와 상관없이 5개가 모두 있어야 한다).
  - `electron.vite.config.ts` main에 `bundle-node-runtime-script` 플러그인을 넣어 `out/main/node-runtime.ps1`을 내보낸다(HM과 같은 방식). `package.json` `build.asarUnpack`에 그 파일을, `build.extraResources`에 `{ from: "resources/harness", to: "harness" }`를 넣었다.
  - 2026-12-12 검증(Node 22.23.5, Linux): `npx vitest run src/main/harness` 98개 통과·11개 건너뜀. `npm test` 테스트 파일 314개(312 통과, 2 건너뜀), 테스트 3,277개 통과·13개 건너뜀·실패 0(Task 4 뒤 3,273개 + manifest 1개 + paths 3개). `npm run typecheck` 통과, `electron-vite build` 통과, `out/main/node-runtime.ps1`은 `scripts/` 것과 바이트가 같다.
  - 설치본 확인은 Linux 클라우드라 `npm run dist:win` 대신 `electron-builder --linux dir`로 했다. `resources/harness/`에 12개 파일이 원본과 같게 들어가고, `resources/app.asar.unpacked/out/main/node-runtime.ps1`이 풀려 있다. Windows 설치본(`dist:win`) 확인은 Windows PC에서 한다(남은 일).

> **대체(2026-12-27):** 아래 Task 6~13은 [2026-12-27-harness-view.md](2026-12-27-harness-view.md)가 대신한다. CLI(Task 12·13)는 만들지 않는다.

## 2단계. PC 정의 공유

### Task 6: 이 PC의 정의 만들기
- [ ] `harness/pc-definition.ts`의 `buildPcDefinition(ctx)`를 만든다. `TARGET_PLANNERS` 전부를 `repoRoot = pc-definition/definition`, `profileDir = pc-definition/local`로 돌리고, 계획한 파일을 `writeFileChecked`로 쓴다.
- [ ] 노출 점검은 공개 레포용이므로 막지 않고 경고만 남긴다. 비밀값 차단(인증 파일 제외, MCP env 자리표시)은 그대로 둔다.
- [ ] 정의에 메타 파일 `pc.json`을 더한다: pcId, PC 이름, 만든 시각, MCW 버전.
- 검증: 임시 홈 fixture로 플러그인·MCP·관리 키가 정의에 들어가고, 비밀값이 들어가지 않는지 확인한다.

### Task 7: Drive에 올리고 읽기
- [ ] `drive-publisher` 방식(임시 파일 → rename)으로 `harness/<pcId>/`에 올린다.
  - 올리는 때는 앱 기동, 설치나 맞추기를 마친 뒤, 수동 새로고침이다.
  - 내용 지문이 같으면 올리지 않는다.
- [ ] `cross-pc-reader` 방식으로 다른 PC 목록과 정의를 읽고 `pc-cache/<pcId>/`로 복사한다.
  - 깨진 정의는 건너뛰고 이유를 남긴다.
  - 7일 넘게 갱신이 없는 PC는 "오래됨"으로 표시한다.
- [ ] 개발 실행과 E2E에서는 `MULTI_CLI_WORK_HANDOFF_DIR`을 따라 실제 Drive를 쓰지 않는다.

### Task 8: 차이 계산과 적용
- [ ] `harness/compare.ts`를 만든다.
  - `compareWith(pcId)`: 그 PC의 정의를 templateRoot로 해서 `runDoctor`와 `planInstallWith`를 돌린다. 결과는 항목별 상태(같음 / 이 PC에 없음 / 값이 다름 / 이 PC에만 있음)와 step id 목록이다.
  - `applyFrom(pcId, stepIds)`: 같은 컨텍스트에서 install을 실행한다. 고른 step만 돌리고, 설치와 설정 맞추기 모두 같은 install 경로를 쓴다.
- [ ] 실행 전에 미리보기 지문을 다시 확인한다. 정의가 그 사이 바뀌었으면 409로 거절한다.
- [ ] 실행은 한 번에 하나만 한다(`InstallSession`). 끝나면 이 PC의 정의를 다시 만들어 올린다.
- 검증: 임시 홈 두 개(PC A, PC B)를 만든다. B에만 있는 플러그인 1개와 MCP 1개가 A에서 "이 PC에 없음"으로 나와야 한다. 관리 키 1개는 "값이 다름"으로 나와야 한다. 설치 명령은 가짜 실행기로 돌려 명령과 인자가 정의대로인지 확인한다. 관리 키는 실제로 병합하고, 관리 키가 아닌 키는 그대로인지 확인한다.

## 3단계. 하네스 화면

### Task 9: IPC
- [ ] `src/shared/api-types.ts`에 채널을 추가하고 `ipc-validation.ts`에 입력 검증을 넣는다.
  - `harness:pcs`: PC 목록, 마지막 갱신, Drive 상태
  - `harness:compare`: pcId
  - `harness:apply`: pcId와 step id 목록
  - `harness:refresh`
  - `harness:event`: 실행 로그
- [ ] 렌더러는 pcId와 step id만 보낸다. 실행 중 앱 종료는 MCW `quit-coordinator`로 확인받는다. 진행 막대는 MCW `window-progress`를 쓴다.

### Task 10: 화면
- [ ] 타이틀바 명령 레지스트리에서 여는 "하네스" 화면을 lazy load한다.
- [ ] 구성
  - 위쪽: 비교할 PC 선택("이 PC만" / 다른 PC들)과 마지막 갱신 시각
  - 표: 종류 / 이름 / 이 PC / 고른 PC / 상태. "차이만 보기"가 기본이다.
  - 아래쪽: 고른 항목을 "설치·맞추기"하는 버튼(앱 다이얼로그로 확인), 실행 로그
- [ ] MCW 토큰과 공통 컴포넌트를 쓴다. 상태는 색과 글자를 함께 표시한다.

### Task 11: E2E
- [ ] MCW Playwright에 스펙 하나를 더한다. 임시 홈과 임시 Drive 폴더에 가짜 PC 정의를 하나 넣고 다음을 확인한다.
  - 화면을 연다
  - 차이가 보인다
  - 관리 키 하나를 맞춘다
  - 임시 홈의 settings.json에서 그 키만 바뀐다
- [ ] 실제 설치 명령은 가짜 bin으로 대신한다.
- **2·3단계 완료 기준:** 공통 검증과 이 E2E를 통과한다. MCW 마이너 릴리스로 낸다(사용자 확인).

## 4단계. CLI (간단할 때만)

### Task 12: 판단
- [ ] 2단계까지 끝난 엔진으로 `out/main/harness-cli.js`의 크기를 가늠한다. 명령은 `pcs --json`, `compare --from <pc> --json`, `apply --from <pc> --only <ids> --yes` 세 개이고 심은 만들지 않는다.
- [ ] 진입점이 200줄 안팎이면 Task 13을 한다. 그보다 커지면 하지 않고 `jinmin-setup` 스킬을 "MCW 하네스 화면을 여세요" 안내로 바꾼다.

### Task 13: CLI와 스킬(조건부)
- [ ] electron-vite main input에 `harness-cli`를 추가한다. Electron을 import하지 않는지 확인하는 테스트를 넣는다.
- [ ] `jinmin-setup` 스킬이 MCW 클론의 `node out/main/harness-cli.js`를 쓰게 고친다.

## 5단계. HM 폐기

### Task 14: 실사용 확인
- [ ] PC 3대에 새 MCW를 설치한다. 각 PC의 하네스 화면에서 나머지 두 PC가 보이는지, 빠진 항목 하나를 설치할 수 있는지, 관리 설정 하나를 맞출 수 있는지 확인한다.
- [ ] 나머지 PC 2대의 `jinmin` 마켓플레이스 소스가 MCW로 바뀌었는지 `claude plugin list`로 확인한다(P1의 남은 일).

### Task 15: 정리
- [ ] 상위 흡수 계획과 `docs/development.md`에 "개발환경 엔진" 절을 쓴다. 불변 원칙, `HM_*` 환경변수, 경로 규칙, PC 정의를 적는다.
- [x] HM `docs/contracts/repo-sync.md`를 MCW `docs/contracts/`로 옮긴다.
- [x] HM README 맨 위에 이전 안내를 적고 HM 레포를 GitHub에서 archive한다(사용자 확인).
- [ ] 각 PC에서 HM 앱을 제거한다. `~/.harness-manager/`는 지우지 않는다(MCW가 쓴다). 남은 `bin/hm-cli.json`은 실행 파일이 없으면 무시된다.
- [x] 업무 프로젝트 레포 목록에서 harness-manager를 뺀다.
- [ ] harness-manager 로컬 폴더를 지운다(사용자가 직접).

**폐기 완료 기준:** Task 14의 확인이 PC 3대에서 모두 통과한다.

**사용자 결정(2026-12-22):** 하네스 화면(Task 6~11)과 Task 14의 확인을 기다리지 않고 HM을 먼저 정리한다.

## 위험
| 위험 | 대응 |
|---|---|
| Drive 동기화 중에 반쯤 쓰인 정의를 읽는다 | 임시 파일 → rename으로 올리고, 읽을 때는 캐시로 복사한 뒤 검증한다. 실패하면 그 PC는 건너뛴다 |
| 다른 PC의 개인 경로가 이 PC에 맞지 않는다 | 정의는 `~`와 자리표시로 쓴다(capture 규칙). 개인 오버레이(`local/`)는 비교에만 보이고, 실행할 때는 경로 항목을 이 PC 기준으로 다시 확인한다 |
| HM 앱과 MCW가 이전 기간에 함께 돈다 | MCW는 HM의 `profiles/`, `repo.json`, `bin/`에 쓰지 않는다. 함께 쓰는 것은 repo-sync 상태와 잠금뿐이고 형식이 같다 |
| 로컬 스킬 폴더는 옮겨지지 않는다 | "이 PC에만 있음"으로 보여 준다. 필요하면 `jinmin-skills` 플러그인에 넣는다 |
