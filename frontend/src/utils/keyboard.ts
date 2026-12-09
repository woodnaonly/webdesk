export interface KeyboardLikeEvent {
  key?: string;
  keyCode?: number;
  isComposing?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

/**
 * Detect whether a keyboard event occurred during an active IME composition session
 * (e.g. CJK Pinyin/Kana input confirming a candidate with Enter).
 * Checks both `isComposing` (React SyntheticEvent + native KeyboardEvent) and legacy `keyCode === 229` / `key === 'Process'`.
 */
export function isImeComposing(event: KeyboardLikeEvent | null | undefined): boolean {
  if (!event) return false;
  if (event.nativeEvent?.isComposing === true || event.isComposing === true) {
    return true;
  }
  if (event.nativeEvent?.keyCode === 229 || event.keyCode === 229) {
    return true;
  }
  return event.key === 'Process';
}
