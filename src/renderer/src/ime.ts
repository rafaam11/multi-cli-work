/**
 * True while an IME (Korean/Japanese/Chinese) is composing a character, so pressing Enter to
 * confirm the composition must not also submit a form, trigger search, or pick a palette item.
 */
export function isImeComposing(event: {
  nativeEvent?: { isComposing?: boolean };
  keyCode?: number;
}): boolean {
  return Boolean(event.nativeEvent?.isComposing) || event.keyCode === 229;
}
