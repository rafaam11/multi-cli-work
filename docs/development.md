# 개발

단일 Electron 프로젝트(electron-vite)다. 모든 명령은 저장소 루트에서 실행한다.

## 준비

Node.js 22.12 이상과 npm이 필요하다. `node-pty`는 네이티브 모듈이라 Electron 43.2.0의 ABI에 맞춰
**대상 플랫폼에서 직접** 빌드해야 한다 — 다른 OS에서 만든 `node_modules`를 옮겨 쓸 수 없다.

```bash
git clone https://github.com/rafaam11/multi-cli-work.git
cd multi-cli-work
npm ci
npm run dev
```

`npm ci`의 `postinstall`이 `electron-builder install-app-deps`를 돌려 네이티브 모듈을 맞춘다.
Electron 버전을 올린 뒤 PTY가 열리지 않으면 `npm run rebuild:native`로 다시 맞춘다.

Windows에서 이 재빌드가 `'GetCommitHash.bat' is not recognized`로 실패하고 `npm ci`가 종료 코드 1을
돌려줄 수 있다. `node-pty`가 싣고 오는 `prebuilds/win32-x64` 바이너리로 앱·테스트·E2E가 그대로
돌므로 무시해도 된다 — `node_modules`는 이미 다 설치된 상태다.

## 스크립트

| 스크립트 | 설명 |
|---|---|
| `npm run dev` | electron-vite 개발 모드(main/preload/renderer HMR + Electron 창) |
| `npm start` | `electron-vite preview` — 빌드된 번들을 그대로 띄운다 |
| `npm test` | vitest 유닛 테스트 |
| `npm run test:watch` | vitest watch 모드 |
| `npm run typecheck` | TypeScript 타입 검사(`tsconfig.node.json` + `tsconfig.web.json` 2패스) |
| `npm run build` | typecheck + 프로덕션 번들(`out/`) |
| `npm run test:e2e` | 빌드 후 Playwright로 **실제 ConPTY/Unix PTY 세션**을 Electron에서 구동 |
| `npm run test:e2e:smoke` | PR용 Windows 핵심 경로 smoke 묶음(`--grep @smoke`) |
| `npm run dist` / `npm run dist:win` | Windows NSIS 설치본 빌드 |
| `npm run dist:linux` / `npm run dist:linux:x64` | Linux x64 DEB·AppImage 빌드 |
| `npm run rebuild:native` | `node-pty`를 현재 Electron ABI로 재빌드 |
| `npm run icons:extract` | 파일 트리가 쓰는 Material Icon Theme 글리프를 `scripts/extract-file-icons.mjs`로 추출 |
| `postinstall` | `npm ci` 뒤 자동 실행 — `electron-builder install-app-deps` |

`icons:extract`의 결과물은 **저장소에 커밋된다**. 파일 트리 아이콘을 위해 런타임 의존성이
늘지 않도록, 아이콘 테마는 개발 시점에 글리프로 뽑아 두고 앱은 그것만 싣는다.

## 테스트

- **유닛** — vitest. 순수 모듈(레지스트리 검증, 레이아웃 계산, 상태 판정, 패인 컨텍스트 분해)과
  렌더러 컴포넌트를 `@testing-library/react` + jsdom으로 덮는다. 테스트는 대상 파일 옆에 둔다.
- **E2E** — Playwright가 패키징된 Electron을 띄우고 **실제 PTY 세션**을 굴린다. 모킹한 터미널이
  아니므로 ConPTY·Unix PTY의 실제 동작 차이가 여기서 잡힌다. Linux는 Xvfb 데스크톱이 필요하다.

개발 실행(`npm run dev`)과 E2E는 Drive에 쓰지도 읽지도 않는다. 다른 PC 이어 가기를 시험하려면
`MULTI_CLI_WORK_HANDOFF_DIR`을 임시 폴더로 준다. 값이 비어 있지 않으면 그 폴더가 `<Drive>\_config\multi-cli-work`
자리를 대신한다. 이어받기 E2E(`cross-pc-resume.spec.ts`)는 가짜 `claude.cmd`를 쓴다. 앱은 PATH에서 `.exe`를
`.cmd`보다 먼저 고르므로, 이 스펙은 실제 `claude`가 든 PATH 항목을 빼고 앱을 띄운다.

홈의 "PC에서 할 일"도 개발 실행에서는 Drive를 찾지 않는다. 시험하려면 우편함 폴더를
`MULTI_CLI_WORK_ASSISTANT_MAILBOX`로, 시스템 지도 노트 폴더를 `MULTI_CLI_WORK_SYSTEM_MAP`으로 준다. 우편함에는 [우편 넣기]를 누를 때 새 파일만 만들고, 지도 폴더는 읽기만 한다. 쓰기를 시험하려면 가짜 우편함에 `_릴레이 규칙.md`를 둔다.

## 버튼과 입력칸 모양

- 글자가 있는 버튼은 `.text-button`(작게 `compact`, 실행 `primary`, 위험 `danger`, 문장 속 `link`), 아이콘만 있으면
  `.icon-button`, 입력칸·드롭다운은 `.text-field`를 쓴다. 부모 선택자(`.어떤부모 button`)로 모양을 새로 만들지 않는다 —
  부모는 배치만 정한다. `button-contract.test.ts`가 클래스를 빠뜨린 버튼을 잡는다. 폰·원격 웹(`mobile/`)은 `base.css`를 따로 쓴다.

## Git Graph 창

- 메인 창과 따로 뜨는 BrowserWindow다. 진입은 `src/renderer/git-graph.html` → `src/renderer/src/git-graph/main.tsx`, preload는
  `src/preload/git-graph.ts`(`window.gitGraph`만 내놓는다), main 쪽은 `src/main/git-graph/`에 있다.
- 창 하나가 저장소 하나다. 열쇠는 `git rev-parse --git-common-dir`의 실제 경로라 하위 폴더·worktree도 같은 창으로 모인다.
  창은 `graph-window:*` 채널만 쓰고 경로를 넘기지 않는다 — main이 요청을 보낸 창(sender)으로 저장소를 찾는다.
- 기록을 바꾸는 작업은 화면이 본 HEAD를 함께 보내고, 실행 직전에 다르면 거절한다. 같은 저장소의 다른 git 작업과는 `withRepoLock`으로 줄을 선다.
- 레인 배치는 `src/shared/git-graph-layout.ts`의 순수 함수다. git을 부르는 테스트는 `src/main/git-graph/test-repo.ts`로 임시 저장소를
  만들고, e2e는 `e2e/git-graph.spec.ts`다.
- VS Code의 Git Graph 확장은 화면과 동작만 참고했다. 그 확장의 라이선스는 파생물 배포를 막으므로 코드를 가져오지 않는다.

## CI

| 트리거 | 실행 |
|---|---|
| PR | `verify`(ubuntu-22.04: test·typecheck·build) + `windows-smoke`(windows-2022: `test:e2e:smoke`) |
| `main` push | `verify` + `full-electron-e2e`(windows-2022·ubuntu-22.04 매트릭스, 전체 `test:e2e`) |
| `v*` 태그 | 아래 릴리스 절차 |

CI는 Node.js 22.12.0으로 고정하고, E2E 잡은 Claude 상태 훅에 필요한 Python 3.11을 함께 설치한다.

## 릴리스

`v*` 태그를 푸시하면:

1. `verify-version` — 태그 이름과 `package.json` 버전이 어긋나면 여기서 멈춘다
2. `android`(ubuntu-22.04) — `android/`의 단위 테스트 → 서명된 `assembleRelease`(Secrets
   `ANDROID_KEYSTORE_B64`·`ANDROID_KEYSTORE_PASSWORD`·`ANDROID_KEY_ALIAS`·`ANDROID_KEY_PASSWORD`) →
   인증서 지문 확인 → `scripts/prepare-mobile-shell.mjs`로 `build/mobile` 준비 → 아티팩트 업로드
3. `windows`(windows-2022) / `linux`(ubuntu-22.04) — 각자 `npm test` → 전체 `npm run test:e2e` →
   `build/mobile`을 받아 `electron-builder` 패키징(셸 APK 동봉) → 아티팩트 업로드
4. 마지막 잡이 모든 아티팩트(모바일 APK 포함)를 모아 **하나의 draft 릴리스**에 올린다

릴리스 노트는 `docs/release/<버전>.md`에 남긴다.

## 요구사항

Windows 10 1809 이상 또는 Ubuntu 22.04 x64. macOS, Ubuntu 20.04 이하, 기타 CPU 아키텍처,
headless 환경은 현재 공식 범위가 아니다.

## 하네스 엔진

`src/main/harness/`는 PC마다 깔린 플러그인·MCP·스킬·도구·설정을 비교하고 맞춘다.

- `pc-definition.ts`가 이 PC의 목록을 매번 처음부터 만들고, `definition-store.ts`가 Drive에서 읽고 쓰고 검증하며,
  `harness-service.ts`가 비교와 적용을 맡는다. 화면은 `HarnessView.tsx`다.
- 렌더러는 PC id, 비교 지문, step id만 보낸다. 명령과 쓸 내용은 main이 다시 계산하고, 지문이 달라졌으면 거절한다.
- 도구·패키지의 설치 명령은 `resources/harness/manifest/`에만 둔다. Drive에서 받은 파일로는 id만 고른다.
- `resources/harness/`에는 설치 명령과 관리 키 이름만 둔다. 사람마다 다른 설정 값은 넣지 않는다. 앱 기본 목록은 여기서
  `profiles`에 `core`가 있는 패키지와 도구다.
- 관리 키(`resources/harness/home/managed-keys.json`)와 같은 제목의 섹션 밖은 바꾸지 않는다. 항목을 지우지도 않는다.
- 테스트와 E2E는 `HM_HOME`·`HM_CLAUDE_HOME`·`HM_CODEX_HOME`·`MULTI_CLI_WORK_HANDOFF_DIR`로 실제 홈과 Drive에서 떼어 놓는다.
  하네스 창을 여는 E2E는 `MULTI_CLI_WORK_QMD_DIR`도 임시 폴더로 준다. 없으면 이 PC의 실제 qmd를 읽는다.

## 외부 통신

앱은 사용자가 요청한 GitHub PR 조회·댓글, `git fetch`/`pull`/`push`, GitHub 링크 열기와
자동 업데이트 확인·다운로드를 위해서만 네트워크를 사용한다. Linear API 키를 넣었다면 세션 시작 브리프와
홈 흐름 보기가 `api.linear.app`에서 PRJ별 열린 이슈를 읽는다(같은 PRJ는 5분 캐시, 흐름 보기는 열려 있는 동안만).
구독 사용량 게이지를 켜 두면 `api.anthropic.com`에 사용량을 묻는다. Duet 커밋 수신(설정 › 일반, 기본 켜짐)은
앱이 켜져 있는 동안 업무 프로젝트·등록 폴더 레포에 정해진 간격(기본 5분)마다 `git fetch`만 한다 —
merge·pull은 하지 않고, 클라우드 동기화 폴더와 최신화 제외 경로는 건너뛴다. 패인 머리줄의 최신 dev·main 받기는
누를 때만 그 레포에 `git fetch --prune` 한 번을 보낸다. 하네스 창에서 고른 항목을 적용할 때는 그 설치 명령(winget·scoop·npm·`claude`·`codex` 등)이 네트워크를 쓴다. 그 밖의 통신은 없다.
PR Files의 비공개 line note는 GitHub에 게시하지 않고 로컬 registry에서 현재 review PTY로만
전달한다. GitHub 인증 정보는 앱이 저장하지 않으며 시스템 `git`과 `gh` CLI가 관리한다.

## PR 리뷰 세션 보안

PR 리뷰 세션은 일반 Claude Code/Codex 세션과 동일하게 승인 및 샌드박스 우회 옵션으로 실행되며,
저장소에 문서화된 테스트를 자동 실행하도록 지시한다. 이 설정은 **신뢰할 수 없는 PR 코드를 격리
없이 실행할 수 있으므로** 격리된 개발 환경에서만 쓰는 것을 권장한다. 앱은 GitHub 토큰이나
PR 본문·코멘트를 저장하지 않으며 인증은 `gh` CLI가 관리한다.

## 마켓플레이스와 mod

레포 루트의 `.claude-plugin/marketplace.json`이 Claude Code 마켓플레이스 `jinmin`이다. mod는 `mods/`, 스킬 플러그인은 `plugins/`에 있다. harness-manager에서 옮겨 왔으며(2026-12-11, 히스토리 없이 복사), 계획은 `docs/superpowers/plans/2026-12-11-harness-manager-absorption.md`에 있다. `build-skills`, `doc3d-html`, `dev-workflow`, `writing-style`은 DtAgentSkills에서 옮겨 왔다(2026-12-22, 히스토리 없이 복사). 플러그인별 요건과 호출 문구는 [plugins/README.md](../plugins/README.md)에 있다.

- 앱 빌드와 상관없다. tsconfig는 `src/`만, electron-builder는 `out/**`만 본다. vitest도 `mods/**`, `plugins/**`를 제외한다. mod 테스트는 `claude plugin test mods/<mod>`로 돌린다.
- `mods/*/.claude-plugin/plugin.json`에는 version이 있다. **mod를 고칠 때마다 version을 올린다.** GitHub 소스에서 version이 그대로면 `claude plugin update`가 업데이트를 건너뛴다. `plugins/*`(스킬 플러그인)에는 version을 두지 않는다.
- 마켓플레이스 이름 `jinmin`과 플러그인 ID(`guard@jinmin` 등)는 바꾸지 않는다. 같은 이름의 마켓플레이스는 하나만 둘 수 있으므로, 소스를 바꿀 때는 `claude plugin marketplace remove jinmin` 뒤에 `add`한다.
- 소스는 PC마다 고른다. 개발 PC는 이 레포 폴더(directory 소스, 고친 뒤 `/reload-plugins`로 바로 반영), 그 밖의 PC는 GitHub 소스 `rafaam11/multi-cli-work`를 쓴다.
- Codex도 같은 마켓플레이스를 읽는다. Claude 전용 `hooks.json`의 `modules`는 Codex에서 실행되지 않는다. Codex용은 `mods/jinmin-codex`(선택 설치, hook 신뢰 필요)다.
- 검증 기준선: `claude plugin validate .`와 mod별 validate가 모두 통과하고, `claude plugin test` 합계가 112개(jinmin-hud 47, mcw-chips 53, guard 7, codex-watch 3, mcw-companion 2)다.
