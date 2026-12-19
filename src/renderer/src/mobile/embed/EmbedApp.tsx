import PhoneApp from "../phone/PhoneApp";

/**
 * 네이티브 폰 앱이 끼워 넣는 화면(`?ui=embed#session=<id>`): 해시의 세션 하나의 터미널과 아래 막대만.
 * 목록·서랍·흐름·비서는 네이티브가 맡는다. 터미널 규칙(크기·글자·입력·보기 신호)은 폰 앱과 같은 코드다.
 */
export default function EmbedApp() {
  return <PhoneApp embed />;
}
