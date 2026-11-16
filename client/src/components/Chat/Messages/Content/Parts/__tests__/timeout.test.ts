import { ContentTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { isTimeLimitOutput, settledRunLabel } from '../timeout';
import { getToolMeta } from '../../outcome';

/** The stored output of a bash run the executor killed (labschat-ai, 10/11). */
const KILLED =
  "stdout: Empty. Ensure you're writing output explicitly.\nstderr:\n\n[sandbox] Time limit exceeded\n";

describe('isTimeLimitOutput', () => {
  it('recognizes the executor marker after the stderr header', () => {
    expect(isTimeLimitOutput(KILLED)).toBe(true);
  });

  it('still recognizes it under the trailers the SDK appends after stderr', () => {
    const trailer =
      '\n\nGenerated files:\nSession files: 1 persisted file(s) are available in /mnt/data.\n';
    expect(isTimeLimitOutput(KILLED + trailer)).toBe(true);
  });

  it("recognizes the attached workspace's timed-out suffix", () => {
    expect(isTimeLimitOutput('stdout:\npartial\n[exit code: 137][timed out]')).toBe(true);
    expect(
      isTimeLimitOutput('[exit code: 137][terminated by SIGKILL][timed out][output truncated]'),
    ).toBe(true);
  });

  it.each([
    ['no output', ''],
    ['a normal run', 'stdout:\n1\n'],
    ['the marker quoted inside a line', 'stdout:\nlog: [sandbox] Time limit exceeded\n'],
    [
      'the marker printed to stdout before a real stderr',
      'stdout:\n[sandbox] Time limit exceeded\nstderr:\nwarning\n',
    ],
    ['the workspace suffix quoted mid-output', 'stdout:\nsaw [timed out] once\nok\n[exit code: 0]'],
    ['a bare [timed out] line a script printed', 'stdout:\nprobe\n[timed out]\n'],
  ])('ignores %s', (_case, output) => {
    expect(isTimeLimitOutput(output)).toBe(false);
  });
});

describe('settledRunLabel', () => {
  const localize = (key: TranslationKeys) => key;
  const base = {
    phase: 'failed' as const,
    timedOut: true,
    intent: undefined,
    backgroundFinishedText: null,
    finishedKey: 'com_ui_command_finished' as TranslationKeys,
  };

  it('never says a killed run finished', () => {
    expect(settledRunLabel(localize, base)).toBe('com_ui_command_stopped');
    expect(settledRunLabel(localize, { ...base, intent: 'Building the report' })).toBe(
      'Building the report',
    );
  });

  it('keeps cancellation and the ordinary finished label', () => {
    expect(settledRunLabel(localize, { ...base, phase: 'cancelled' })).toBe('com_ui_cancelled');
    expect(settledRunLabel(localize, { ...base, phase: 'completed', timedOut: false })).toBe(
      'com_ui_command_finished',
    );
  });
});

describe('group outcome of a killed run', () => {
  const part = (output: string) =>
    ({
      type: ContentTypes.TOOL_CALL,
      [ContentTypes.TOOL_CALL]: {
        id: 'call_1',
        name: 'bash_tool',
        args: '{"command":"python3 slow.py"}',
        output,
        progress: 1,
        runStepStatus: 'completed',
      },
    }) as unknown as TMessageContentParts;

  it('counts as failed, like the card', () => {
    expect(getToolMeta(part(KILLED))).toMatchObject({ failed: true, hasOutput: true });
    expect(getToolMeta(part('stdout:\n1\n'))).toMatchObject({ failed: false });
  });

  it('leaves tools whose card does not read the marker alone', () => {
    const read = part(KILLED) as unknown as { tool_call: { name: string } };
    read.tool_call.name = 'read_file';
    expect(getToolMeta(read as unknown as TMessageContentParts)).toMatchObject({ failed: false });
  });
});
