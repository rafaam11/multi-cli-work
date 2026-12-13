# harness-manager 흡수(MCW 이관) 계획

> 작성 2026-12-11. 이 문서는 큰 틀의 이관 계획이다. 단계마다 시작할 때 별도의 실행 계획(Task 단위)을 `docs/superpowers/plans/`에 따로 만든다.

**Goal:** harness-manager(HM)가 하는 일을 multi-cli-work(MCW) 하나로 모두 할 수 있게 한다. 대상은 엔진, `hm` CLI, 화면, `jinmin` 마켓플레이스다. 그 뒤 HM 레포를 GitHub에서 archive한다.

**결정 사항(2026-12-11 사용자 확정)**
- **범위**: HM의 엔진, CLI, 화면을 모두 MCW로 옮긴다. 일부만 골라 옮기지 않는다.
- **마켓플레이스**: `jinmin` 마켓플레이스(mods 6개와 `jinmin-skills`)를 MCW 레포 루트로 옮긴다. 마켓플레이스 이름 `jinmin`과 플러그인 ID `*@jinmin`은 그대로 둔다.
- **계획서 위치**: 이 문서는 MCW 레포에 둔다.

**범위 밖**: HM M9(회사 스킬을 private 레포로 이관)는 보류 상태를 유지한다.

> **방향 변경(2026-12-11, 같은 날):** HM 전체를 옮기지 않는다. 목표는 "MCW에서 PC별 하네스 목록을 보고, 빠진 항목을 설치하고, 관리 설정을 맞춘다"로 줄였다. 이 문서의 P2 이후는 `2026-12-11-harness-engine-move.md`가 대체한다. P0·P1 기록과 §2 계약 중 상태 폴더·환경변수·마켓플레이스·불변 원칙은 그대로 유효하다. CLI 계약과 `hm-cli.json` 심은 더 이상 유지 대상이 아니다.

---

## 1. 현재 상태

- **역할 분담이 처음부터 달랐다.** HM `AGENTS.md`는 "폴더 구조와 작업 프로젝트 규약은 multi-cli-work가 맡는다"고 정했다. HM은 MCW의 UI와 main 기반 코드를 가져다 썼다(HM M2). HM에서 MCW로 옮긴 것은 지금까지 없었다.
- **MCW에 있는 HM 코드는 repo-sync 사본뿐이다.**
  - 위치: `src/main/repo-sync/engine/*`, `src/shared/repo-sync-types.ts`. 각 파일 첫 줄에 "출처: harness-manager" 주석이 있다.
  - 계약 문서는 HM의 `docs/contracts/repo-sync.md`다.
  - MCW는 HM CLI가 설치돼 있으면 그쪽을 먼저 부른다(`src/main/repo-sync/hm-cli.ts`). 내장 엔진은 HM이 없을 때 쓰는 대체 구현이다.
- **다른 기능이 HM 레포에 기대고 있다.**
  - `jinmin` 마켓플레이스의 GitHub 소스가 `rafaam11/harness-manager`다.
  - `jinmin-setup` 스킬, `hm` CLI, `scripts/bootstrap.ps1`이 HM에 있다.
  - HM 앱의 자동 업데이트는 이 레포의 릴리스를 쓴다.
- **공유 상태 폴더**: `~/.harness-manager/` 아래에 `profiles/`, `profile/`, `backups/`, `repo-sync/`, `bin/`, `settings.json`, `setup-profiles.json`, `repo.json`이 있다.

## 2. 유지할 계약

아래를 바꾸지 않아야 사용자 데이터를 옮기지 않고, 이미 설치된 플러그인과 스킬도 그대로 동작한다.

| 계약 | 내용 |
|---|---|
| 상태 폴더 | `~/.harness-manager/`의 경로와 파일 형식. MCW가 같은 위치를 읽고 쓴다. |
| 환경변수 | `HM_HOME`, `HM_CLAUDE_HOME`, `HM_CODEX_HOME`(테스트 격리) |
| CLI | `hm doctor`, `install`, `capture`, `manifest`, `settings`, `profiles`, `components`, `updates`, `history`, `restore`, `repos sync`, `repos summary`. 인자와 `--json` 출력을 그대로 유지한다. |
| CLI 위치 기록 | `~/.harness-manager/bin/hm-cli.json`과 심 형식(HM `src/main/cli-shim.ts`) |
| 마켓플레이스 | 이름 `jinmin`, 플러그인 ID, `mods/*` version 범프 규약 |
| 계약 문서 | HM `docs/contracts/{repo-sync,cli-settings,cli-recognition,user-profiles}.md` → MCW `docs/contracts/` |
| 불변 원칙 | 사용자 설정 불가침(관리 키, 관리 줄, 마커 블록), `writeFileChecked` 경로, 경로 단위 allowlist, "렌더러는 step id만 보낸다", 엔진은 Electron 비의존, public 노출 점검 |

## 3. 이관 대상과 위치

MCW에 이미 `src/main/profile/`, `src/main/workbench/`, `src/main/settings/`가 있다. 하는 일이 달라 이름이 겹치므로, HM 코드는 `src/main/harness/` 아래로 분리해 넣는다.

| HM 원본 | 규모(테스트 제외) | 역할 | MCW 위치 |
|---|---|---|---|
| `src/main/services/doctor/` | 약 740줄 | 진단 | `src/main/harness/doctor/` |
| `src/main/services/install/` | 약 1,270줄 | manifest step 엔진, JSON/TOML/마커 병합 | `src/main/harness/install/` |
| `src/main/services/capture/`, `manifest/` | 약 1,400줄 | 역수집, manifest 스키마 | `src/main/harness/{capture,manifest}/` |
| `src/main/services/workbench/` | 약 1,270줄 | 공통 스킬·지침, 변경 저널, 복원 | `src/main/harness/workbench/` |
| `src/main/services/cli-settings/` | 약 490줄 | 공식 설정 카탈로그, 부분 편집 | `src/main/harness/cli-settings/` |
| `src/main/services/repair/` | 약 570줄 | AI 복구 | `src/main/harness/repair/` |
| `profile-sync.ts`, `profile-document.ts`, `setup-profiles.ts` | 약 1,250줄 | 프로필, GitHub 동기화 | `src/main/harness/profiles/` |
| `src/main/services/repo-sync/` | 약 850줄 | 레포 일괄 최신화 | MCW `src/main/repo-sync/engine/` 사본을 원본으로 바꾼다. `hm-cli.ts`의 외부 프로세스 호출은 프로세스 내부 호출로 바꾼다. |
| `external-api/`, `cleanup-targets.ts`, `catalog.ts`, `plugins.ts`, `mcp.ts`, `dotfiles.ts`, `node-runtime.ts`, `scan.ts`, `projects.ts` | 약 1,000줄 | 보조 기능 | `src/main/harness/` 아래 |
| `src/main/lib/`(`lock`, `safe-write`, `path-scope`, `toml-validate`, `archive` 등) | | 공용 유틸 | MCW에 같은 것이 있으면 합치고, 없으면 `src/main/harness/lib/` |
| `src/main/cli*.ts`, `cli-shim.ts` | | `hm` CLI | `src/main/harness/cli/`. 진입점은 `out/main/hm-cli.js`. |
| `src/renderer/src/pages/*`, `components/*` | 약 7,200줄 | 화면 | MCW "개발환경" 화면(§4 P4) |
| `manifest/`, `home/` | | 공통 기본 정의 | `resources/harness/`. electron-builder `extraResources`로 넣는다. |
| `mods/`, `plugins/`, `.claude-plugin/marketplace.json` | | 마켓플레이스 | MCW 루트 |
| `scripts/bootstrap.ps1`, `node-runtime.ps1`, `build-codex-mod.mjs`, `probe-codex-mod.mjs`, `update-settings-catalog.py` | | 스크립트 | MCW `scripts/` |

## 4. 단계

작업 브랜치와 PR은 만들지 않고 `main`에 바로 커밋한다(단일 브랜치 원칙, 2026-12-11 사용자 결정). 단계마다 MCW 마이너 릴리스 하나로 낸다.

### P0. 동결과 기준선 (작음)
- [ ] HM에는 이 기간 동안 버그 수정만 받는다. HM `AGENTS.md` 상단에 이관 중이라고 적는다.
- [ ] HM의 미추적 파일(`docs/ux/`, `.tmp-ci-*`)을 커밋할지 버릴지 정한다.
- [ ] 기준 수치를 기록한다.
  - HM `npm test` 통과 수와 `npm run test:e2e` 결과
  - `claude plugin validate` 통과(마켓플레이스, mod 전부)
  - `claude plugin test` 112개(jinmin-hud 47, guard 7, codex-watch 3, mcw-companion 2, mcw-chips 53)
  - PC별 `hm doctor --json`, `hm install --json`, `hm components list --json`, `hm repos summary --json` 출력 스냅샷

### P1. 마켓플레이스 이전 (작음)
- [ ] `mods/`, `plugins/`, `.claude-plugin/marketplace.json`을 MCW 루트로 단순 복사한다. jinmin-mods 흡수(HM M3·M11) 때처럼 히스토리는 가져오지 않는다.
- [ ] MCW 앱 빌드와 분리한다.
  - `vitest.config.ts`의 `exclude`에 `mods/**`, `plugins/**`를 추가한다(지금은 `e2e/**`와 worktree만 빠진다).
  - tsconfig `include`에 들어가지 않게 한다.
  - electron-builder `files`는 지금 `out/**`뿐이므로 그대로 둔다.
- [ ] HM `manifest/plugins.json`과 위저드의 GitHub 소스를 `rafaam11/multi-cli-work`로 바꾸고 HM 패치를 릴리스한다. 그래야 이관 기간에도 새 PC 설치가 맞는 소스를 쓴다.
- [ ] PC 3대에서 소스를 바꾼다.
  - Claude: `claude plugin marketplace remove jinmin` → `add`. 개발 PC는 MCW 폴더를 `directory` 소스로, 그 밖의 PC는 GitHub 소스로 쓴다.
  - Codex: `codex plugin marketplace`를 같은 방식으로 바꾼다.
- [ ] mod 규약(version 범프, Codex 대응, `jinmin-codex` 선택 설치)을 MCW `AGENTS.md`로 옮긴다.
- **완료 기준**: validate가 모두 통과하고 plugin test가 112개 그대로 나온다. `claude plugin update`로 MCW 소스의 새 version을 받을 수 있다.

### P2. 엔진 이전 (큼)
- [ ] §3 표의 main 모듈과 테스트를 `src/main/harness/`로 옮긴다. 순수 Node 모듈이라 import 경로만 고치면 된다.
- [ ] `manifest/`, `home/`을 `resources/harness/`로 옮긴다. 개발 실행과 패키지 실행에서 경로를 찾는 방법을 하나로 정한다. HM 앱이 `app.getAppPath()`와 resources를 고르던 방식을 그대로 쓴다.
- [ ] HM `src/main/lib/`와 MCW에 같은 유틸이 있는지 비교한다. 같은 일을 하면 하나로 합치고, 다르면 `harness/lib/`에 둔다.
- [ ] repo-sync 사본을 원본으로 바꾸고, 파일 머리의 "출처: harness-manager" 주석을 지운다. `repo-sync-service.ts`가 HM CLI를 찾는 분기는 P6 이후에 지운다. 그 전까지는 이전 기간 호환을 위해 둔다.
- [ ] 불변 원칙을 MCW `AGENTS.md`의 "개발환경 엔진" 절로 옮긴다. HM이 지키던 "MCW 소유 파일 읽기 전용"(`~/.codex/multi-cli-work.config.toml`, Codex profile toml) 규칙은 같은 앱 안에서도 유지한다. 엔진이 MCW 설정 코드를 우회해 이 파일들을 쓰지 않게 한다.
- **완료 기준**: MCW `npm test`가 HM에서 옮긴 테스트를 포함해 모두 통과한다. 테스트는 임시 홈으로 격리되어 실제 홈을 건드리지 않는다.

### P3. `hm` CLI (중간)
- [ ] MCW electron-vite 빌드에 `hm-cli` 진입점을 추가한다(`out/main/hm-cli.js`).
- [ ] MCW가 기동할 때 HM `cli-shim.ts` 방식으로 `~/.harness-manager/bin/hm-cli.json`과 심(`hm.cmd`, `hm`)을 쓴다. 이렇게 하면 `jinmin-setup` 스킬과 외부 호출자를 고치지 않아도 된다.
- [ ] 이전 기간에 HM 앱과 MCW 앱이 서로 덮어쓰지 않게 한다.
  - `hm-cli.json`에 쓴 앱의 이름과 버전을 기록한다(`writer` 필드).
  - MCW는 항상 쓴다.
  - HM 마지막 릴리스(P6)는 `writer`가 MCW이면 쓰지 않는다.
- [ ] `jinmin-setup` 스킬의 "hm 찾기" 절에서 레포 클론 경로를 MCW 기준으로 바꾼다(`node out/main/hm-cli.js`).
- **완료 기준**: 같은 PC에서 HM CLI와 MCW CLI의 `doctor`, `install`, `components list`, `repos summary` `--json` 출력을 diff해 같다. 앱 버전과 경로 필드는 비교에서 뺀다.

### P4. 화면 (가장 큼)
- [ ] MCW에 "개발환경" 화면을 추가한다. 타이틀바 명령 레지스트리에서 연다. 구성은 HM v5와 같다.
  - **이 PC**: 공통 / Claude Code / Codex 탭(인식 목록, 설정, 확장)
  - **동기화**: 비공개 GitHub 저장소로 보내기·받기
  - **변경 기록**: 적용 결과, 복원
  - **고급**: 프로필 선택·원본 편집, 셋업 위저드, 정리, 외부 API, doctor 진단
- [ ] IPC 채널은 MCW `src/shared/api-types.ts`와 `src/main/ipc-validation.ts`에 추가한다. 두 앱 모두 타입드 contextBridge와 정확한 키 집합 검사를 쓰므로 거의 그대로 옮길 수 있다.
- [ ] 스타일을 MCW 토큰으로 바꾼다. HM의 주황 `--primary`와 따뜻한 회색 바탕은 버리고, HM `components/ui.tsx` 공통 컴포넌트는 MCW 쪽의 같은 컴포넌트와 합친다. HM `style-contract.test.ts`의 검사 항목은 MCW 스타일 계약 테스트에 합친다.
- [ ] 자동 적용 타이머는 MCW main에서 돌린다(30초마다 로컬 정의 변경 감지, 30분마다 원격·업데이트 확인).
  - HM과 같은 잠금 파일을 쓴다(HM `src/main/lib/lock.ts`). 그래야 이관 기간에 두 앱이 함께 떠 있어도 겹치지 않는다.
  - 실행 코드, 권한, hook, MCP, 패키지 변경은 지금처럼 자동 적용하지 않고 보류한다.
- [ ] 개발환경 화면은 lazy load한다. MCW 첫 화면의 기동 시간이 늘지 않게 하기 위해서다.
- [ ] HM e2e(임시 홈에서 실제 Electron·IPC·파일 저장 검증)를 MCW Playwright로 옮긴다.
- **완료 기준**: 임시 홈 e2e에서 다음 흐름이 통과한다.
  - 공통 스킬 편집 → 변경 검토 → 이 PC에 적용
  - 복원
  - GitHub 프로필 수신 미리보기(네트워크는 격리)
  - 셋업 위저드에서 install 미리보기

### P5. 문서와 부트스트랩 (작음)
- [ ] HM `AGENTS.md`의 "설치해줘" 절차와 v3~v5 결정 중 아직 유효한 것을 MCW `AGENTS.md`로 옮긴다. 폐기된 v3 결정(첫 화면 카드 그리드 등)은 옮기지 않는다.
- [ ] `scripts/bootstrap.ps1`의 클론 대상과 빌드 명령을 MCW로 바꾼다.
- [ ] MCW README에 개발환경 기능 절을 추가한다. `docs/installation.md`도 고친다.
- [ ] 업무 프로젝트 R_바이브코딩의 레포 목록에서 harness-manager를 뺄 준비를 한다(P6에서 실제로 뺀다).

### P6. HM 종료 (작음, 순서는 HM M11·M12를 따른다)
1. [ ] HM 마지막 릴리스를 낸다. 앱 상단에 "Multi CLI Work로 옮겼습니다" 배너와 MCW 릴리스 링크를 띄운다. `hm-cli.json` 양보 규칙(P3)도 넣는다.
2. [ ] HM README 맨 위에 이전 안내를 적는다.
3. [ ] PC 3대에서 MCW 개발환경 화면, `hm` CLI, 마켓플레이스 업데이트가 동작하는지 확인한다.
4. [ ] 각 PC에서 HM 앱을 제거한다. `~/.harness-manager/`는 지우지 않는다(MCW가 쓴다).
5. [ ] HM 레포를 GitHub에서 archive한다.
6. [ ] 업무 프로젝트 레포 목록에서 harness-manager를 뺀다. 로컬 폴더 `D:\dev\harness-manager`는 사용자가 지운다.
7. [ ] MCW `repo-sync-service.ts`에서 HM CLI를 찾는 분기를 지운다.

## 5. 위험과 대응

| 위험 | 대응 |
|---|---|
| HM 자동 업데이트가 끊겨 이전 사실을 모르는 PC가 남는다 | 마지막 HM 릴리스에 배너를 넣는다. archive 전에 PC 3대를 직접 확인한다(P6-3). |
| 이전 기간에 두 앱이 함께 자동 적용하거나 심을 덮어쓴다 | 같은 잠금 파일을 쓰고 `hm-cli.json`의 `writer` 우선권 규칙을 둔다(P3, P4). |
| 마켓플레이스 소스를 바꾸는 사이 플러그인이 일시적으로 빠진다 | remove → add를 한 번에 실행하고, 바로 `claude plugin list`로 확인한다. |
| public 레포 노출 | MCW도 개인 경로, 개인 배경 지침, 회사 스킬, 비밀값을 커밋하지 않는다. HM의 public 노출 점검 항목을 MCW `AGENTS.md`에 옮긴다. |
| MCW 앱 크기와 기동 시간 증가 | 개발환경 화면을 lazy load한다. 엔진은 화면을 열거나 타이머가 돌 때 불러온다. |
| 앱 데이터 충돌 | appId가 다르다(`com.digitrack.claudeharnessmanager`와 `com.rafaam11.multicliwork`). 공유하는 것은 `~/.harness-manager/`뿐이고 형식을 바꾸지 않는다. |

## 6. 검증 요약

| 단계 | 검증 |
|---|---|
| 공통 | MCW `npm test`, `npm run build`, `npm run test:e2e` |
| P1 | `claude plugin validate`, `claude plugin test` 112개, PC 3대 `claude plugin list` |
| P2·P3 | HM CLI와 MCW CLI의 `--json` 출력 diff(§P3 완료 기준) |
| P4 | 임시 홈 e2e 흐름(§P4 완료 기준), 실제 PC에서 이 PC 적용 1회 |
| P6 | 새 PC 또는 빈 임시 홈에서 MCW만으로 "설치해줘" 절차를 끝까지 실행: `doctor` → `install` 미리보기 → 실행 → `doctor` 재확인 |
