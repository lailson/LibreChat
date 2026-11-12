/**
 * Runs `task` after the browser has had a rendering opportunity, not merely in
 * a later task: a bare `setTimeout` can fire before the paint that shows the
 * state just committed. A hidden tab serves no animation frames, and the task
 * must not stall until refocus, so it falls back to a timer there.
 */
export function deferPastPaint(task: () => void): void {
  if (typeof requestAnimationFrame !== 'function' || document.hidden) {
    setTimeout(task, 0);
    return;
  }
  requestAnimationFrame(() => setTimeout(task, 0));
}
