# HM 흡수 기준선 (P0, 2026-12-11)

`2026-12-11-harness-manager-absorption.md`의 P0 기준선이다. 이후 단계는 이 수치와 같아야 한다.

이 레포는 public이다. 개인 경로, 회사 스킬 이름, 개인 플러그인 목록이 든 CLI 원본 출력은 커밋하지 않는다. 원본은 측정한 PC의 `~/.harness-manager/absorption-baseline/2026-12-11/`(`doctor.json`, `install.json`, `components-list.json`)에 있다. P3의 출력 비교는 같은 PC의 이 원본과 한다.

## 측정 기준
- HM `dev` `801149b`(v5.3.0 이후 커밋 포함)
- Claude Code 플러그인 CLI, Windows 11

## HM 단위 테스트
- `npm test`: 테스트 파일 78개, 테스트 454개 통과
- `npm run build`: 성공

## 마켓플레이스와 mod
- `claude plugin validate .`: 통과, 경고 1개(`jinmin-skills`에 version 없음. 스킬 플러그인에는 version을 두지 않는다는 규약에 따른 것이다)
- mod별 validate: 6개 모두 통과. codex-watch와 jinmin-hud는 경고가 있다.
- `claude plugin test`: 합계 112개, 실패 0

| mod | 테스트 |
|---|---|
| jinmin-hud | 47 |
| mcw-chips | 53 |
| guard | 7 |
| codex-watch | 3 |
| mcw-companion | 2 |
| jinmin-codex | 해당 없음(`scripts/mod.test.mjs`는 별도 스크립트) |

## CLI 출력 요약(측정 PC)

| 명령 | 결과 |
|---|---|
| `hm doctor --json` | 카드 8개, 검사 76개. ok 5개(툴체인, Codex, 스킬, cua-driver, dotfiles), warn 1개(Claude Code: drift 1), fail 2개(플러그인: missing 5·drift 1, MCP: missing 1) |
| `hm install --json` | step 45개. ok 38, missing 6, drift 1 |
| `hm components list --json` | 구성요소 85개. skill 38, plugin 19, environment 18, mod 5, instruction 3, mcp 2 |

doctor의 fail과 warn은 이 PC의 현재 상태다. 이관이 망가뜨린 것이 아니다. 비교할 때는 같은 PC에서 상태가 같은지만 본다.
