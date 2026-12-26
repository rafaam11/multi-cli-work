export type FenceLine = "text" | "open" | "code" | "close";

/**
 * 줄을 차례로 받아 코드 블록의 어디인지 알려 준다. 여는 울타리와 같은 문자로, 같은 길이 이상이고, 뒤에 글자가 없는
 * 줄만 블록을 닫는다. 그래서 물결 네 개 안에는 백틱 세 개짜리 블록이 통째로 들어간다.
 */
export function fenceTracker(): (line: string) => FenceLine {
  let open: { mark: string; indent: number } | null = null;
  return (line) => {
    const match = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!open) {
      // 백틱 울타리의 뒤에는 백틱이 올 수 없다. ```이런``` 줄은 글이다.
      if (!match || (match[2][0] === "`" && match[3].includes("`"))) return "text";
      open = { mark: match[2], indent: match[1].length };
      return "open";
    }
    const closes =
      match !== null &&
      match[2][0] === open.mark[0] &&
      match[2].length >= open.mark.length &&
      match[3].trim() === "" &&
      match[1].length <= open.indent + 3;
    if (!closes) return "code";
    open = null;
    return "close";
  };
}
