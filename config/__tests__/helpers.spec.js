const { PassThrough } = require('stream');
const { askSilentQuestion, createPrompter } = require('../helpers');

describe('askSilentQuestion', () => {
  it('shows the prompt without echoing the answer', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = '';

    input.isTTY = true;
    output.isTTY = true;
    output.columns = 80;
    output.on('data', (chunk) => {
      written += chunk.toString();
    });

    const answerPromise = askSilentQuestion('Enter new password: ', input, output);
    input.write('visible-secret\n');

    await expect(answerPromise).resolves.toBe('visible-secret');
    expect(written).toBe('Enter new password: \n');
  });

  it.each([
    ['Ctrl-C', '\x03'],
    ['Ctrl-D', '\x04'],
  ])('rejects on %s instead of hanging', async (_key, sequence) => {
    const input = new PassThrough();
    const output = new PassThrough();
    input.isTTY = true;
    input.setRawMode = () => input;
    output.isTTY = true;
    output.resume();

    const answerPromise = askSilentQuestion('Enter new password: ', input, output);
    input.write(sequence);

    await expect(answerPromise).rejects.toThrow(/closed before an answer/);
  });
});

describe('createPrompter', () => {
  // The pipe prompter prints each question; keep it out of the test output.
  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it('serves a piped stdin one line per question, then empty answers', async () => {
    const input = new PassThrough();
    const ask = createPrompter(input);

    const first = ask('Email:');
    input.write('a@example.com\r\nAlice\n');
    input.end('pass word\n');

    await expect(first).resolves.toBe('a@example.com');
    await expect(ask('Name:')).resolves.toBe('Alice');
    await expect(ask('Password:')).resolves.toBe('pass word');
    await expect(ask('Email verified?')).resolves.toBe('');
  });

  it('answers each line as it arrives, without waiting for the end of input', async () => {
    const input = new PassThrough();
    const ask = createPrompter(input);

    const first = ask('Email:');
    input.write('a@example.com\n');

    await expect(first).resolves.toBe('a@example.com');
    input.end();
  });

  it('keeps a last line that has no trailing newline', async () => {
    const input = new PassThrough();
    input.end('only-line');

    await expect(createPrompter(input)('Password:')).resolves.toBe('only-line');
  });
});
