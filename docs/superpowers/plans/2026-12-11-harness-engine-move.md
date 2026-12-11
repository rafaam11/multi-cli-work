# HM 엔진 이전(P2)과 hm CLI(P3) 실행 계획

> 작성 2026-12-11. 상위 계획: `2026-12-11-harness-manager-absorption.md` §4 P2·P3. 기준선: `2026-12-11-harness-absorption-baseline.md`.

**Goal:** HM의 핵심 엔진(doctor, install, 사용자 프로필, repo-sync)과 그 안전 원칙을 MCW `src/main/harness/`로 옮긴다. MCW 빌드에 `hm` CLI를 넣는다. 같은 PC에서 HM CLI와 MCW CLI의 출력이 같아야 한다.

**Architecture:**
- 엔진은 Electron에 의존하지 않는 순수 Node 모듈이다. 앱(main), `out/main/hm-cli.js`, vitest가 같은 엔진을 쓴다.
- HM 소스는 가능한 한 그대로 옮긴다. `@shared` 별칭과 `.js` 확장자 import도 유지한다. 동결 기간에 HM 버그 수정을 옮겨 오기 쉽게 하기 위해서다.
- 상태 폴더 `~/.harness-manager/`와 `HM_*` 환경변수, 유지하는 CLI 명령의 인자와 `--json` 출력은 바꾸지 않는다.
- **단일 브랜치 원칙(2026-12-11 사용자 결정).** 작업 브랜치와 PR을 만들지 않고 `main`에 바로 커밋한다. Task마다 공통 검증을 통과한 커밋을 쌓고, 단계(P2, P3)마다 MCW 마이너 릴리스 하나로 낸다. 푸시와 릴리스는 사용자 확인을 받고 한다.

**공통 검증(모든 Task 끝):** `npm test` → `npm run typecheck` → `npm run build`
- `src/main/providers/claude-integration.test.ts`의 turn records 2개 실패는 이 PC 환경 문제이므로 무시한다.
- git을 쓰는 테스트가 시간 제한에 걸리면 그 파일만 다시 돌려 확인한다.

## 범위 결정 (2026-12-11, 상위 계획 "결정 사항"의 범위를 대체)

모든 기능을 옮기지 않는다. 핵심 기능과 철학만 옮긴다.

| 구분 | 옮긴다 | 옮기지 않는다(HM archive와 함께 종료, 필요해지면 다시 정함) |
|---|---|---|
| 기능 | doctor, install(manifest step 엔진, JSON/TOML/마커 병합), 사용자 프로필(목록·선택·생성, 기본 프로필), 앱 설정(`settings.json`), repo-sync, manifest 검증 | AI 복구(repair), 외부 API, GitHub 프로필 동기화(profile-sync), 작업대 서비스(components, updates, history, restore, 예제·인식·PC 상태·MCP 검사), cli-settings 편집 서비스, 카탈로그·정리 실행(archive), capture CLI |
| 의존 때문에 같이 오는 라이브러리 | capture/{capture, targets, exposure, text}(`writeFileChecked`와 템플릿 계산), cli-settings/{definition, catalog, toml, extensions, projection}, workbench/{definition, projection, history}, cleanup-targets(doctor의 검출만) | |
| CLI | `doctor`, `install`, `settings`, `profiles list/use/create/rename/archive/restore`, `manifest validate`, `repos sync`, `repos summary` | `capture`, `components`, `updates`, `history`, `restore`, `profiles connect/export/import/github/sync`. 이 명령은 "Multi CLI Work로 옮기지 않은 명령입니다"를 출력하고 종료 코드 2로 끝낸다. |

**옮기는 철학(불변 원칙)**
- 사용자 설정 불가침: 관리 키, 관리 줄, 마커 블록만 바꾼다.
- 모든 쓰기는 `writeFileChecked`를 거친다: 원본 대조 → 백업 → temp → rename.
- 렌더러와 CLI는 step id만 보낸다.
- 엔진은 Electron에 의존하지 않는다. 테스트는 `HM_HOME` 임시 홈으로 격리한다.
- public 노출을 점검한다.
- MCW 소유 파일(`~/.codex/multi-cli-work.config.toml`, Codex profile toml)을 엔진이 쓰지 않는다.
- 이 원칙은 Task 9에서 `docs/development.md`의 "개발환경 엔진" 절로 옮긴다.

## 유틸 합치기 표

| HM | MCW | 결정 |
|---|---|---|
| `storage/json-store.ts` | 같음 | MCW 것을 쓴다 |
| `utf8.ts`, `quit-coordinator.ts` | 같음 | 엔진은 쓰지 않는다. 옮기지 않는다 |
| `providers/provider-launch.ts`(`findOnPath`) | 같은 함수가 있음 | MCW `src/main/providers/provider-launch.ts`의 `findOnPath`를 쓴다. 옮기기 전에 HM 테스트 케이스로 동작이 같은지 확인한다 |
| `platform-env.ts`(`refreshWindowsEnvironment`, `mergeWindowsEnvironment`) | 없음(앱 기동용 `discoverSessionEnvironment`만 있음) | `harness/lib/windows-env.ts`에 따로 둔다. 앱 기동 경로를 건드리지 않기 위해서다 |
| `ipc-validation.ts`(`RequestError`, `exactObject` 등 70줄) | IPC 전용 815줄 | 합치지 않는다. `harness/lib/request.ts`로 옮긴다. 엔진이 MCW IPC 계층에 의존하지 않게 하기 위해서다 |
| `lib/lock.ts`(`withLock`, 프로세스 안 뮤텍스) | 없음 | `harness/lib/lock.ts`. 엔진 쓰기만 직렬화한다 |
| `lib/safe-write.ts`(`ConflictError`, `sha256`) | `handoff/atomic-write.ts`, `stable-hash.ts`(용도가 다름) | `harness/lib/safe-write.ts`에 따로 둔다 |
| `window-progress.ts`(`ProgressReport`) | `SessionProgress` 타입 | install `session.ts`가 쓰는 `ProgressReport` 타입만 `harness/install/`에 둔다. 작업표시줄 연결은 P4에서 한다 |
| `lib/{path-guard, path-scope, archive, cc-detect, process-detect, open-external, time, toml-validate}`, HM `providers/` | | 옮기지 않는다. 옮기는 모듈은 이것들을 쓰지 않는다 |
| HM `src/shared/*` 타입 | `api-types.ts`, `workbench-types.ts`와 이름이 겹침 | `src/shared/harness/`에 둔다. HM `api-types.ts`에서는 엔진이 쓰는 DTO만 `src/shared/harness/dto.ts`로 옮긴다. `repo-sync-types.ts`는 HM 원본으로 바꾼다 |

## 경로 규칙: `resources/harness`

`src/main/harness/paths.ts`의 `harnessResourcesDir(mainDir = __dirname, env)` 함수 하나가 정한다. 앱과 CLI, 개발 실행과 설치본이 모두 이 함수를 쓴다. Electron은 import하지 않는다.
1. `HM_HARNESS_RESOURCES`가 있으면 그 경로를 쓴다(테스트 격리).
2. `mainDir`에 `app.asar`가 있으면 `<app.asar가 든 폴더>/harness`를 쓴다. 설치본의 `process.resourcesPath/harness`이고, extraResources `{ from: "resources/harness", to: "harness" }`와 짝이다.
3. 그 밖에는 `<mainDir>/../../resources/harness`를 쓴다. 개발 실행에서 `out/main`의 위로 두 단계가 레포 루트다.
4. 폴더에 `manifest/`가 없으면 null을 돌려준다.

번들 정의는 HM의 legacy 프로필 원본("기존 레포에서 가져오기") 자리에 들어간다. `SetupProfileStore(stateDir, harnessResourcesDir())`로 넘긴다. 프로필 선택, 기본 프로필(`BASE`), templateRoot 규칙은 HM과 같다.

jinmin directory 소스는 다음 순서로 찾는다.
1. `HM_JINMIN_DIR`
2. 개발 실행이면 레포 루트
3. `~/.claude/plugins/known_marketplaces.json`의 `jinmin` directory 경로(`.claude-plugin/marketplace.json`이 있을 때만)
4. 모두 없으면 null. 이때 GitHub 소스를 쓴다.

`--repo`는 호환을 위해 받는다. 값은 jinmin directory 후보로 쓴다.

MCW는 `~/.harness-manager/repo.json`을 읽지도 쓰지도 않는다. 이전 기간에 HM이 이 파일을 쓰므로, 두 앱이 서로 덮어쓰지 않게 하기 위해서다.

---

## P2. 엔진 이전

### Task 0: 기준선
- [ ] `main`이 원격과 같은지 확인한다(`git fetch` → `git status`).
- [ ] MCW `npm test` 통과 수(이미 알려진 실패 2개 포함)를 기록한다. 이후 Task에서는 HM에서 옮긴 테스트 수만큼만 늘어야 한다.

### Task 1: 빌드 기반
- [ ] `electron.vite.config.ts`의 main과 preload에 `@shared` 별칭을 넣는다.
- [ ] `tsconfig.node.json`에 `baseUrl`, `paths["@shared/*"]`, `resolveJsonModule`을 넣는다.
- [ ] HM 엔진 테스트가 node 환경에서 돌게 한다. 옮긴 테스트 파일 머리에 `// @vitest-environment node`를 달고, git이나 파일 I/O가 많은 파일은 `vi.setConfig({ testTimeout: 20_000 })`를 쓴다(MCW repo-sync 사본과 같은 방식).
- 검증: 공통 검증. 기존 테스트 수가 그대로여야 한다.

### Task 2: 공유 타입
- [ ] HM `src/shared/`에서 엔진이 쓰는 타입을 `src/shared/harness/`로 옮긴다: manifest-types, doctor-types, install-types, setup-profile-types, cli-settings-types, `cli-settings/catalog/*.json`, workbench-types, provider-types, 그리고 dto.ts.
- [ ] `src/shared/repo-sync-types.ts`를 HM 원본으로 바꾼다.
- 검증: typecheck.

### Task 3: 잎 라이브러리
- [ ] `src/main/harness/config.ts`(HM `config.ts`에서 엔진이 쓰는 상수만), `harness/lib/{lock, safe-write, request, windows-env}.ts`와 그 테스트를 옮긴다.
- [ ] 합치기 표에 따라 `findOnPath`와 json-store의 import를 MCW 경로로 바꾼다.

### Task 4: repo-sync 원본으로 교체
- [ ] `src/main/repo-sync/engine/*`를 HM `services/repo-sync/*` 원본으로 덮는다. 줄끝은 LF로 하고 "출처: harness-manager" 머리 주석을 지운다.
- [ ] MCW에서만 한 테스트 보정 두 가지는 유지한다: 8.3 짧은 경로 처리와 testTimeout.
- [ ] `repo-sync-service.ts`의 HM CLI 분기는 그대로 둔다(P6에서 지운다).
- 검증: `npx vitest run src/main/repo-sync`, 그다음 공통 검증.

### Task 5: 엔진 잎 모듈
- [ ] `capture/text`, `install/{exec, merge, journal}`, `dotfiles`, `jinmin-source`(위의 경로 규칙으로 고친다), `node-runtime`, `settings`, `manifest/validate`를 옮긴다.
- [ ] 옮긴 모듈이 import하는 패키지만 `dependencies`에 추가한다. 후보는 `diff`, `smol-toml`, `toml-eslint-parser`, `ajv`이고 HM과 같은 버전을 쓴다.

### Task 6: 프로필 계층(순환 묶음은 한 번에)
- [ ] `cli-settings/{definition, catalog, toml, extensions, projection}`, `workbench/{definition, history, projection}`, `profile-document`, `capture/{exposure, targets, capture}`, `setup-profiles`를 옮긴다.
- [ ] `extensions.ts`의 `mods/*/plugin.json` import는 경로 깊이가 같아서 그대로 둔다.
- [ ] `capture.ts`에서 repoRoot 탐색(`resolveRepoRoot`, `discoverRepoRoot`, `cloneRepo`, repo.json)은 옮기지 않는다.

### Task 7: doctor와 install
- [ ] `cleanup-targets`(검출만), `doctor/`, `install/{engine, session}`을 옮긴다.
- [ ] `session.ts`의 `ProgressReport` 의존은 Task 3의 표대로 처리한다.
- 검증: HM에서 옮긴 doctor·install 통합 테스트가 임시 홈에서 통과해야 한다.

### Task 8: `resources/harness`와 번들
- [ ] HM `manifest/`와 `home/`을 `resources/harness/`로 복사한다. 넣기 전에 노출 점검 스캔을 돌린다.
- [ ] `harness/paths.ts`와 테스트를 만든다. 테스트는 세 갈래를 확인한다: env 지정, asar 경로, 개발 경로.
- [ ] `manifest/validate.test.ts`가 `resources/harness`를 검사하게 바꾼다.
- [ ] `package.json` build 설정을 고친다: `extraResources`에 harness를 추가하고, `asarUnpack`에 `out/main/node-runtime.ps1`을 넣는다. `scripts/node-runtime.ps1`을 MCW로 복사하고 electron-vite main에서 emitFile한다.
- [ ] `vitest.config.ts`와 tsconfig가 `resources/**`를 테스트 대상이나 소스로 보지 않는지 확인한다.
- 검증: 공통 검증과 `npm run dist:win`. 설치본 `resources/harness/manifest`가 있는지 확인한다.

### Task 9: 문서
- [ ] `docs/development.md`에 "개발환경 엔진" 절을 넣는다. 불변 원칙, `HM_*` 환경변수, 경로 규칙, 범위 결정을 적는다.
- [ ] HM `docs/contracts/{repo-sync, user-profiles, cli-settings}.md`를 MCW `docs/contracts/`로 옮긴다. `cli-recognition.md`는 범위 밖이라 옮기지 않는다.
- [ ] 상위 흡수 계획의 §2 CLI 행, §3 표, §4 P4 범위를 이번 범위 결정에 맞게 고친다.
- **P2 완료 기준:** 공통 검증을 통과하고, HM에서 옮긴 엔진 테스트가 모두 MCW `npm test`에서 임시 홈으로 통과한다. 이 시점의 MCW 앱 동작은 바뀌지 않는다.

---

## P3. hm CLI

### Task 10: CLI 진입점
- [ ] HM `cli.ts`, `cli-doctor`, `cli-install`, `cli-settings`, `cli-profiles`(범위 결정에 따라 줄인 것)를 `src/main/harness/cli/`로 옮긴다. `manifest validate`는 dispatch에 넣는다. 옮기지 않은 명령은 종료 코드 2로 끝낸다.
- [ ] electron-vite main input에 `"hm-cli": src/main/harness/cli/hm-cli.ts`를 추가해 `out/main/hm-cli.js`를 만든다. npm 스크립트 `"hm": "node out/main/hm-cli.js"`를 추가한다.
- [ ] Electron을 import하지 않는지 확인하는 테스트를 넣는다(HM `cli.test.ts` 방식).

### Task 11: 심과 writer 우선권
- [ ] `harness/cli/shim.ts`(HM `cli-shim.ts`)를 옮긴다. `hm-cli.json`에 `writer: { app: "multi-cli-work", version }`을 더한다. `schemaVersion`은 1로 둔다. 읽는 쪽은 모르는 키를 무시한다.
- [ ] **writer 규칙:**
  - MCW는 설치본이고 테스트용 userData 덮어쓰기가 없을 때만, 기동할 때마다 `hm-cli.json`과 `hm.cmd`를 쓴다. HM이 쓴 내용이 있어도 덮는다.
  - HM v5.3.2부터는 기존 `writer.app`이 `multi-cli-work`이고 그 `command` 파일이 있으면 쓰지 않는다. MCW를 지워 `command`가 사라지면 HM이 다시 가져간다.
- [ ] MCW `repo-sync/hm-cli.ts`의 `findHmCli`는 `writer.app`이 `multi-cli-work`인 항목을 무시한다. 자기 자신을 spawn하지 않고 프로세스 안 엔진을 쓰게 하기 위해서다.

### Task 12: HM v5.3.2 패치(HM `dev`)
- [ ] `cli-shim.ts`에 양보 규칙과 테스트를 넣는다. HM 동결 규칙의 "이관에 필요한 변경"에 해당한다.
- [ ] HM 검증(`npm test`, typecheck, build)을 돌린 뒤 `chore: release v5.3.2`를 만든다. 태그와 릴리스는 사용자 확인을 받고 한다.

### Task 13: jinmin-setup 스킬
- [ ] `plugins/jinmin-skills/skills/jinmin-setup/SKILL.md`의 "hm 찾기"에서 레포 클론 경로를 `node out/main/hm-cli.js`로 바꾼다. 클론 대상은 MCW다.

### Task 14: 출력 동등성 확인
- [ ] 비교 스크립트 `scripts/compare-hm-json.mjs`를 만든다. 두 JSON에서 버전·시각·경로 필드를 뺀 뒤 diff한다. 빼는 필드는 `generatedAt`, `repoRoot`, 앱 버전, `startedAt`/`finishedAt`, 프로필의 `root`/`localDir`다. 개인 출력은 커밋하지 않는다.
- [ ] 같은 PC에서 HM CLI(`node D:\dev\harness-manager\out\main\cli.js`)와 MCW(`node out/main/hm-cli.js`)를 같은 명령으로 돌려 비교한다: `doctor --json`, `install --json`(미리보기), `settings --json`, `profiles list --json`, `repos summary --paths <업무 레포들> --json`.
- [ ] doctor와 install 출력은 `~/.harness-manager/absorption-baseline/2026-12-11/`의 스냅샷과도 견준다. 그 사이 PC 상태가 바뀐 부분은 따로 적는다.
- [ ] 설치본에서 `~/.harness-manager/bin/hm.cmd doctor --json`이 MCW를 실행하는지 확인한다. HM v5.3.2를 함께 띄운 뒤 `hm-cli.json`의 writer가 바뀌지 않는지도 확인한다.
- **P3 완료 기준:** 위 비교에서 빼기로 한 필드 말고는 diff가 없다. 공통 검증을 통과한다.

## 위험
| 위험 | 대응 |
|---|---|
| MCW가 심을 가져간 뒤 옮기지 않은 명령(`components` 등)을 부르는 사람 | 종료 코드 2와 안내 문구를 낸다. jinmin-setup은 옮긴 명령만 쓴다 |
| 번들 정의와 개발 레포 정의가 갈라진다 | 정의 원본은 레포 `resources/harness` 하나다. 설치본은 릴리스 시점의 복사본이다 |
| `profiles list`가 기본 프로필 파일을 만든다(쓰기) | HM과 같은 동작이다. 비교는 두 CLI를 같은 상태에서 연달아 돌린다 |
| jsdom 기본 환경에서 엔진 테스트가 깨진다 | Task 1의 node 환경 지정 |
