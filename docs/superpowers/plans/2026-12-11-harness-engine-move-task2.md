# 작업 지시서: multi-cli-work Task 2 — 공유 타입과 잎 라이브러리 이전

- 작성: 2026-12-11
- 받는 쪽: 개발 실행 세션 (Claude Code 또는 Codex)
- 근거 문서: `docs/superpowers/plans/2026-12-11-harness-engine-move.md` 의 "Task 2", "유틸 합치기 표", "공통 검증"
- 기준 커밋: multi-cli-work `ae067cb` (main, Task 1 검증 기록), harness-manager `c96f23c` (v5.3.1, 기본 브랜치)
- 근거 표시: 표시 없는 내용은 두 레포 원문으로 확인한 것. [추정] = 확인한 사실에서 끌어낸 판단.

---

## 0. 한 줄 요약

harness-manager(HM)에서 **타입 파일 7개 + 설정 카탈로그 JSON 3개**를 `src/shared/harness/`로, **config 상수 9개와 잎 라이브러리 4개**를 `src/main/harness/`로 복사한다. 앱 코드는 아직 아무것도 이것을 import하지 않으므로 MCW 동작은 그대로다. 새 패키지 의존성은 없다. 테스트는 HM에서 1개만 옮겨 와 통과 수가 **+1** 된다.

## 1. 목적

Task 3(repo-sync 원본 교체)과 Task 4(엔진 모듈 이전)가 import할 바닥 층을 먼저 깐다. Task 4에서 HM 엔진 코드를 옮길 때 import 경로를 `@shared/` → `@shared/harness/`, `../../config.js` → `../config.js` 같은 기계적 치환만으로 끝낼 수 있게 하는 것이 핵심이다.

## 2. 선행 조건 (Task 1과의 관계)

| 항목 | 상태 | 근거 |
|---|---|---|
| `@shared` 별칭(main·preload·vitest), `tsconfig.node.json`의 `paths`·`resolveJsonModule` | 완료 | 계획서 Task 1 체크, `b36d64c`, 검증 기록 `ae067cb` |
| Task 1의 남은 하위 항목 "옮긴 테스트 파일 머리에 `// @vitest-environment node`" | **이 Task에서 처음 적용** | 계획서 Task 1 둘째 체크박스("Task 2부터 적용") |
| HM 레포 읽기 | 가능 | `rafaam11/harness-manager` 공개 레포, `git clone --depth 1`로 읽음 |

시작 전에 확인:
```bash
git -C <MCW> fetch origin && git -C <MCW> status   # main이 origin/main과 같고 작업 트리가 깨끗해야 함
git -C <HM> rev-parse HEAD                          # c96f23c... 인지 확인. 다르면 차이를 계획서 기록에 남김
```
HM은 **읽기만** 한다. HM 쪽 파일을 고치거나 커밋하지 않는다.

## 3. 범위: 옮길 파일

### 3-1. 공유 타입 → `src/shared/harness/` (파일 이름은 HM 그대로 유지)

이름을 바꾸지 않는 이유: Task 4에서 엔진 import를 `@shared/X` → `@shared/harness/X` 한 번의 치환으로 끝내기 위해서다. MCW의 `src/shared/workbench-types.ts`, `repo-sync-types.ts`, `api-types.ts`와 이름이 겹치지만 폴더가 달라 충돌하지 않는다.

| HM 원본 | MCW 대상 | 줄 수 | 내부 import |
|---|---|---|---|
| `src/shared/manifest-types.ts` | `src/shared/harness/manifest-types.ts` | 205 | 없음 |
| `src/shared/doctor-types.ts` | `src/shared/harness/doctor-types.ts` | 78 | `./manifest-types` |
| `src/shared/install-types.ts` | `src/shared/harness/install-types.ts` | 75 | `./doctor-types`, `./manifest-types` |
| `src/shared/setup-profile-types.ts` | `src/shared/harness/setup-profile-types.ts` | 24 | 없음 |
| `src/shared/cli-settings-types.ts` | `src/shared/harness/cli-settings-types.ts` | 18 | `./provider-types` |
| `src/shared/workbench-types.ts` | `src/shared/harness/workbench-types.ts` | 49 | `./provider-types` |
| `src/shared/provider-types.ts` | `src/shared/harness/provider-types.ts` | 11 | 없음 |
| `src/shared/cli-settings/catalog/claude.json` | `src/shared/harness/cli-settings/catalog/claude.json` | 5,137 | — |
| `src/shared/cli-settings/catalog/codex.json` | `src/shared/harness/cli-settings/catalog/codex.json` | 8,381 | — |
| `src/shared/cli-settings/catalog/claude-index.json` | `src/shared/harness/cli-settings/catalog/claude-index.json` | 2,225 | — |
| `src/shared/cli-settings/catalog/SOURCES.md` | `src/shared/harness/cli-settings/catalog/SOURCES.md` | 9 | — |

- 내부 import는 모두 같은 폴더 상대경로라 그대로 두면 된다.
- 7개 타입 파일은 Node 전용 타입(`NodeJS`, `Buffer`, `node:`)을 쓰지 않는다. `tsconfig.web.json`도 `src/shared/**/*.ts`를 검사하지만 통과할 것이다 [추정: grep으로 확인, 실제 tsc는 개발 세션이 돌림].
- JSON은 Task 2에서 아무도 import하지 않는다. Task 4의 `cli-settings/catalog.ts`가 처음 쓴다.
- `SOURCES.md`의 "Regenerate with `python scripts/update-settings-catalog.py`" 문장: 그 스크립트는 MCW에 없다. 한 줄을 "재생성 스크립트는 harness-manager 레포 `scripts/update-settings-catalog.py`(c96f23c)에 있다"로 고친다.

**`src/shared/harness/dto.ts` (새 파일)** — 엔진이 HM `api-types.ts`에서 쓰는 타입은 `CleanupCandidate` 하나뿐이다(엔진 대상 26개 파일 import 조사). HM `src/shared/api-types.ts` 71–77행의 `CleanupCandidate` 인터페이스를 주석까지 그대로 옮긴다. 다른 api-types 내용은 옮기지 않는다.

**옮기지 않는 HM shared 파일**: `types.ts`(배럴), `api-types.ts`(위 1개 제외), `repo-sync-types.ts`(Task 3에서 처리), `pc-status-types.ts`, `example-types.ts`, `repair-types.ts`, `mod-parity.ts`, `external-api/**` — 모두 계획서 "버린다" 쪽이거나 다른 Task 소관.

### 3-2. config → `src/main/harness/config.ts`

계획서: "엔진이 쓰는 상수만". Task 4 엔진 대상 26개 파일과 HM repo-sync가 실제로 import하는 상수를 세어 보니 아래 9개다.

| 옮김 (9) | 쓰는 곳(HM) |
|---|---|
| `HM_USER_HOME` | capture, doctor |
| `CLAUDE_HOME`, `CLAUDE_JSON`, `CODEX_HOME` | capture, doctor |
| `APP_STATE_DIR` | capture, doctor, install/engine |
| `APP_SETTINGS_FILE` | doctor, install/engine |
| `PROFILE_DIR`, `AGENTS_SKILL_LOCK`, `BACKUP_DIR` | capture |

- 정의 순서·주석·env 해석(`HM_HOME`, `HM_CLAUDE_HOME`, `HM_CODEX_HOME`, `CODEX_HOME`)은 HM `src/main/config.ts` 1–30행 그대로.
- **빼는 것**: `REPO_LOCATION_FILE`(capture의 레포 탐색 전용이고 계획서가 "repo.json은 읽지도 쓰지도 않는다"고 정함), `ALLOWED_ROOTS`, `AGENTS_SKILLS_DIR`, `ARCHIVE_ROOT`, `STALE_DAYS`, `AGENT_SIZE_WARN_BYTES`, `REPO_SYNC_DIR`, `HM_CLI_BIN_DIR`, `TEMP_DIRS`. Task 3·4에서 필요해지면 그때 더한다.
- 주의(Task 4로 넘기는 사실): 상수가 import 시점에 `process.env`를 읽는다. 임시 홈 테스트는 env를 먼저 세팅한 뒤 동적 import해야 한다.

### 3-3. 잎 라이브러리 → `src/main/harness/lib/`

| 대상 | HM 원본 | 옮길 내용 | HM 테스트 |
|---|---|---|---|
| `lock.ts` | `src/main/lib/lock.ts` (14줄) | 그대로 | 없음 |
| `safe-write.ts` | `src/main/lib/safe-write.ts` (10줄, `ConflictError`, `sha256`) | 그대로 | 없음 |
| `request.ts` | `src/main/ipc-validation.ts` (70줄) | `RequestError`, `fail`, `isRecord`, `exactObject`, `nonEmptyString`만 | 없음(HM `ipc.test.ts`는 IPC 등록 테스트) |
| `windows-env.ts` | `src/main/platform-env.ts` (99줄) | `ExecFile` 타입, `execFileAsync`, `refreshWindowsEnvironment`, `mergeWindowsEnvironment`만 | `platform-env.test.ts`의 첫 번째 `it` |
| `windows-env.test.ts` | `src/main/platform-env.test.ts` (49줄) | 첫 `it`("refreshes PATH and NVM variables together…") 하나 + 머리의 `// @vitest-environment node` | — |

판단 근거와 기본값:
- `request.ts`를 줄이는 이유: 엔진 대상 26개 파일이 쓰는 것은 `RequestError`(5개 파일), `exactObject`·`nonEmptyString`(`workbench/definition.ts` 1개 파일)뿐이다(여러 줄 import까지 조사). `providerFilter`를 빼면 `ProviderFilter` 타입 의존도 사라진다. IPC 입력 검증은 Task 9에서 MCW `ipc-validation.ts`에 넣으므로 여기 둘 필요가 없다. (계획서 문구 "옮긴다"를 전체 복사로 읽고 싶으면 70줄 그대로 두고 import만 `@shared/harness/provider-types`로 바꿔도 된다. 기본은 축소.)
- `windows-env.ts`를 줄이는 이유: `prependPath`, `discoverSessionEnvironment`는 MCW `src/main/platform-env.ts`에 이미 있다(19·99행 export). 계획서가 windows-env로 분리하는 이유는 "앱 기동 경로를 건드리지 않기 위해서"이므로 MCW `platform-env.ts`는 손대지 않는다.
- `lock`, `safe-write`, `request`에는 HM 테스트가 없다. 새 테스트를 쓰지 않는다. 계획서 기준("통과 수는 HM에서 옮긴 테스트 수만큼만 늘어야 한다")과 맞추기 위해서다.
- `writeFileChecked`는 `safe-write.ts`가 아니라 HM `services/capture/capture.ts` 275행에 있다. Task 4 몫이다.
- `ProgressReport` 타입(HM `window-progress.ts`)은 `install/session.ts`만 쓴다. Task 4에서 `src/main/harness/install/`에 둔다(유틸 합치기 표). 이 Task에서는 옮기지 않는다.

## 4. 단계

1. `src/shared/harness/` 만들고 3-1 표대로 복사. `dto.ts` 작성. `SOURCES.md` 한 줄 수정.
2. `src/main/harness/config.ts` 작성(3-2).
3. `src/main/harness/lib/` 4개 파일과 테스트 1개 작성(3-3). HM의 `.js` 확장자 상대 import 스타일은 그대로 둬도 된다(Bundler 해석). 파일 머리에 "출처" 주석은 달지 않는다(Task 3에서 repo-sync의 출처 주석도 지우는 방침).
4. 줄끝 LF 확인: `git diff --cached --stat` 뒤 `git ls-files --eol src/shared/harness src/main/harness`에서 `i/lf`인지 본다. HM 원본은 CRLF가 없다(확인함).
5. 라이선스 고지(아래 6절 결정 1의 기본값): HM `docs/licenses/openai-codex.txt`, `docs/licenses/schemastore.txt`를 MCW `docs/licenses/`로 복사하고, 루트에 `THIRD_PARTY_NOTICES.md`를 만들어 HM의 "CLI 설정 카탈로그" 절만 옮긴다(경로는 `src/shared/harness/cli-settings/catalog/`로 고침). 외부 API 카탈로그 절은 옮기지 않는다.
6. 검증(5절).
7. 계획서 갱신: Task 2 두 체크박스를 `[x]`로, Task 1의 둘째 체크박스에 "Task 2에서 `windows-env.test.ts`에 적용"을 적고 `[x]`. Task 1처럼 검증 기록(커밋, Node 버전, OS, 파일 수, 통과·건너뜀·실패 수, HM 기준 커밋 `c96f23c`)을 남긴다.
8. `main`에 커밋한다(단일 브랜치 원칙). 커밋 메시지 예: `feat(harness): move shared types and leaf libs from harness-manager (Task 2)` 본문에 HM 커밋 해시와 옮긴 파일 목록. **푸시는 사용자 확인 뒤.**

## 5. 검증

순서는 계획서 "공통 검증" 그대로.

```bash
npm test
npm run typecheck
npm run build        # 클라우드 Linux에서는 Task 1처럼 electron-vite build까지 확인
npx vitest run src/main/harness   # 옮긴 테스트만 따로: 1 passed
```

기대 수치(기준선 대비 +1 파일, +1 테스트):

| 환경 | 기준선 | Task 2 뒤 기대값 |
|---|---|---|
| Windows 11 (Task 0, `c643024`) | 파일 289(실패 1), 테스트 3,121 통과 / 3,123 | 파일 290(실패 1), 테스트 **3,122 통과 / 3,124**. 실패는 `claude-integration.test.ts` turn records 2개뿐 |
| Linux 클라우드 (Task 1, `b36d64c`) | 파일 289(288 통과, 1 건너뜀), 3,121 통과·2 건너뜀·실패 0 | 파일 290(289 통과, 1 건너뜀), **3,122 통과·2 건너뜀·실패 0** |

추가 확인:
- `grep -rn "@shared/harness\|main/harness" src --include=*.ts | grep -v "^src/shared/harness\|^src/main/harness"` 결과가 비어야 한다. 앱 코드가 아직 아무것도 쓰지 않는다는 뜻이다(1단계 원칙: MCW 앱 동작은 바뀌지 않음).
- `git diff --stat origin/main`에 `package.json`, `package-lock.json`이 없어야 한다.
- 실패 수가 기준과 다르면 git·파일 I/O 테스트 시간 초과 여부를 먼저 본다(그 파일만 다시 돌림, 계획서 규칙).

Linux 클라우드에서 돌릴 때: `npm ci --ignore-scripts`(postinstall의 electron 재빌드는 막힘, Task 1과 같음).

## 6. 사용자 결정이 필요한 것 (기본값으로 진행 가능)

| # | 내용 | 기본값 | 이유 |
|---|---|---|---|
| 1 | Apache-2.0 카탈로그(`codex.json`, `claude.json`)를 MCW 공개 레포에 넣을 때 라이선스 사본·고지 추가 | 추가(4절 5단계) | HM은 `THIRD_PARTY_NOTICES.md`와 `docs/licenses/`로 고지하고 있고 MCW에는 둘 다 없다. Apache-2.0은 재배포 시 라이선스 사본 제공을 요구한다 |
| 2 | `request.ts` 범위 | 엔진이 쓰는 3개만 | 3-3 참고 |
| 3 | 푸시 | 사용자 확인 뒤 | 계획서 단일 브랜치 원칙 |

## 7. 완료 조건

- [ ] 3절의 파일이 모두 지정 위치에 있고, 내용은 HM `c96f23c`와 같다(축소한 `request.ts`, `windows-env.ts`, `config.ts`, `SOURCES.md` 한 줄 제외).
- [ ] `npm test`, `npm run typecheck`, `npm run build` 통과. 수치가 5절 기대값과 같다.
- [ ] 앱 코드가 새 파일을 import하지 않는다. `package.json` 변경 없음.
- [ ] 계획서 Task 2(와 Task 1 둘째 항목)가 체크되고 검증 기록이 남았다.
- [ ] `main`에 커밋 1개. 푸시는 확인 뒤.

## 8. 하지 말 것

- HM 레포 수정·커밋·브랜치 생성.
- 작업 브랜치나 PR 만들기, 확인 없는 푸시·릴리스.
- MCW 기존 파일 수정: `src/shared/{api-types,workbench-types,repo-sync-types}.ts`, `src/main/{platform-env,ipc-validation,window-progress}.ts`, `src/main/repo-sync/**`. (계획서 갱신, 새 고지 파일만 예외)
- 패키지 추가(`diff`, `smol-toml`, `toml-eslint-parser`, `ajv`는 Task 4).
- Task 3·4 일 끌어오기: repo-sync 교체, `writeFileChecked`, `ProgressReport`, 엔진 모듈.
- 새 테스트 작성(통과 수 기준이 어긋남).
- 개인 경로, 회사 스킬 이름, 개인 플러그인 목록이 든 출력을 커밋하기(MCW는 public, 기준선 문서 규칙).

## 9. 다음 Task로 넘기는 메모

- Task 4 import 치환 규칙: `@shared/<x>-types` → `@shared/harness/<x>-types`, `@shared/api-types`의 `CleanupCandidate` → `@shared/harness/dto`, `@shared/cli-settings/catalog/*.json` → `@shared/harness/cli-settings/catalog/*.json`, `../../config.js` → `src/main/harness/config.ts` 기준 상대경로, `lib/{lock,safe-write}` → `harness/lib/`, `ipc-validation` → `harness/lib/request`, `platform-env`의 `refreshWindowsEnvironment` → `harness/lib/windows-env`, `providers/provider-launch`의 `findOnPath` → MCW 것(계획서: HM 테스트 케이스로 먼저 동작 비교).
- capture.ts의 `REPO_LOCATION_FILE` 사용처(62·148행)는 레포 탐색 제거와 함께 없어진다 [추정].
