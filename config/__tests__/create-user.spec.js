const path = require('path');
const { spawn } = require('child_process');
const { PassThrough } = require('stream');

const mockRegisterUser = jest.fn();
const mockFindOne = jest.fn();

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('@librechat/data-schemas', () => ({
  createModels: () => ({ User: { findOne: (...args) => mockFindOne(...args) } }),
}));
jest.mock('~/server/services/AuthService', () => ({
  registerUser: (...args) => mockRegisterUser(...args),
}));

const { main } = require('../create-user');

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

/** Runs the script to its exit and returns the exit code plus everything it printed. */
const run = async (args, input) => {
  const printed = [];
  // silentExit swaps console.log for a no-op before exiting; restore it after each run.
  const originalLog = console.log;
  console.log = (...parts) => printed.push(parts.join(' '));
  const exit = jest.spyOn(process, 'exit').mockImplementation((code) => {
    throw new ExitCalled(code);
  });
  try {
    await main(['node', 'create-user.js', ...args], input);
    return { code: undefined, printed };
  } catch (error) {
    if (error instanceof ExitCalled) {
      return { code: error.code, printed };
    }
    throw error;
  } finally {
    exit.mockRestore();
    console.log = originalLog;
  }
};

describe('create-user CLI', () => {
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
    const { code, printed } = await run(
      ['admin@example.com', 'admin', 'admin', '--email-verified=true'],
      pipedStdin(''),
    );

    expect(code).toBe(1);
    expect(mockRegisterUser).not.toHaveBeenCalled();
    expect(printed.join('\n')).not.toMatch(/Your password is/);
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

  it('still reads a 4th argument as the password, with a warning', async () => {
    const { code, printed } = await run(
      ['admin@example.com', 'admin', 'admin', 'argv-secret', '--email-verified=true'],
      pipedStdin(''),
    );

    expect(code).toBe(0);
    expect(mockRegisterUser.mock.calls[0][0]).toMatchObject({ password: 'argv-secret' });
    expect(printed.join('\n')).toMatch(/password passed in as argument/);
  });

  it('keeps a piped password out of the real process command line', async () => {
    const secret = `pipe-secret-${process.pid}`;
    const child = spawn(
      process.execPath,
      [
        '-r',
        path.join(__dirname, 'fixtures', 'create-user-stubs.js'),
        path.join(__dirname, '..', 'create-user.js'),
        'admin@example.com',
        'admin',
        'admin',
        '--email-verified=true',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.stdin.end(`${secret}\n`);

    const code = await new Promise((resolve) => child.on('close', resolve));
    const report = JSON.parse(stderr.split('\n').find((line) => line.startsWith('{')));

    expect(code).toBe(0);
    expect(stdout).toMatch(/created successfully/);
    expect(report.password).toBe(secret);
    expect(report.cmdline).toContain('admin@example.com');
    expect(report.cmdline.join(' ')).not.toContain(secret);
  });
});
