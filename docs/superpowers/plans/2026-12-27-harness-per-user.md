# 하네스를 사용자별로 나누기 (로그인 없이, Drive 기준)

## Context

사용자가 하네스 설정을 Google 로그인으로 구분할 수 있는지 물었다. 답변으로 정한 것은 두 가지다.
- 나누는 기준은 **사용자별**이다. 다른 사람도 MCW를 쓰고, 각자 자기 구성만 본다.
- MCW 안에 **Google 로그인은 넣지 않는다.** PC에 깔린 Google Drive 폴더를 그대로 쓴다.

목록은 이미 각자의 Drive(`<Drive>/_config/multi-cli-work/harness/`)에만 있다. Drive 계정이 다르고 폴더를 공유하지 않으면 서로 보이지 않으므로, 프로필 선택 화면을 따로 만들지 않는다. **Drive 폴더 하나가 사용자 한 명의 프로필이다.** 대신 이 구분이 깨지는 곳을 고친다.

| 코드에서 확인한 틈 | 생기는 일 |
|---|---|
| 앱 기본 목록(`resources/harness`)에 만든 사람의 값이 있다: git `user.name`, 한국어·모델·권한 설정, `AGENTS.md`, PowerShell 프로필, 개인 플러그인 | 다른 사용자가 "모두 선택"으로 적용하면 git 커밋 이름까지 바뀐다 |
| 올리기 설정(`userData/harness.json`)이 `{publish}`뿐이고 어느 Drive인지 모른다 | PC의 Drive 계정이나 위치가 바뀌면, 동의 없이 새 Drive에 `CLAUDE.md` 등이 올라간다 |
| 화면에 어느 Drive를 보는지 나오지 않는다 | 누구의 목록인지 확인할 수 없다 |

## 1. 앱 기본 목록을 누구나 쓸 수 있게

`src/main/harness/harness-service.ts`의 `sourceDefinition("builtin")`
- 패키지와 도구는 번들 목록에서 `profiles`에 `core`가 있는 것만 넣는다: git, gh, Node(nvm), ripgrep, Claude Code, Codex CLI.
- 플러그인·MCP·스킬은 빈 목록이고, 설정과 문서 파일은 넣지 않는다.
- 다른 PC의 목록과 같은 길로 `unpackDefinition`을 거쳐 `cacheDir/builtin`에 푼다. 설치 명령은 계속 번들에서만 온다.

`resources/harness`
- 개인 값이 든 `home/` 파일 6개(`agents/AGENTS.md`, `claude/CLAUDE.md`, `claude/settings.managed.json`, `codex/config.managed.toml`, `git/gitconfig.json`, `powershell/profile.ps1`)를 지운다. `managed-keys.json`은 남긴다.
- `manifest/plugins.json`, `mcp.json`, `skills.json`은 빈 목록으로 바꾼다. `packages.json`과 `tools.json`은 설치 명령의 출처이므로 그대로 둔다.
- 지우기 전에 이 파일을 읽는 코드와 테스트를 확인한다. `buildPcDefinition`이 번들을 진단 기준으로 쓰므로, 파일이 없어도 이 PC의 목록이 지금과 같게 나와야 한다.

**영향:** 내 새 PC에서도 기본 목록만으로는 내 설정이 깔리지 않는다. 쓰던 PC에서 올리기를 한 번 켜 두어야 한다.

## 2. 올리기 동의를 Drive에 묶기

- `definition-store.ts`: 하네스 폴더에 `_space.json`(`{ id: <UUID> }`)을 둔다. 이름에 `_`가 있어 `CROSS_PC_ID_PATTERN`에 걸리지 않으므로 PC 목록에 섞이지 않는다. 읽기와, 없을 때 만들기를 더한다. 이메일이나 계정 이름은 적지 않는다.
- `harness-service.ts`: 올리기를 켤 때 그 id를 `harness.json`에 `{ publish, spaceId }`로 저장한다.
- 자동으로 올릴 때 id가 다르거나 파일이 없으면 **쓰지 않고 멈춘다.** 파일을 새로 만들지도 않는다. 동기화가 늦은 경우일 수 있으므로 설정은 그대로 두고 다음 주기에 다시 확인한다.
- v1.88.0에서 켠 설정에는 `spaceId`가 없다. 이것도 멈춤으로 보고 한 번 다시 확인받는다.
- 끄면서 파일을 지울 때도 id가 같을 때만 지운다. 다른 Drive의 파일은 건드리지 않는다.

## 3. 화면 (`src/renderer/src/HarnessView.tsx`)

- `HarnessState`에 `location: string | null`(지금 쓰는 Drive 폴더)과 `publishPaused: boolean`을 더한다.
- 비교할 PC 옆에 Drive 위치를 보여 준다. 계정 이메일은 로그인 없이 확실히 알 수 없으므로 표시하지 않는다.
- 멈춘 상태면 "Drive가 바뀌어 올리기를 멈췄습니다"와 **내용 보고 다시 켜기**를 보여 준다. 누르면 기존 미리보기를 거친다.
- "앱 기본 목록" 옆에 "처음 쓰는 PC에 필요한 기본 도구"라고 적는다.

## 4. 문서

- `docs/local-data.md`: Drive 폴더가 사용자 구분이라는 것, `_space.json`, 멈추는 조건.
- `docs/installation.md`: 처음 쓰는 사람과 PC를 늘리는 사람의 순서를 나눠 적는다.
- **한계를 적는다:** 여러 사람이 같은 Google 계정을 쓰거나 이 폴더를 공유하면 구분되지 않는다. 서로의 목록이 보인다.

## 작업 방식

`main`에 직접 커밋하고, 커밋 전에 팀 보드를 확인한다. 푸시와 v1.89.0 릴리스는 사용자 확인을 받은 뒤 한다. 2차(qmd 서비스와 회사 PC 설치 차단)는 `docs/superpowers/plans/2026-12-27-harness-view.md`의 계획대로 그다음에 한다.

## 검증

- 단위(`harness-service.test.ts`, 임시 PC와 임시 Drive)
  - 기본 목록 비교에 git 이름, CLI 설정, 문서, 플러그인 step이 하나도 없다.
  - 번들을 비운 뒤에도 이 PC의 목록이 전과 같다(이 PC의 실제 목록도 전후로 비교하고, Drive에는 쓰지 않는다).
  - Drive를 다른 폴더로 바꾸면 그 폴더에 아무 파일도 생기지 않고 멈춤 상태가 된다. 다시 켜면 올라간다. 원래 Drive로 돌아오면 저절로 이어진다.
  - `spaceId`가 없는 옛 설정은 올리지 않는다.
- 화면(`HarnessView.test.tsx`): 위치 표시, 멈춤 안내, 다시 켜기 전 미리보기.
- E2E(`e2e/harness.spec.ts`): 기본 목록을 골라 설정 항목이 없는지 확인하고, 기존 시나리오를 유지한다.
- 전체: `npm test`(조각으로 나눠 동시에), `npm run typecheck`, `npm run build`, 전체 E2E.
- 공개 레포 점검: `resources/harness`에 사람 이름과 개인 설정이 남지 않았는지 검색한다.

## 하지 않는 것

- Google 로그인, 토큰 보관, Drive API 사용
- 한 Drive 안에서 사용자를 나누는 기능, 프로필 선택 화면
- 이미 Drive에 올라간 목록의 자동 이동이나 삭제
