# Third-party notices

## 비서 로고

- `src/renderer/src/assets/assistants/`의 그림은 피클, Meta Muse, Claude Duet, ChatGPT의 공식 앱 아이콘과 마크다. 홈의 비서 보기와 지도 보기에서 각 서비스를 가리키는 데만 쓴다. 이 저장소의 라이선스가 적용되지 않으며, 이름과 상표는 각 회사에 있다. 이 앱은 해당 회사와 제휴하거나 보증받지 않았다.

## CLI 로고

- `src/renderer/src/brand-icons.tsx`의 `AntigravityIcon`은 [Google Antigravity 보도 자료](https://antigravity.google/press/)의 단색 아이콘(`antigravity-icon__one-color.svg`)이다. Antigravity CLI 세션을 가리키는 데만 쓴다. 이 저장소의 라이선스가 적용되지 않으며, 이름과 상표는 Google에 있다. 이 앱은 Google과 제휴하거나 보증받지 않았다.

## CLI 설정 카탈로그

- `src/shared/harness/cli-settings/catalog/codex.json`은 [OpenAI Codex 공식 설정 스키마](https://developers.openai.com/codex/config-schema.json)의 스냅샷이다. OpenAI 및 Codex 기여자, Apache-2.0. [라이선스 사본](docs/licenses/openai-codex.txt)을 포함한다.
- `claude.json`은 [SchemaStore의 Claude Code 설정 스키마](https://github.com/SchemaStore/schemastore/blob/master/src/schemas/json/claude-code-settings.json)다. SchemaStore 기여자, Apache-2.0. [라이선스 사본](docs/licenses/schemastore.txt)을 포함한다. JSON 들여쓰기만 정규화했다.
- `claude-index.json`은 [Claude Code 공식 설정 참조](https://code.claude.com/docs/en/settings-reference)의 키·형식·범위·기본값 메타데이터를 추출했다. 스키마가 다루지 않는 항목도 표시하며 원문 링크로 안내한다. 전체 문서는 포함하지 않는다.
- 카탈로그 출처와 생성 절차는 [SOURCES.md](src/shared/harness/cli-settings/catalog/SOURCES.md)를 따른다. 공급자 이름·상표는 해당 소유자에게 있다.

## doc3d-html 플러그인

플러그인은 폴더째 설치되므로 라이선스 사본을 플러그인 안에 둔다. 앱 설치본에는 들어가지 않는다.

- `plugins/doc3d-html/skills/doc3d-html/core/3d/`의 `three-r128.min.js`, `GLTFLoader.js`, `post-r128.js`는 [three.js r128](https://github.com/mrdoob/three.js/tree/r128)과 그 예제 코드다. three.js authors, MIT. [라이선스 사본](plugins/doc3d-html/licenses/three.txt)을 포함한다.
- `plugins/doc3d-html/skills/doc3d-html/core/fonts/PretendardVariable.woff2`는 [Pretendard](https://github.com/orioncactus/pretendard) 글꼴이다. Kil Hyung-jin 및 원본 글꼴 저작자, SIL Open Font License 1.1. [라이선스 사본](plugins/doc3d-html/licenses/pretendard.txt)을 포함한다.
