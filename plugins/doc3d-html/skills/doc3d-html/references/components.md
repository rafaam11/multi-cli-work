# 컴포넌트 카탈로그

모든 클래스는 `core/tokens.css`(공통), `core/deck.css`(덱), `core/doc.css`(스크롤형)에 있다.
색은 CSS 변수로만 쓴다:
- `--deep-navy`, `--primary-blue`, `--accent-cyan`
- `--ok`, `--warn`, `--bad`
- `--n200`~`--n700`(회색 단계), `--off-white`, `--soft-blue-gray`

## 1. 뼈대

### 덱 (slides · review)
```html
<div class="stage"><div class="deck" id="deck" data-runner="[아래 띠 문구]">
  <section class="slide s-cover" data-sid="cover"> … </section>
  <section class="slide" data-sid="problem">
    <div class="slide-header">
      <div><div class="chapter-tag"><span class="num"></span>PROBLEM</div>
        <h2 class="slide-title">결론형 제목 <span class="accent">강조어</span></h2></div>
      <div class="slide-subtitle">[한 줄 요약]</div>
    </div>
    … 본문 …
  </section>
  <section class="slide s-closing" data-sid="closing"> … </section>
  <section class="slide apx" data-sid="apx-x"> … </section>   <!-- 부록: 번호 A1… -->
</div></div>
```
- 쪽 번호, `.chapter-tag .num`(장 번호), 진행 막대는 자동이다.
- 목차 카드 `.toc > .toc-card(style="--c:var(--bad)")`
  - 구성: `.toc-part`, `.toc-name`, `.toc-q`, `ol > li[data-goto="sid"]`, `.toc-out`
  - `li`의 `<i></i>`에 쪽 번호가 자동으로 채워진다.
  - 부록 링크는 `.toc-foot span[data-goto]`.
- 표지 구성:
  - `.cover-left`: `.cover-eyebrow`, `h1.cover-title`, `.cover-sub`, `.cover-desc`, `.cover-meta`
  - `.cover-right`: `.view3d`
- 마무리 `.s-closing`: `.closing-eyebrow`, `.closing-title`, `.closing-cards > .closing-card`(`.c-label`, `.c-title`, `.c-desc`).

### 스크롤형 (guide · design)
```html
<body class="doc">
<section class="doc-hero">
  <div class="hero-text"><div class="eyebrow">INSTALL GUIDE</div><h1>[제품] <span class="accent">설치</span></h1>
    <p class="lead">[한두 문장]</p>
    <div class="meta"><div><span class="label">버전</span><span class="value">[1.0]</span></div></div></div>
  <div class="hero-3d"><div class="view3d" data-scene="hero"><div class="fb"><img src="media/3d/hero.webp" alt=""></div></div></div>
</section>
<div class="doc-wrap">
  <nav class="doc-toc" data-title="목차"></nav>          <!-- 자동 -->
  <main class="doc-main">
    <section class="doc-sec" id="install" data-toc="설치">
      <header><div><div class="chapter-tag"><span class="num"></span>INSTALL</div><h2>제목 <span class="accent">강조</span></h2></div>
        <div class="sum">[오른쪽 한 줄 요약]</div></header>
      … 본문 …
    </section>
    <div class="doc-foot">[문서명 · 버전 · 날짜]</div>
  </main>
</div>
```
- 섹션 안에 `h3[id]`를 두면 목차에 하위 항목으로 들어간다.

## 2. 레이아웃

| 클래스 | 용도 |
|---|---|
| `.row.r-31` | 3:1 두 칸. 주로 그림 + 설명 패널 |
| `.row.r-fig` | 그림 + 옆 내용. 스크롤형에서 그림 높이 440px |
| `.row.r-111` | 세 칸 균등 |
| `.col` | 세로 쌓기(gap 포함) |
| `.stack2` | 두 패널 세로 |
| `.fig` / `.fig.tall` / `.fig.short` | 스크롤형 단독 그림 높이 440 / 560 / 340 |

좁은 화면(1100px 이하)에서는 모든 `.row`가 한 칸으로 접힌다.

## 3. 그림 타일

```html
<figure class="m v3 fig">
  <div class="view3d" data-scene="flow">
    <div class="fb"><img src="media/3d/flow.webp" alt=""></div>   <!-- 폴백: render3d.mjs가 채움 -->
    <div class="readout"></div>                                    <!-- 단계 설명(선택) -->
    <div class="hint">드래그 회전 · 휠 확대</div>
  </div>
  <figcaption><span class="t d3">3D</span><b>[그림 제목]</b><i>[읽는 법 한 줄]</i></figcaption>
</figure>
```
- 덱에서는 `figure` 대신 `div.m.v3`도 된다.
- 오른쪽 아래 조작 버튼(재생·초기화·확대)은 deck3d가 붙인다.
- 사진·영상: `<figure class="m"><img src="media/x.png"><figcaption>…</figcaption></figure>`
  - `.m.contain`: 잘림 없이 표시
  - `.m[data-zoom]`: 눌러서 확대
- 단계 카드 안 스크린샷: `<img class="shot" src="media/step1.png">`

### 2D SVG 타일

core CSS에는 아직 없으므로 문서의 `<style>`에 넣는다.
```css
.m.svg { background: #fff; border: 1px solid var(--n200); }
.doc-sec .r-fig > .m.svg { height: auto; }          /* 440px 고정 해제 */
.m.svg svg { display: block; width: 100%; height: auto; padding: 14px; }
.doc-hero .hero-3d { align-items: center; justify-content: center; padding: 28px; background: var(--off-white); }
.k-box { fill: #fff; stroke: var(--n300); stroke-width: 1.5; }
.t-h { font-size: 15px; font-weight: 800; fill: var(--deep-navy); }
.t-s { font-size: 12px; font-weight: 500; fill: var(--n500); }
```
```html
<figure class="m svg">
  <svg viewBox="0 0 560 330" role="img" aria-label="[그림 설명]">
    <rect class="k-box" x="20" y="20" width="200" height="80" rx="10"/>
    <text class="t-h" x="40" y="56">[이름]</text><text class="t-s" x="40" y="76">[보조]</text>
  </svg>
  <figcaption><span class="t">2D</span><b>[그림 제목]</b><i>[읽는 법 한 줄]</i></figcaption>
</figure>
```
- 색은 CSS 클래스로 준다. `fill="var(--ok)"` 같은 속성값에서는 `var()`가 안 될 수 있다.
- 글자는 `font-family: inherit`(Pretendard). 고정폭이 필요한 경로·로그만 `Consolas, monospace`.
- viewBox 폭은 560 안팎으로 잡고 내용에 맞춰 높이를 줄인다. 빈 공간이 남으면 좌표를 당긴다.
- 표지는 `.hero-3d` 안에 `.view3d` 대신 `<svg>`를 바로 넣는다.
- 예시: 설치 안내서의 구성도, 폴더 트리, 설정 화면 개략도, 연결 점검 결과.

## 4. 단계 선택기 (3D와 연결)

같은 `section` 안에 두면 `DocKit.scene`이 자동으로 연결한다.
```html
<div class="stepsel" style="--n:3">
  <button data-st="0"><i>1</i>[수집]<span>[보조 문구]</span></button>
  <button data-st="1"><i>2</i>[처리]</button>
  <button data-st="2"><i>3</i>[저장]</button>
  <button data-st="auto" class="auto">자동 재생</button>   <!-- 선택: 6.5초마다 넘김 -->
</div>
<div class="stepdoc">                                       <!-- 선택: 단계별 설명 전환 -->
  <div data-doc="0"><div class="msg">[요지]</div><ul class="bl"><li>[근거]</li></ul></div>
  <div data-doc="1">…</div><div data-doc="2">…</div>
</div>
```
- 스크롤형에서는 단계 카드도 선택기가 된다: `ol.steps > li[data-st="0"]`. 누르면 그림이 그 단계를 강조한다.
- 번호 `data-st`는 0부터 시작한다. scene의 `stages` 배열 순서와 맞춘다.

## 5. 카드 · 목록

| 클래스 | 마크업 요지 | 용도 |
|---|---|---|
| `.panel` | `.panel-title` + 내용 | 흰 카드 |
| `.badge` (`.sim` `.real` `.cpt` `.off`) | `<span class="badge">3</span>` | 개수, 추정·실측·완료·중단 표시 |
| `.bl` | `ul.bl > li`(`strong`, `.sub`, `li.warn`) | 점 목록. warn은 주황 점 |
| `.chips.c3`, `.c4`, `.c2` | `.chip(.key) > .label .value(.unit) .desc` | 핵심 수치 |
| `.big` / `.big.bad` | `.n`(`small`), `.l` | 큰 숫자 하나(판정 요약) |
| `.msg` | `<div class="msg">요지</div>` | 진한 띠 한 줄 결론 |
| `.note` | 회색 보충 문단 | |
| `.src` | `<div class="src"><b>출처</b> …</div>` | 출처 |
| `.pill`, `.st.ok/.part/.no` | 상태 알약 | 확정·진행·미정 |
| `.kv` | `dl.kv > dt + dd` | 이름–값 목록 |

## 6. 표

| 클래스 | 용도 |
|---|---|
| `table.tbl` | 일반 표. `td.num`: 오른쪽 정렬 숫자 |
| `table.tbl.grade` | 판정 표. `<span class="gd ok"></span>충족` — `.gd`는 빈 점이다(ok·warn·stop). 글자는 바깥에 쓴다 |
| `table.vs` | 두 안 비교. `th.a`(빨강), `th.b`(초록·채택) |

## 7. 단계 · 경과 · 리스크 (덱 위주)

| 클래스 | 마크업 요지 |
|---|---|
| `.steps7` | `.s7 > b + span` 가로 화살표 단계(최대 7) |
| `.prob5` (`--n`) | `.pb5 > b + span + em` 문제 카드, em은 영향 |
| `.ph6` (`--n`) | `.p6(.now/.next) > .py + b + .st + ul.bl` 일정 단계 |
| `.risk` | `.rk(.done/.prog/.open) > h4(+ .st) + ul.bl` 리스크·결정 카드 |
| `.flow` | `.box(.on) > h4 + p`, 사이에 `.arr` 흐름 박스 |

## 8. 스크롤형 전용

| 클래스 | 마크업 요지 | 용도 |
|---|---|---|
| `ol.steps` | `li > b + span`, 번호 자동 | 따라 하는 단계 |
| `.callout.info/.tip/.warn/.bad` | `<div class="callout warn"><span><b>제목</b> — 내용</span></div>` | 안내·팁·주의·위험 |
| `ul.check` | `li(.ok) > span > b + 설명` | 확인 체크리스트(2열 자동) |
| `.faq` | `details > summary + div` | 문제 해결 문답(인쇄 시 펼침) |
| `.path` | `<span class="path">C:\제품\bin</span>` | 경로·파일 이름 |
| `pre.code` | 어두운 코드 블록 | 명령·예시 메시지 |
