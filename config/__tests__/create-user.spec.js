const path = require('path');
const { spawn } = require('child_process');
const { PassThrough } = require('stream');

const mockRegisterUser = jest.fn();
const mockFindOne = jest.fn();

jest.mock('@librechat/api', () => ({ runWithTenantCli: (_tenant, task) => task() }));
jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('@librechat/data-schemas', () => ({
  createModels: () => ({ User: { findOne: (...args) => mockFindOne(...args) } }),
}));
jest.mock('~/server/services/AuthService', () => ({
  registerUser: (...args) => mockRegisterUser(...args),
}));

const { main } = require('../create-user');
const { registerSchema } = require('~/strategies/validators');

class ExitCalled extends Error {
  constructor(code) {
    super(`process.exit(${code})`);
    this.code = code;
  }
}

/** A non-TTY stdin carrying `text`, the way a pipe or `docker compose exec -T` delivers it. */
const pipedStdin = (text) => {
  const input = new PassThrough();
  input.end(text);
  return input;
};

/**
 * A TTY stdin that types each answer only once a prompt asks for it: at a
 * terminal every question opens its own readline interface, so answers written
 * up front would be swallowed by the first one.
 */
const typedStdin = (answers) => {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  const pending = [...answers];
  // Restored by the suite's afterEach, so a hung test cannot keep stdout swallowed.
  jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    if (/Password:|Confirm password:/.test(String(chunk)) && pending.length > 0) {
      const answer = pending.shift();
      setImmediate(() => input.write(`${answer}\r`));
    }
    return true;
  });
  return input;
};

/**
 * Runs the real script in its own process, database stubbed by the fixture, and
 * returns its exit code, its output, and what reached registerUser (or null).
 */
const runProcess = async (args, { stdin = '', env = {} } = {}) => {
  const childEnv = { ...process.env, ...env };
  if (!('CREATE_USER_ALLOW_ARGV' in env)) {
    delete childEnv.CREATE_USER_ALLOW_ARGV;
  }
  const child = spawn(
    process.execPath,
    [
      '-r',
      path.join(__dirname, 'fixtures', 'create-user-stubs.js'),
      path.join(__dirname, '..', 'create-user.js'),
      ...args,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdin.end(stdin);

  const code = await new Promise((resolve) => child.on('close', resolve));
  const line = stderr.split('\n').find((entry) => entry.startsWith('{'));
  return { code, stdout, stderr, report: line ? JSON.parse(line) : null };
};

/** Runs the script to its exit and returns the exit code plus everything it printed. */
const run = async (args, input, env = {}) => {
  const printed = [];
  const errors = [];
  // silentExit swaps console.log for a no-op before exiting; restore it after each run.
  const originalLog = console.log;
  console.log = (...parts) => printed.push(parts.join(' '));
  const consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation((...parts) => errors.push(parts.join(' ')));
  const exit = jest.spyOn(process, 'exit').mockImplementation((code) => {
    throw new ExitCalled(code);
  });
  try {
    await main(['node', 'create-user.js', ...args], input, env);
    return { code: undefined, printed, errors };
  } catch (error) {
    if (error instanceof ExitCalled) {
      return { code: error.code, printed, errors };
    }
    throw error;
  } finally {
    exit.mockRestore();
    consoleError.mockRestore();
    console.log = originalLog;
  }
};

describe('create-user CLI', () => {
  afterEach(() => jest.restoreAllMocks());

  beforeEach(() => {
    let registered = false;
    mockRegisterUser.mockImplementation(async () => {
      registered = true;
      return { status: 200 };
    });
    mockFindOne.mockImplementation(async () => (registered ? { emailVerified: true } : null));
  });

  it('takes the password from piped stdin, with no password in argv', async () => {
    const secret = 'pipe-only-secret';
    const args = ['admin@example.com', 'admin', 'admin', '--email-verified=true'];

    const { code, printed } = await run(args, pipedStdin(`${secret}\n`));

    expect(code).toBe(0);
    expect(mockRegisterUser).toHaveBeenCalledTimes(1);
    expect(mockRegisterUser.mock.calls[0][0]).toMatchObject({
      email: 'admin@example.com',
      name: 'admin',
      username: 'admin',
      password: secret,
      confirm_password: secret,
    });
    expect(mockRegisterUser.mock.calls[0][1]).toEqual({ emailVerified: true });
    // Neither the argv warning nor the secret itself is echoed.
    expect(printed.join('\n')).not.toMatch(/password passed in as argument/);
    expect(printed.join('\n')).not.toContain(secret);
  });

  it('refuses an empty stdin instead of generating and printing a password', async () => {
    const { code, printed, errors } = await run(
      ['admin@example.com', 'admin', 'admin', '--email-verified=true'],
      pipedStdin(''),
    );

    expect(code).toBe(1);
    expect(mockRegisterUser).not.toHaveBeenCalled();
    expect(printed.join('\n')).not.toMatch(/Your password is/);
    expect(errors.join('\n')).toMatch(/no password on stdin/);
  });

  it('serves every piped answer in prompt order, without losing the buffer', async () => {
    const { code } = await run([], pipedStdin('user@example.com\nUser\nuser\nsecret\nn\n'));

    expect(code).toBe(0);
    expect(mockRegisterUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'user@example.com',
        name: 'User',
        username: 'user',
        password: 'secret',
      }),
      { emailVerified: false },
    );
  });

  it('refuses a short or mismatched TTY password and asks again', async () => {
    const input = typedStdin([
      'short',
      'first-typed',
      'typo-typed',
      'second-typed',
      'second-typed',
    ]);
    const result = await run(
      ['admin@example.com', 'admin', 'admin', '--email-verified=true'],
      input,
    );

    expect(result.code).toBe(0);
    expect(result.printed.join('\n')).toMatch(/at least 8 character/);
    expect(result.printed.join('\n')).toMatch(/Passwords do not match/);
    expect(mockRegisterUser).toHaveBeenCalledTimes(1);
    expect(mockRegisterUser.mock.calls[0][0]).toMatchObject({ password: 'second-typed' });
  });

  it('documents the empty-pipe exit and the argv opt-in in --help, without connecting', async () => {
    const { code, printed } = await run(['--help'], pipedStdin(''));

    expect(code).toBe(0);
    expect(printed.join('\n')).toMatch(/empty stdin exits 1/);
    expect(printed.join('\n')).toMatch(/CREATE_USER_ALLOW_ARGV=1/);
    expect(require('../connect')).not.toHaveBeenCalled();
    expect(mockRegisterUser).not.toHaveBeenCalled();
  });

  it.each([
    ['at the floor', 'a'.repeat(8)],
    ['below the floor', 'a'.repeat(7)],
    ['at the ceiling', 'a'.repeat(128)],
    ['above the ceiling', 'a'.repeat(129)],
    ['only spaces', ' '.repeat(8)],
  ])('takes a TTY password %s exactly when registration would', async (_label, typed) => {
    const fallback = 'fallback-password';
    const input = typedStdin([typed, typed, fallback, fallback]);
    const { code } = await run(
      ['admin@example.com', 'admin', 'admin', '--email-verified=true'],
      input,
    );
    const registers = registerSchema.safeParse({
      name: 'admin',
      email: 'admin@example.com',
      password: typed,
      confirm_password: typed,
    }).success;

    expect(code).toBe(0);
    expect(mockRegisterUser.mock.calls[0][0].password).toBe(registers ? typed : fallback);
  });

  it('treats Ctrl-C at the password prompt as a cancel, not a crash', async () => {
    const input = typedStdin(['\x03']);
    const { code, errors } = await run(
      ['admin@example.com', 'admin', 'admin', '--email-verified=true'],
      input,
    );

    expect(code).toBe(1);
    expect(errors.join('\n')).toMatch(/cancelled, no user was created/);
    expect(mockRegisterUser).not.toHaveBeenCalled();
  });

  it('refuses an argv password even alongside --help', async () => {
    const { code, errors } = await run(
      ['admin@example.com', 'admin', 'admin', 'argv-secret', '--help'],
      pipedStdin(''),
    );

    expect(code).toBe(1);
    expect(errors.join('\n')).toMatch(/refusing a password passed as an argument/);
  });

  it('only prints the usage for --help with the opt-in, without the argv warning', async () => {
    const { code, errors } = await run(
      ['admin@example.com', 'admin', 'admin', 'argv-secret', '--help'],
      pipedStdin(''),
      { CREATE_USER_ALLOW_ARGV: '1' },
    );

    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(mockRegisterUser).not.toHaveBeenCalled();
  });

  it('refuses an empty argv password even with the opt-in', async () => {
    const { code, errors } = await run(
      ['admin@example.com', 'admin', 'admin', '', '--email-verified=true'],
      pipedStdin(''),
      { CREATE_USER_ALLOW_ARGV: '1' },
    );

    expect(code).toBe(1);
    expect(errors.join('\n')).toMatch(/password argument is empty/);
    expect(mockRegisterUser).not.toHaveBeenCalled();
  });

  it('reports an existing user on stderr', async () => {
    mockFindOne.mockResolvedValue({ emailVerified: true });
    const { code, errors } = await run(
      ['admin@example.com', 'admin', 'admin', '--email-verified=true'],
      pipedStdin('pipe-only-secret\n'),
    );

    expect(code).toBe(1);
    expect(errors.join('\n')).toMatch(/already exists/);
    expect(mockRegisterUser).not.toHaveBeenCalled();
  });

  it('refuses a 4th argument as the password, and registers no one', async () => {
    const secret = `argv-secret-${process.pid}`;
    const { code, stdout, stderr, report } = await runProcess([
      'admin@example.com',
      'admin',
      'admin',
      secret,
      '--email-verified=true',
    ]);

    expect(code).toBe(1);
    expect(report).toBeNull();
    expect(stderr).toMatch(/refusing a password passed as an argument/);
    expect(stdout).not.toMatch(/created successfully/);
    expect(stdout + stderr).not.toContain(secret);
  });

  it('accepts a 4th argument with CREATE_USER_ALLOW_ARGV=1, warning on stderr', async () => {
    const { code, stdout, stderr, report } = await runProcess(
      ['admin@example.com', 'admin', 'admin', 'argv-secret', '--email-verified=true'],
      { env: { CREATE_USER_ALLOW_ARGV: '1' } },
    );

    expect(code).toBe(0);
    expect(report.password).toBe('argv-secret');
    expect(stderr).toMatch(/password passed in as argument/);
    expect(stdout).toMatch(/created successfully/);
  });

  it('exits 1 on an empty pipe, with the error on stderr', async () => {
    const { code, stderr, report } = await runProcess([
      'admin@example.com',
      'admin',
      'admin',
      '--email-verified=true',
    ]);

    expect(code).toBe(1);
    expect(report).toBeNull();
    expect(stderr).toMatch(/no password on stdin/);
  });

  it('keeps a piped password out of the real process command line', async () => {
    const secret = `pipe-secret-${process.pid}`;
    const { code, stdout, report } = await runProcess(
      ['admin@example.com', 'admin', 'admin', '--email-verified=true'],
      { stdin: `${secret}\n` },
    );

    expect(code).toBe(0);
    expect(stdout).toMatch(/created successfully/);
    expect(report.password).toBe(secret);
    expect(report.cmdline).toContain('admin@example.com');
    expect(report.cmdline.join(' ')).not.toContain(secret);
  });
});
