# 레포 일괄 최신화 계약 (repo-sync)

multi-cli-work(mcw)가 업무 프로젝트에 묶인 레포들을 fast-forward로만 최신화하고, 결과를 레포 단위로 보고할 때 지키는 규칙이다.

- **엔진**: `src/main/repo-sync/engine/`. 앱 main 프로세스 안에서 돈다. Electron을 import하지 않는다.
- **서비스**: `src/main/repo-sync/repo-sync-service.ts`. 업무 프로젝트를 레포 경로 목록으로 풀어 엔진에 넘기고, 겹친 호출을 묶는다.
- **공유 타입**: `src/shared/repo-sync-types.ts`.
- 이 계약은 `projects.json` 계약(`docs/superpowers/specs/registry-contract.md`)과 별개다.
- 엔진과 이 문서는 harness-manager(HM)에서 옮겨 왔다. HM은 폐기 중이고, 원본은 이제 이 문서와 위 코드다. 상태 폴더 이름 `~/.harness-manager/repo-sync/`는 기존 기록을 이어 쓰려고 그대로 둔다.

## 1. 호출 방법

### 1-1. 레포 목록 만들기
업무 프로젝트 하나를 아래 세 출처의 경로로 푼다(`work-project-repos.ts`). 같은 레포는 경로 키(§4)로 한 번만 남긴다.
- 역할이 레포인 멤버 폴더
- 연결된 셸의 `repos:` → `<dev>/<repo>`. 그 자리에 없고 `<dev>/_archive/<repo>`에 있으면 뺀다.
- 연결된 셸의 외부 경로(`external_paths:`, `externalPaths`)

존재 여부나 git 레포 여부는 여기서 거르지 않는다. 엔진이 `missing`이나 `not-a-repo`로 보고한다.

### 1-2. 서비스 함수
| 함수 | 하는 일 |
|---|---|
| `sync(workProjectId, { force, waitMs? })` | 업무 프로젝트의 레포를 최신화한다 |
| `syncPaths(label, paths, { force, waitMs? })` | 경로 목록을 바로 받아 최신화한다 |
| `last(workProjectId)` | 네트워크 없이 state.json의 마지막 기록만 읽는다 |

- `force`: 쿨다운(§4)을 무시한다. 중복 제거는 force여도 그대로 적용한다.
- `waitMs`: 그 시간이 지나면 그때까지의 보고서를 돌려준다. 남은 레포는 `pending`에 들어간다. 엔진은 남은 레포를 뒤에서 마저 처리해 state.json에 기록한다. 앱 프로세스 안에서 돌기 때문에 앱을 끄면 남은 처리도 끊긴다.
- 프로젝트가 없거나 레포가 하나도 없으면 `null`이다. 실행 중 예상하지 못한 오류도 `null`로 돌려준다.

### 1-3. 부르는 곳
| 부르는 곳 | force | waitMs |
|---|---|---|
| 업무 프로젝트 상세의 최신화 버튼(`work-projects:sync-repos`) | true | 없음(끝까지 기다림) |
| 세션 시작(§7) | false | 3000 |
| PC 간 이어받기의 열 위치(`resume-service.ts`) | true | 10000 |

## 2. 출력 스키마 (`RepoSyncReport`)
```ts
{
  schemaVersion: 1,
  label?: string,
  startedAt: string,            // ISO
  finishedAt: string,
  results: RepoResult[],        // 입력 순서. 같은 레포를 다른 표기로 여러 번 넣어도 한 번만 처리한다
  pending: string[],            // waitMs 안에 끝나지 않은 경로(last에서는 "기록 없음")
  summary: string               // 세션 컨텍스트에 그대로 넣는 한국어 블록
}
RepoResult = {
  path: string,                 // path.resolve한 원형
  status: "updated" | "up-to-date" | "skipped" | "failed",
  reason?: "missing" | "cloud-sync" | "not-a-repo" | "detached" | "no-upstream" | "in-progress-op" | "dirty" | "diverged",
  failKind?: "network" | "auth" | "timeout" | "overwrite" | "git",
  error?: string,               // git stderr 마지막 줄
  commits?: number,             // updated일 때 받아 온 커밋 수
  ahead?: number, behind?: number,
  branch?: string, upstream?: string,
  finishedAt: string,
  cached: boolean               // 이번 호출에서 git을 돌리지 않고 기록을 재사용했으면 true
}
```
summary 예:
```
레포 3개 중 1개 최신화, 1개 이미 최신, 1개 건너뜀
- 최신화: alpha(2커밋)
- 건너뜀: sample-app(로컬 변경)
```
화면 라벨은 `REPO_SKIP_LABELS`·`REPO_FAIL_LABELS`(공유 타입)와 같은 문구를 쓴다.

## 3. 안전 정책 (판정 순서가 곧 계약이다)
레포마다 아래 순서로 판정한다. 먼저 걸리는 사유 하나만 남긴다.

| 순서 | 검사 | 결과 |
|---|---|---|
| 1 | 경로가 폴더로 존재하지 않음 | `skipped/missing` |
| 2 | 클라우드 동기화 폴더 아래(§5). git을 부르기 전에 판정한다 | `skipped/cloud-sync` |
| 3 | `rev-parse --show-toplevel`이나 `--absolute-git-dir`이 실패하거나, 최상위가 받은 경로와 다름(레포의 하위 폴더 포함). 두 경로는 실제 경로로 푼 뒤 비교한다 | `skipped/not-a-repo` |
| 4 | `git status` 실패 | `failed/<분류>` |
| 5 | detached HEAD | `skipped/detached` |
| 6 | upstream 없음 | `skipped/no-upstream` |
| 7 | git-dir에 `MERGE_HEAD`·`rebase-merge`·`rebase-apply`·`CHERRY_PICK_HEAD`·`REVERT_HEAD`가 있음 | `skipped/in-progress-op` |
| 8 | 추적 파일에 커밋 안 된 변경·충돌이 있음. **untracked는 막지 않는다** | `skipped/dirty` |
| 9 | `git fetch --prune` 실패 | `failed/<분류>` |
| 10 | `rev-list --left-right --count HEAD...@{u}` 실패(prune으로 원격 브랜치가 사라짐) | `skipped/no-upstream` |
| 11 | `rev-list` 출력을 읽지 못함 | `failed/git` |
| 12 | behind = 0 | `up-to-date`(ahead 기록) |
| 13 | ahead > 0, behind > 0 | `skipped/diverged` |
| 14 | `git merge --ff-only @{u}` 실패 | `failed/<분류>`. untracked를 덮어써야 하는 경우는 `overwrite`이고 작업 트리는 그대로다 |
| 15 | 성공 | `updated`, `commits = behind` |

- 실행하는 명령은 위의 `rev-parse`·`status`·`fetch --prune`·`rev-list`·`merge --ff-only @{u}`뿐이다. **reset, push, force, clean, stash, rebase, checkout은 쓰지 않는다.** 현재 브랜치만 다룬다.
- 셸을 거치지 않고 고정된 인자 목록으로 실행한다. 환경에 `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`를 넣고 `GIT_ASKPASS`와 `SSH_ASKPASS`를 비운다. ssh는 `BatchMode=yes`로 부르되, 사용자가 `GIT_SSH_COMMAND`를 정해 두었으면 그 값을 쓴다. 인증이 필요하면 창을 띄우지 않고 `auth`로 실패한다.
- 제한 시간: 조회 10초, fetch 60초, merge 30초. 시간을 넘기면 `timeout`이다. 단, 3번의 `rev-parse`는 `not-a-repo`, 10번의 `rev-list`는 `no-upstream`이 된다.
- 실패 분류는 stderr로 한다. `timeout`, `overwrite`, `auth`, `network` 순서로 보고, 그 밖은 `git`이다. 공개키 거부도 네트워크 문구를 함께 찍으므로 인증을 먼저 본다. 대표 문구는 아래와 같고 전체 목록은 `engine/git.ts`의 `classifyGitFailure`에 있다.
  - `auth`: authentication failed, could not read Username, Permission denied (publickey), terminal prompts disabled, HTTP 401/403
  - `network`: could not resolve host, unable to access, failed to connect, could not read from remote repository, does not appear to be a git repository
- 어떤 실패도 예외로 올라가지 않는다. 세션 시작을 막지 않는다.

## 4. 동시성, 중복 제거, 쿨다운
- **경로 키**: `path.resolve` → 구분자 통일 → 후행 구분자 제거 → Windows에서는 소문자(`toLocaleLowerCase("en-US")`). `workspacePathKey`와 같은 규칙이고, 절대경로에서 두 함수의 답이 같은지 `work-project-repos.test.ts`가 확인한다.
- **동시 실행**: 기본 4개다.
- **같은 목록의 호출**: 경로 목록이 같은 실행이 진행 중이면 서비스가 그 결과를 함께 기다린다. 진행 중인 실행이 force가 아닌데 force 호출이 오면, 앞 실행이 끝난 뒤 다시 돌린다.
- **같은 레포**: 같은 키의 실행이 프로세스 안에서 진행 중이면 엔진이 새로 돌리지 않고 그 결과를 함께 기다린다.
- **프로세스 사이**: 레포마다 잠금을 하나 둔다. 설치본과 개발 빌드가 함께 떠 있거나 옛 HM이 남아 있는 PC에서도 git이 겹치지 않게 한다.
  - 잠금 위치: `~/.harness-manager/repo-sync/locks/<sha1(경로 키) hex>`
  - 라이브러리: `proper-lockfile`. 옵션은 `realpath:false`, `lockfilePath = <대상>.lock`, stale 10초, 갱신 5초.
  - 잠금을 기다리는 한도는 120초다. 넘기면 `failed/timeout`이다.
  - 잠금을 얻은 뒤 state.json의 그 레포 결과가 **기다리기 시작한 시각 이후**에 끝난 것이면, git을 돌리지 않고 그 결과를 `cached:true`로 쓴다.
- **같은 잠금을 쓰는 다른 기능**: Duet 감시기의 fetch, 기본 브랜치 pull 버튼, Git 그래프 창이 `src/main/duet/duet-lock.ts`로 같은 잠금을 잡는다. 대기 한도는 감시기 5초, 나머지 둘 30초다. 잠금 위치나 옵션을 바꾸면 이 파일도 함께 고친다.
- **쿨다운**: `force`가 아니고, 마지막 결과가 `updated`나 `up-to-date`이며 10분 안이면 그 결과를 `cached:true`로 돌려준다. 건너뜀과 실패에는 쿨다운이 없다.

## 5. 클라우드 동기화 폴더 제외
- Google Drive: 경로 세그먼트에 `My Drive`·`내 드라이브`·`Google Drive`·`Shared drives`·`공유 드라이브`가 있다(대소문자 무시).
- OneDrive: 환경변수 `OneDrive`·`OneDriveCommercial`·`OneDriveConsumer`의 경로 아래다.
- Teams·SharePoint: 레지스트리 `HKCU\Software\SyncEngines\Providers\OneDrive\*`의 `MountPoint` 아래다. `reg query` 출력은 코드 페이지 때문에 한글이 깨지므로 PowerShell의 UTF-8 출력으로 읽는다. 읽지 못하면 추가 위치가 없는 것으로 본다.
- 사용자 제외: `~/.harness-manager/repo-sync/config.json`의 `{"excludePaths": ["…"]}` 아래다. 사용자가 손으로 쓰는 파일이고, 엔진은 읽기만 한다. 파일이 없거나 잘못됐으면 제외 없이 돈다.

## 6. 상태 파일
- 위치: `~/.harness-manager/repo-sync/`. 환경변수 `HM_HOME`을 주면 `<HM_HOME>/.harness-manager/repo-sync/`를 쓴다(시험 격리).
- `state.json`의 형태: `{ schemaVersion: 1, updatedAt, repos: { <경로 키>: RepoResult } }`. 저장된 `cached`는 늘 false다.
- **쓰기**: `src/main/storage/json-store.ts`를 거친다. 파일 잠금(`state.json.lock`) 안에서 임시 파일을 쓴 뒤 rename으로 바꾸고, 파싱되는 파일만 `.bak`으로 남긴다.
- **읽기**: 모르는 키를 무시한다(exact-keys 금지). 필드는 optional로만 늘린다. registry-contract §8의 다운그레이드 함정을 피하기 위해서다.
- 본 파일을 읽지 못하면 `.bak`을 읽고, 그것도 안 되면 "기록 없음"으로 보고 최신화를 계속한다. 기록 실패는 최신화 결과를 바꾸지 않는다.
- `~/.harness-manager/bin/hm-cli.json`이 남아 있어도 읽지 않는다.

## 7. 세션 시작 연동
1. 폴더가 업무 프로젝트에 속하고, 띄우는 세션이 코딩 에이전트이고, 설정 `repoSyncOnSessionStart`가 켜져 있을 때만 돈다.
2. 세션을 띄우기 직전에 `sync(workProjectId, { force: false, waitMs: 3000 })`를 부른다.
3. 최대 3.5초 기다린다. 진행 중이던 버튼 실행에 합류해도 이 상한은 같다. 보고서를 받으면 `summary`를 브리프(`MULTI_CLI_WORK_PROJECT_BRIEF`)에 "레포 최신화" 절로 넣는다. 받지 못하면 넣지 않는다.
4. 건너뜀이나 실패가 있으면 앱 알림으로도 띄운다. 같은 업무 프로젝트에서 내용이 같은 알림은 10분 안에 다시 띄우지 않는다.
5. 세션은 결과와 상관없이 띄운다. SessionStart hook 안에서는 최신화를 돌리지 않는다. Codex hook은 5초 제한이 있고, 동시에 뜬 세션들의 pull이 겹치기 때문이다.

## 8. 버전
- 이 문서는 `schemaVersion: 1`이다. state.json을 호환되지 않게 바꾸면 `schemaVersion`을 올린다. 엔진은 1이 아닌 파일을 읽지 못한 것으로 다룬다(§6).
