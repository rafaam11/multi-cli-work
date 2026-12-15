import type { ResolvedTheme } from "../theme";

/** GitHub Primer hues, cycled per branch. Eight keeps repeats rare on a busy graph. */
const DARK_PALETTE = ["#4493f8", "#3fb950", "#d29922", "#a371f7", "#39c5cf", "#f85149", "#db61a2", "#e3956a"];
/** The same eight hues from Primer's light scale — the dark ones are too pale to hold a line on white. */
const LIGHT_PALETTE = ["#0969da", "#1a7f37", "#9a6700", "#8250df", "#1b7c83", "#cf222e", "#bf3989", "#bc4c00"];

export const laneColor = (colorIndex: number, theme: ResolvedTheme = "dark"): string => {
  const palette = theme === "light" ? LIGHT_PALETTE : DARK_PALETTE;
  return palette[colorIndex % palette.length]!;
};

/** 같은 사람은 늘 같은 색. */
export function authorColorIndex(identity: string): number {
  let sum = 0;
  for (const character of identity.toLowerCase()) sum = (sum * 31 + character.codePointAt(0)!) >>> 0;
  return sum % DARK_PALETTE.length;
}

/** 아바타에 넣을 한두 글자. 한글 이름은 성 한 글자, 영문은 앞뒤 단어의 첫 글자. */
export function authorInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = [...words[0]!][0]!;
  if (words.length === 1 || /[^\p{Script=Latin}]/u.test(first)) return first.toUpperCase();
  return `${first}${[...words.at(-1)!][0]!}`.toUpperCase();
}
