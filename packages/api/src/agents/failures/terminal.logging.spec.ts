import type winston from 'winston';
import { createTerminalRunErrorObserver } from './terminal';

const MESSAGE = Symbol.for('message');

/**
 * The deployed logger is built once at module load from the environment, so each case
 * re-imports it with the console format it describes and reads what the console transport
 * would print — redaction, interpolation and all — instead of a mock's arguments.
 */
function loadConsoleLogger(consoleJson: 'true' | 'false'): {
  logger: winston.Logger;
  printed: () => string[];
} {
  const keys = ['CONSOLE_JSON', 'LOG_TO_FILE', 'DEBUG_CONSOLE', 'CONSOLE_LOG_LEVEL'] as const;
  const previous = keys.map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, {
    CONSOLE_JSON: consoleJson,
    LOG_TO_FILE: 'false',
    DEBUG_CONSOLE: 'false',
    CONSOLE_LOG_LEVEL: 'warn',
  });
  try {
    let logger: winston.Logger | undefined;
    jest.isolateModules(() => {
      logger = (jest.requireActual('@librechat/data-schemas') as { logger: winston.Logger }).logger;
    });
    if (logger == null) {
      throw new Error('logger did not load');
    }
    const lines: string[] = [];
    const consoleTransport = logger.transports.find(
      (transport) => transport.constructor.name === 'Console',
    );
    if (consoleTransport == null) {
      throw new Error('no console transport');
    }
    jest
      .spyOn(consoleTransport as winston.transport & { log: (...args: unknown[]) => void }, 'log')
      .mockImplementation((info: unknown, callback?: unknown) => {
        lines.push(String((info as Record<symbol, unknown>)[MESSAGE]));
        if (typeof callback === 'function') {
          (callback as () => void)();
        }
      });
    return { logger, printed: () => lines };
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function logProviderFailure(logger: winston.Logger): void {
  const observer = createTerminalRunErrorObserver({
    logger,
    source: '[AgentClient]',
    endpoint: 'Open Router',
    protectionEnabled: false,
  });
  const providerError = Object.assign(new Error('422 "PRIVATE-PROMPT echoed by the gateway"'), {
    status: 402,
    code: 'insufficient_credits',
    type: 'billing_error',
  });
  observer.modelCallback.handleChatModelStart({}, [], 'run-1', undefined, undefined, undefined, {
    ls_provider: 'openrouter',
    ls_model_name: 'anthropic/claude-sonnet',
  });
  observer.modelCallback.handleLLMError(providerError, 'run-1');
  observer.log(providerError);
}

describe('provider error warning through the deployed logger', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('prints every field unredacted with the plain console format', () => {
    const { logger, printed } = loadConsoleLogger('false');

    logProviderFailure(logger);

    const line = printed().find((candidate) => candidate.includes('[provider-error]'));
    expect(line).toBeDefined();
    expect(line).toContain(
      'provider=openrouter endpoint="Open Router" model=anthropic/claude-sonnet status=402 ' +
        'errcode=insufficient_credits errtype=billing_error',
    );
    expect(line).not.toContain('REDACTED');
    expect(line).not.toContain('PRIVATE-PROMPT');
  });

  /** Why the field is not called `code`: the deployed redaction treats `code=` as an OAuth code. */
  it('would lose a field named code to the deployed redaction', () => {
    const { logger, printed } = loadConsoleLogger('false');

    logger.warn('[provider-error] status=402 code=insufficient_credits');

    expect(printed().join('\n')).not.toContain('code=insufficient_credits');
  });

  it('keeps the fields as JSON metadata, unredacted, with CONSOLE_JSON', () => {
    const { logger, printed } = loadConsoleLogger('true');

    logProviderFailure(logger);

    const line = printed().find((candidate) => candidate.includes('[provider-error]'));
    expect(line).toBeDefined();
    const record = JSON.parse(line as string) as Record<string, unknown>;
    expect(record).toMatchObject({
      level: 'warn',
      provider: 'openrouter',
      endpoint: 'Open Router',
      model: 'anthropic/claude-sonnet',
      status: 402,
      errcode: 'insufficient_credits',
      errtype: 'billing_error',
    });
    expect(line).not.toContain('REDACTED');
    expect(line).not.toContain('PRIVATE-PROMPT');
  });
});
