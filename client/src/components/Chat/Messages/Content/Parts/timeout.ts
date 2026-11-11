import type { ToolCallPhase } from '~/utils/toolCallPhase';
import type { TranslationKeys } from '~/hooks';

/**
 * The line the code executor writes to stderr when it kills a run at its time
 * limit. It must sit after the LAST `stderr:` header, which the SDK writes
 * after stdout; what the SDK appends after it (the generated-files summary,
 * the `/tmp` reminder, delivery warnings) carries no such header.
 */
const SANDBOX_TIME_LIMIT_LINE = /^\[sandbox\] Time limit exceeded\s*$/m;
const STDERR_HEADER = /^stderr:$/gm;
/** The attached-workspace bash tool's status suffix, which always follows its
 *  `[exit code: N]` or `[terminated by SIG]` tag: `[exit code: 137][timed out]`.
 *  A bare `[timed out]` line is something a script printed. */
const WORKSPACE_TIMEOUT_TAIL = /\]\[timed out\](?:\[output truncated\])?\s*$/;

/**
 * Whether a bash or code run was killed at its time limit. The run step still
 * closes as `completed`, so without reading the output the card, and any group
 * header summarizing it, would report a finished run.
 */
export function isTimeLimitOutput(output: string | null | undefined): boolean {
  if (!output) {
    return false;
  }
  if (WORKSPACE_TIMEOUT_TAIL.test(output)) {
    return true;
  }
  let stderrStart = -1;
  for (const match of output.matchAll(STDERR_HEADER)) {
    stderrStart = match.index + match[0].length;
  }
  return stderrStart >= 0 && SANDBOX_TIME_LIMIT_LINE.test(output.slice(stderrStart));
}

/**
 * The settled label of a bash or code card. A killed run never says it
 * finished: it keeps the model's intent or falls back to "Execution stopped",
 * and the failure verdict names the time limit.
 */
export function settledRunLabel(
  localize: (key: TranslationKeys) => string,
  {
    phase,
    timedOut,
    intent,
    backgroundFinishedText,
    finishedKey,
  }: {
    phase: ToolCallPhase;
    timedOut: boolean;
    intent: string | null | undefined;
    backgroundFinishedText: string | null;
    finishedKey: TranslationKeys;
  },
): string {
  if (phase === 'cancelled') {
    return localize('com_ui_cancelled');
  }
  if (timedOut) {
    return intent ?? localize('com_ui_command_stopped');
  }
  return backgroundFinishedText ?? intent ?? localize(finishedKey);
}
