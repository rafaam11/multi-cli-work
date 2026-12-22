# 스킬 플러그인

마켓플레이스 `jinmin`으로 배포하는 스킬 플러그인이다. Claude Code와 Codex CLI가 같은 `skills/`를 쓴다.
스킬은 자연어로 요청하면 각 `description`의 트리거 문구에 맞춰 호출된다.

| 플러그인 | 스킬 | 용도 |
| --- | --- | --- |
| `jinmin-skills` | `agents-md-sync`, `handoff-to-codex`, `ship-release` | 개인 범용 스킬 |
| [`build-skills`](#build-skills) | `build-slicer-custom-app` | Slicer Custom App 구성·빌드·패키징·실행 검증 |
| [`doc3d-html`](#doc3d-html) | `doc3d-html` | 3D·2D 그림 중심 단일 HTML 문서 |
| [`dev-workflow`](#dev-workflow) | `reviewing-pr-merge-safety`, `finish-work` | PR 병합 안전성 검토, 작업 마무리 |
| [`writing-style`](#writing-style) | `ko-copy-polish` | 한국어 문구의 AI 글투 제거 |

## 설치

Claude Code:

```
claude plugin marketplace add rafaam11/multi-cli-work
claude plugin install <플러그인>@jinmin
```

Codex CLI:

```
codex plugin marketplace add rafaam11/multi-cli-work --ref main
codex plugin add <플러그인>@jinmin
```

설치한 뒤 새 세션을 시작한다.

## build-skills

Slicer 기반 앱의 CMake superbuild를 구성·빌드하고 결과물과 실행을 검증한다. PACKAGE(NSIS) 진단도 다룬다.

- 호출 예: "현재 Slicer Custom App을 Release ALL_BUILD로 빌드해줘"
- 필요한 것: 프로젝트에 맞는 CMake·컴파일러·Qt. PACKAGE는 NSIS가 필요하다.
- Codex용 루트 `plugin.json`과 Claude용 `.claude-plugin/plugin.json`을 함께 유지한다.
- 특정 제품의 경로·버전 기록은 여기 넣지 않는다. 사용자나 저장소 지침이 프로필 파일 경로를 알려주면 스킬이 그 파일을 읽는다.

## doc3d-html

문서 성격에 맞는 템플릿(`slides`, `review`, `guide`, `design`)을 채워 외부 요청이 없는 단일 HTML로 조립한다.

- 호출 예: "발표자료 만들어줘", "검토 결과 보고서", "설치 안내서", "설계 문서"
- 조립(`tools/assemble.py`): Python 3.
- 3D 폴백 캡처(`tools/render3d.mjs`): Node 18 이상, 로컬 Chrome, puppeteer-core. puppeteer-core는 한 번만 설치한다.
  ```
  npm install --prefix "%LOCALAPPDATA%\doc3d-html" puppeteer-core
  ```
- Chrome이 없으면 캡처를 건너뛴다. 이때 WebGL이 없는 환경과 인쇄에서는 3D 자리가 빈다.
- 결과 파일의 기본 크기는 약 3.6MB다(three.js와 글꼴 포함).

## dev-workflow

- `reviewing-pr-merge-safety`: 기준·형제 PR과의 충돌을 시뮬레이션하고, 입력부터 결과까지의 연결과 실패 전달 경로를 검토한다. 실제 merge·rebase·코드 수정은 하지 않는다.
  - 필요한 것: `merge-tree --write-tree`를 지원하는 Git, `gh`, 저장소의 빌드·테스트 도구.
- `finish-work`: 변경 범위를 확인·검증한 뒤 요청받은 범위까지만 커밋·푸시·이슈 정리를 한다. 버전 범프·태그·릴리스는 `ship-release`가 맡는다.

## writing-style

발표자료·보고서·HTML 덱의 한국어 문구를 개조식으로 다듬는다.

- 호출 예: "AI 같은 문구 다듬어", "문체 교정", "개조식으로"
- 교정 강도를 먼저 묻고, 교정안 표를 승인받은 뒤에 반영한다. 숫자·고유명사·인용·불확실성 표기는 바꾸지 않는다.

## 수정 규칙

- `plugin.json`에 `version`을 넣지 않는다. 생략해야 커밋 SHA가 버전이 되어 수정이 전달된다. `claude plugin validate`의 "No version specified" 경고는 정상이다.
- 이 저장소는 공개다. 회사·제품·과제 이름, 개인 경로, 사내 문서 ID를 넣지 않는다.
- 플러그인을 추가하면 `.claude-plugin/marketplace.json`과 이 문서를 함께 고친다.
