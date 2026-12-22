# 3D 그림 API

구성:
- `core/3d/deck3d.js` (`window.Deck3D`): 렌더러·조작·라벨·폴백을 맡는다.
- `core/3d/doc-kit.js` (`window.DocKit`): 그 위에 데이터만으로 그림을 만든다.
- three.js r128을 쓴다. 단위는 cm 정도, y가 위, 바닥은 y=0이다.

## 1. 연결 방식

```html
<div class="view3d" data-scene="install"> … </div>          <!-- HTML: 타일 -->
<script> DocKit.scene('install', { type: 'pipeline', … }); </script>   <!-- 파일 끝: 데이터 -->
```
- 이름이 같은 타일이 여럿이면 각각 따로 그린다.
- 타일은 자기 `section`이 `active`일 때만 켜지고, 벗어나면 0.9초 뒤 해제된다.
  - 덱: 현재 슬라이드가 active다.
  - 스크롤형: 화면 근처 섹션이 active다.
- WebGL이 없으면 `.fb` 그림이 그대로 보인다.
- 라벨(`.lb`)은 HTML 요소다. 매 프레임 3D 위치를 따라가고, 겹치면 우선순위가 낮은 것이 숨는다.

## 2. 공통 필드

| 필드 | 기본 | 설명 |
|---|---|---|
| `type` | 필수 | `pipeline` `stack` `network` `bars` `board` `tree` `hero` |
| `stages` | 유형별 기본 | `[{focus: [번호 또는 id …], text, yaw, pitch}]`. 단계마다 강조할 요소와 설명 |
| `auto` | false | 선택기가 없어도 단계를 자동으로 넘긴다 |
| `dwell` | 6500 | 자동 넘김 간격(ms) |
| `readout` | — | 단계가 없을 때 `.readout`에 띄울 고정 문구 |
| `panel` | false | 왼쪽 위에 요소 켜기/끄기 패널과 시점 초기화 버튼 |
| `yaw`, `pitch` | 유형별 | 처음 시점(라디안). yaw는 수평 회전, pitch는 내려다보는 각도 |
| `fill` | 0.9 | 내용이 타일을 채우는 비율 |
| `headroom` | 10 | 라벨 자리로 위쪽에 더 두는 여유 |
| `autoYaw` | 0.12 | 천천히 도는 속도. 0이면 정지 |
| `fov`, `exposure` | 30, 1.05 | 카메라 화각, 밝기 |
| `stageless` | false | 기본 단계(요소마다 한 단계)를 끈다 |

단계 동작:
- 같은 `section`에 `.stepsel button[data-st]` 또는 `.steps > li[data-st]`가 있을 때만 켜진다. `auto: true`면 선택기 없이도 켜진다.
- 강조되지 않은 요소는 흐려지고(22%), 강조된 요소는 조금 들리거나 앞으로 나온다.
- `.stepdoc [data-doc]`는 같은 번호의 설명만 보이게 된다.
- `.readout`에는 `text`가 뜬다.
- 단계에 `yaw`/`pitch`를 주면 그 시점으로 카메라가 움직인다.

색 이름:
- `navy` `blue` `cyan` `orange` `ok`(=`green`) `warn` `bad`(=`red`) `purple` `steel` `soft` `white` `dark` `folder`
- 또는 `'#1e5aa8'`, `0x1e5aa8`.
- 라벨 테두리색은 요소 색을 따라간다.

`kind`(소품 모양): `pc` `server` `db` `camera` `user` `doc` `folder` `device` `cloud`. 생략하면 둥근 상자다.

라벨 문자열에는 HTML을 쓸 수 있다. `sub`는 라벨 아래 작은 글씨가 된다.

## 3. 유형별 필드

### pipeline — 순서 있는 단계(설치 절차, 처리 흐름, 원인→결과)
```js
DocKit.scene('install', {
  type: 'pipeline',
  steps: [
    { label: '다운로드', sub: 'setup.exe', kind: 'doc', color: 'cyan', text: '단계 설명(선택)' },
    { label: '설치', sub: '마법사', kind: 'pc', color: 'blue' },
    { label: '설정', kind: 'device', color: 'orange' },
    { label: '확인', kind: 'user', color: 'ok' }
  ],
  spacing: 50,          // 단계 간격
  packet: 'cyan'        // 흐르는 공 색
});
```
- 기본 단계는 요소마다 하나다(`text`가 없으면 "label — sub").
- 단계 수는 3~6개가 알맞다.

### stack — 계층 구조(소프트웨어 층, 프로토콜 스택)
```js
{ type: 'stack', layers: [{ label: 'UI', sub: 'Qt', color: 'cyan' }, …],   // 위 → 아래 순서
  width: 90, depth: 50, gap: 6, flow: true /* 층 사이 오르내리는 공 */ }
```
- 강조된 층은 앞으로 빠져나온다.

### network — 장비·서버·사람 연결도(연동 구성, 데이터 흐름)
```js
{ type: 'network',
  nodes: [{ id: 'cam', label: '카메라', sub: 'USB3', kind: 'camera', color: 'cyan', pos: [-70, 0] }, …],   // pos = [x, z]
  links: [['cam', 'pc', { label: '60 Hz', both: false, color: 'steel', packet: 'cyan', speed: 0.35, id: 'cam-pc' }], ['pc', 'srv']],
  stages: [{ focus: ['cam', 'pc'], text: '1. 수집' }] }
```
- `pos`를 생략하면 원형으로 배치한다.
- 단계 `focus`에 노드 id를 주면 두 끝이 모두 강조된 링크만 공이 흐른다. 링크 id(기본 `'a-b'`)를 직접 넣어도 된다.
- 노드 간격은 50 이상이 좋다. 라벨이 겹치면 `pos`를 벌린다.

### bars — 수치 비교(측정값, 대안별 성능)
```js
{ type: 'bars', unit: ' ms',
  items: [{ label: '현행', value: 140, color: 'steel', display: '140 ms(선택)' }, …],
  target: { value: 100, label: '목표 100 ms' },   // 빨간 기준선(선택)
  max: 160, height: 60, spacing: 24 }
```
- 막대는 켜질 때 자라는 애니메이션이 있다. 폴백 캡처에서는 다 자란 모습으로 찍힌다.
- 막대는 6개 이하로 둔다.

### board — 항목별 상태판(점검 결과, 준비 상태)
```js
{ type: 'board', cols: 3,
  items: [{ label: '정확도', status: 'ok' }, { label: '응답', status: 'warn', sub: '140 ms' }, …] }
```
- `status`는 `ok`(완료), `warn`(주의), `bad`(미흡), `todo`(대기), `na`(해당 없음)이다.
- `sub`를 생략하면 상태 글자가 들어간다.
- warn과 bad 램프는 깜빡인다.

### tree — 폴더·구성 트리(설치 폴더, 산출물 구조, 검토 범위)
```js
{ type: 'tree',
  root: { name: 'C:\\제품', children: [
    { name: 'bin', sub: '실행 파일', children: [{ name: 'app.exe' }] },
    { name: 'config', kind: 'dir', color: 'orange' } ] } }
```
- 자식이 있거나 `kind: 'dir'`이면 폴더 모양, 아니면 파일 모양이다.
- 줄 수는 12줄 이하가 읽기 좋다.

### hero — 표지 장식(떠 있는 카드 + 회전 링)
```js
{ type: 'hero', items: ['키워드 1', '키워드 2', '키워드 3'], colors: ['navy', 'blue', 'cyan', 'orange'], cards: 4 }
```
- 단계·강조가 없다. 표지와 doc-hero 전용이다.

## 4. 기본 시점

| 유형 | yaw | pitch |
|---|---|---|
| pipeline | 0.30 | 0.34 |
| stack | 0.62 | 0.36 |
| network | 0.45 | 0.72 |
| bars | 0.28 | 0.30 |
| board | 0.30 | 0.78 |
| tree | 0.55 | 0.82 |
| hero | 0.70 | 0.30 |

- 그림이 납작해 보이면 `pitch`를 올린다(위에서 본다).
- 옆으로 길면 `yaw`를 0 가까이 둔다.

## 5. 직접 짜는 장면: `Deck3D.register`

7가지 유형으로 표현이 안 될 때만 쓴다. 예: 실제 장비 배치, 좌표계, 수술실 배치.
```js
Deck3D.register('room', {
  yaw: 0.5, pitch: 0.4, fov: 30, autoYaw: 0.1,
  build(scene, THREE, box, camera, ctl) {
    const K = DocKit;
    const table = K.block(120, 8, 60, 'white');  scene.add(table);       // 둥근 상자, 바닥 y=0
    const cam = K.shape('camera', 'cyan');        cam.g.position.set(-80, 0, 0); scene.add(cam.g);
    const ar = Deck3D.arrow(THREE, [-60, 20, 0], [1, 0, 0], 40, Deck3D.mat(THREE, 0x8796a8), 0.9); scene.add(ar);
    Deck3D.labels(box, [{ t: '카메라<small>USB3</small>', c: 'c s', obj: 'cam', off: [0, 36, 0] }]);
    ctl.goTo({ yaw: 0.5, pitch: 0.4, box: [[-100, 0, -40], [70, 50, 40]], fill: 0.9 });
    return {
      anchors: { cam: cam.g },                  // .lb[data-obj] 기준점
      tick(s) { /* s = 초. 애니메이션 */ },
      dispose() { /* 붙인 DOM 정리 */ }
    };
  }
});
```

### 쓸 만한 도구
- `DocKit`: `block(w,h,d,color,r)`, `shape(kind,color)` → `{g,h}`, `col(name)`, `tint(color,k)`, `ease(x,a,b)`, `stages(box,n,set,opt)`, `panel(box,parts)`.
- `Deck3D`
  - 기본 도형과 재질: `mat(THREE,hex,{rough,metal,opacity,emissive})`, `rbox(THREE,w,h,d,r)`(중심 원점), `mesh`
  - 화살표·선·점: `arrow(THREE,from,dir,len,mat,r)`, `axes(THREE,len)`, `dashLink`, `segs(THREE,n,color,opacity)`(선분 묶음, `.set(i,a,b)`), `cloud`
  - 사람·카메라 모형: `person`, `humanoid`, `cam`(시야 원뿔 포함), `frustum`
  - 강조·라벨: `mute(obj,k)`(흐리게), `fade`, `outline`, `labels(box,list)`

### 라벨 목록 항목 `{t, c, obj | at, off, ph, mode}`
- `t`: HTML.
- `c`: 클래스.
  - `n`: 남색, `c`: 시안, `o`: 주황, `g`: 초록, `r`: 빨강
  - `s`: 작게
- `obj`: `anchors` 키. `at`: `[x,y,z]` 고정점. `off`: 기준점에서 띄울 거리.
- `ph`: `'1 2'`처럼 주면 그 단계(1부터)에서만 보인다.

### 기타 옵션 (`register`)
- `ground: false`: 바닥 그림자판을 없앤다.
- `shadows: false`: 그림자를 끈다.
- `ao`: 앰비언트 오클루전 강도.
- `dist`, `target`: 고정 시점. 타일별로는 `data-view='{"dist":900,"target":[0,0,0]}'`로 덮어쓴다.

## 6. 렌더·폴백 훅

| 훅 | 쓰는 곳 |
|---|---|
| `window.DECK3D_HQ = {pr, shadow}` | render3d.mjs. 픽셀 배율·그림자 해상도를 올린다 |
| `window.DECK3D_CLOCK = 3` | render3d.mjs. 애니메이션 시간을 고정해 캡처를 일정하게 한다 |
| `?lowfx` (URL) | 저사양 확인용. 후처리를 끈다 |
| `.view3d.live` | WebGL이 붙은 타일. 이때 `.fb`는 숨는다 |
| `@media print` | 캔버스를 숨기고 `.fb`를 보인다 |

render3d.mjs 옵션:

| 옵션 | 동작 |
|---|---|
| 기본(fallback) | `.fb img` 경로(없으면 `media/3d/<scene>.webp`)에 저장 |
| `--mode shots` | 장별 화면을 `_shots/`에 저장 |
| `--mode nogl` | WebGL을 끄고 장별 화면을 저장 |
| `--only a,b` | 지정한 장면만 처리 |
| `--scale 2` | 픽셀 배율 |
| `--out 폴더` | shots 저장 폴더 |
