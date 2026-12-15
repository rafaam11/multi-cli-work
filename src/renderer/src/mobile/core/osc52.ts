/** 프로그램 하나가 한 번에 클립보드에 넣을 수 있는 크기(UTF-8 바이트). */
const MAX_BYTES = 1024 * 1024;

/**
 * OSC 52(터미널에 클립보드 쓰기를 부탁하는 제어 문자열)의 본문 `c;<base64>`를 글로 푼다. 클립보드를 읽어
 * 달라는 요청(`?`)과 지우라는 요청(빈 값), 풀 수 없거나 너무 큰 값은 null이다.
 */
export function parseOsc52(data: string): string | null {
  const separator = data.indexOf(";");
  if (separator < 0 || data.slice(0, separator) !== "c") return null;
  const payload = data.slice(separator + 1);
  if (payload === "" || payload === "?") return null;
  try {
    const binary = atob(payload);
    if (binary.length > MAX_BYTES) return null;
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
