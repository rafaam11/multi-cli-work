import type { RemoteChoice, RemoteQuestion } from "../../shared/remote-types";

/**
 * Keys that answer Claude's question and plan dialogs, from the choices a phone card sent. Each element is
 * one write; the hub pauses DIALOG_KEY_GAP_MS between them, because Claude takes a fast burst for a paste.
 * Live check 2026-12-19 (Claude Code 2.1.353, design doc "실기 확인"):
 * - single choice: the option's number answers it at once;
 * - free answer: the number after the last option opens a field, then the text and Enter;
 * - multiple choice: numbers tick options without moving, ↓ (options + 1) times reaches Submit, then Enter;
 * - more than one question: each in turn as above, then Enter on the review screen;
 * - plan: 1 or 2 approves, 3 opens a field for what to change, then the text and Enter.
 */
export const DIALOG_KEY_GAP_MS = 300;

const DOWN = "\x1b[B";
const ENTER = "\r";

function inRange(pick: number, count: number): boolean {
  return Number.isInteger(pick) && pick >= 1 && pick <= count;
}

/** Null when the choices do not fit the questions: a card must never send keys for a dialog it misread. */
export function questionKeys(questions: RemoteQuestion[], choices: RemoteChoice[]): string[] | null {
  if (questions.length === 0 || choices.length !== questions.length) return null;
  const keys: string[] = [];
  for (const [index, question] of questions.entries()) {
    const choice = choices[index]!;
    const count = question.options.length;
    if ("text" in choice) {
      if (question.multiSelect) return null;
      keys.push(String(count + 1), choice.text, ENTER);
      continue;
    }
    const { picks } = choice;
    if (picks.length === 0 || new Set(picks).size !== picks.length || !picks.every((pick) => inRange(pick, count))) return null;
    if (!question.multiSelect) {
      if (picks.length !== 1) return null;
      keys.push(String(picks[0]));
      continue;
    }
    keys.push(...picks.map(String), ...Array.from({ length: count + 1 }, () => DOWN), ENTER);
  }
  if (questions.length > 1) keys.push(ENTER);
  return keys;
}

export function planKeys(choice: 1 | 2 | 3, text: string | undefined): string[] | null {
  if (choice === 3) return text ? ["3", text, ENTER] : null;
  return text === undefined ? [String(choice)] : null;
}
