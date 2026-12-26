---
name: jinmin-setup
description: >-
  이 PC의 Claude Code·Codex 개발환경(도구, 플러그인, MCP, 스킬, CLI 설정)을 다른 PC와 맞추는 방법을 안내한다.
  Multi CLI Work의 하네스 창을 열게 하고, 끝난 뒤 로그인을 돕는다. 트리거: "설치해줘", "셋업해줘",
  "개발환경 맞춰줘", "jinmin-setup", "새 PC 세팅", "뭐가 빠졌는지 봐줘".
---

# jinmin-setup

비교와 설치는 Multi CLI Work(MCW)의 하네스 창이 한다. **설정 파일을 직접 고치거나 설치 명령을 대신 돌리지 않는다.**
하네스 창은 바꿀 내용을 먼저 보여 주고, 고른 항목만 적용하며, 원본을 백업한다.

1. MCW가 없으면 https://github.com/rafaam11/multi-cli-work/releases/latest 에서 설치하게 한다.
2. 설정 › PC · 프로필 › **하네스 열기**를 누르게 한다. 명령 팔레트에서 "하네스 열기"를 찾아도 된다. 버튼이 없으면
   MCW가 옛 버전이니 업데이트하게 한다.
3. 비교할 PC를 고르게 한다. 목록에 없으면 그 PC의 하네스 창에서 **이 PC 목록을 Drive에 올리기**를 켜야 한다.
   새로 시작하는 경우는 **앱 기본 목록**을 고른다.
4. 항목 이름을 눌러 명령이나 파일 변경을 확인하고, 필요한 것만 골라 **적용**하게 한다.
5. 실패한 항목이 있으면 창의 "실행 기록"을 붙여 달라고 해서 원인을 찾는다. 토큰이 보이면 그대로 옮기지 않는다.

로그인은 PC마다 직접 한다.

| 대상 | 명령 |
|---|---|
| GitHub CLI | `gh auth login` |
| Claude Code | `claude` (처음 실행할 때 브라우저 로그인) |
| Codex CLI | `codex login` |
| 주소로 붙는 MCP | Claude Code는 `/mcp`, Codex는 `codex mcp login <이름>` |
| claude.ai 커넥터 | 웹 claude.ai → 설정 → 커넥터 |

새로 설치한 플러그인과 MCP는 새 세션부터 보인다고 알린다.
