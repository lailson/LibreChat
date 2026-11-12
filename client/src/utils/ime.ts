/**
 * Whether this Enter confirms an IME candidate rather than submitting. Safari
 * reports the confirming keydown as keyCode 229 instead of through
 * `isComposing`, so both are read (see `useTextarea`).
 */
export function isImeEnter(e: React.KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}
