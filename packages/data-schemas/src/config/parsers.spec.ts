import winston from 'winston';
import { Writable } from 'node:stream';
import { debugTraverse, jsonTruncateFormat, redactFormat, redactMessage } from './parsers';
import { baseLogFormat } from './winston';

const SPLAT_SYMBOL = Symbol.for('splat');
const MESSAGE_SYMBOL = Symbol.for('message');

type FormatterInfo = Record<string | symbol, unknown> & {
  level: string;
  message: string;
  timestamp: string;
};

type RedactInfo = Record<string | symbol, unknown> & {
  level: string;
  message: unknown;
};

function runRedactFormat(info: RedactInfo): RedactInfo {
  return (redactFormat().transform(info) || info) as RedactInfo;
}

function runRedactSplatFormat(info: RedactInfo): RedactInfo {
  const format = winston.format.combine(redactFormat(), winston.format.splat());
  return (format.transform(info) || info) as RedactInfo;
}

function runFormatter(info: FormatterInfo): string {
  const transformed = debugTraverse.transform(info);
  if (transformed && typeof transformed === 'object') {
    const message = (transformed as Record<string | symbol, unknown>)[MESSAGE_SYMBOL];
    return typeof message === 'string' ? message : String(transformed);
  }
  return String(transformed);
}

function buildInfo(level: string, meta: Record<string, unknown>): FormatterInfo {
  return {
    level,
    message: 'test',
    timestamp: 'ts',
    ...meta,
    [SPLAT_SYMBOL]: [meta],
  };
}

describe('redactMessage', () => {
  it('redacts sensitive token patterns anywhere in a message', () => {
    expect(redactMessage('token: sk-abc123def')).toBe('token: sk-[REDACTED]');
    expect(redactMessage('auth Bearer secretvalue')).toBe('auth Bearer [REDACTED]');
    expect(redactMessage('api-key: secretvalue')).toBe('api-key: [REDACTED]');
    expect(redactMessage('Authorization: Basic basic-credentials')).toBe(
      'Authorization: [REDACTED]',
    );
    expect(redactMessage('https://example.test/?key=secretvalue&next=true')).toBe(
      'https://example.test/?key=[REDACTED]&next=true',
    );
    expect(redactMessage('https://example.test/?api_key=secretvalue&next=true')).toBe(
      'https://example.test/?api_key=[REDACTED]&next=true',
    );
  });

  it('does not redact ordinary words containing sensitive prefixes', () => {
    expect(redactMessage('task-runner failed')).toBe('task-runner failed');
    expect(redactMessage('mask-value computed')).toBe('mask-value computed');
    expect(redactMessage('monkey=10 bananas')).toBe('monkey=10 bananas');
  });

  it('redacts OAuth and signed URL parameters', () => {
    const message =
      'https://example.test/callback?code=auth-code&code_verifier=pkce-secret&client_secret=oauth-secret&X-Amz-Signature=aws-signature&X-Amz-Security-Token=session-token&next=true';

    expect(redactMessage(message)).toBe(
      'https://example.test/callback?code=[REDACTED]&code_verifier=[REDACTED]&client_secret=[REDACTED]&X-Amz-Signature=[REDACTED]&X-Amz-Security-Token=[REDACTED]&next=true',
    );
  });

  it('redacts OAuth secrets in JSON-formatted strings', () => {
    const message =
      'oauth failed: {"refresh_token":"refresh-json-canary","client_secret": "client-json-canary","client_assertion":"assertion-json-canary","code":"code-json-canary","safe":"visible"}';

    expect(redactMessage(message)).toBe(
      'oauth failed: {"refresh_token":"[REDACTED]","client_secret": "[REDACTED]","client_assertion":"[REDACTED]","code":"[REDACTED]","safe":"visible"}',
    );
  });

  it('redacts escaped JSON OAuth secret values through the closing quote', () => {
    const secret = 'prefix"secret-tail\\suffix';
    const message = `oauth failed: ${JSON.stringify({ refresh_token: secret, safe: 'visible' })}`;
    const redacted = redactMessage(message);

    expect(redacted).toBe('oauth failed: {"refresh_token":"[REDACTED]","safe":"visible"}');
    expect(redacted).not.toContain('secret-tail');
    expect(redacted).not.toContain('suffix');
  });

  it('redacts complete JWTs, cookies, and URI userinfo', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZWNyZXQtdXNlciJ9.c2lnbmF0dXJlLXNlY3JldA';
    const message =
      `token=${jwt} Cookie: session=cookie-secret; refresh=refresh-secret\n` +
      'database=postgresql://service-user:database-secret@example.test/app\n' +
      'cache=redis://:password-only-canary@example.test:6379';
    const redacted = redactMessage(message);

    expect(redacted).not.toContain(jwt);
    expect(redacted).not.toContain('cookie-secret');
    expect(redacted).not.toContain('refresh-secret');
    expect(redacted).not.toContain('database-secret');
    expect(redacted).not.toContain('password-only-canary');
    expect(redacted).toContain('token=[REDACTED]');
    expect(redacted).toContain('Cookie: [REDACTED]');
    expect(redacted).toContain('postgresql://[REDACTED]@example.test/app');
    expect(redacted).toContain('redis://[REDACTED]@example.test:6379');
  });
});

describe('redactFormat', () => {
  it.each(['error', 'warn', 'info', 'debug'])('redacts info.message for %s level', (level) => {
    const info = runRedactFormat({ level, message: 'Bearer secretvalue' });
    expect(info.message).toBe('Bearer [REDACTED]');
  });

  it('redacts the winston message symbol', () => {
    const info = runRedactFormat({
      level: 'info',
      message: 'visible',
      [MESSAGE_SYMBOL]: 'token: sk-abc123def',
    });

    expect(info[MESSAGE_SYMBOL]).toBe('token: sk-[REDACTED]');
  });

  it('redacts splat arguments before winston interpolates them', () => {
    const info = runRedactSplatFormat({
      level: 'info',
      message: 'token %s',
      [SPLAT_SYMBOL]: ['sk-abc123def'],
    });

    /* The interpolated text matches a pattern, so every primitive argument is masked whole. */
    expect(info.message).toBe('token [REDACTED]');
  });

  it('redacts string values in splat metadata', () => {
    const metadata = {
      auth: 'Bearer secretvalue',
      nested: { url: 'https://example.test/?key=secretvalue&next=true' },
    };
    const info = runRedactFormat({
      level: 'info',
      message: 'visible',
      [SPLAT_SYMBOL]: [metadata],
    });
    const splat = info[SPLAT_SYMBOL] as Array<{ auth: string; nested: { url: string } }>;

    expect(splat[0].auth).toBe('Bearer [REDACTED]');
    expect(splat[0].nested.url).toBe('https://example.test/?key=[REDACTED]&next=true');
    expect(metadata.auth).toBe('Bearer secretvalue');
    expect(metadata.nested.url).toBe('https://example.test/?key=secretvalue&next=true');
  });

  it('redacts values under sensitive splat metadata keys', () => {
    const metadata = {
      apiKey: 'secretvalue',
      authorization: 'secretvalue',
      nested: { token: 'secretvalue' },
      safe: 'secretvalue',
      'x-api-key': 'secretvalue',
      cookie: 'session=secretvalue',
      code_verifier: 'secretvalue',
      backupCodes: ['secretvalue'],
      connectionString: 'postgresql://user:secretvalue@example.test/db',
    };
    const info = runRedactFormat({
      level: 'info',
      message: 'visible',
      [SPLAT_SYMBOL]: [metadata],
    });
    const splat = info[SPLAT_SYMBOL] as Array<typeof metadata>;

    expect(splat[0].apiKey).toBe('[REDACTED]');
    expect(splat[0].authorization).toBe('[REDACTED]');
    expect(splat[0].nested.token).toBe('[REDACTED]');
    expect(splat[0]['x-api-key']).toBe('[REDACTED]');
    expect(splat[0].cookie).toBe('[REDACTED]');
    expect(splat[0].code_verifier).toBe('[REDACTED]');
    expect(splat[0].backupCodes).toBe('[REDACTED]');
    expect(splat[0].connectionString).toBe('[REDACTED]');
    expect(splat[0].safe).toBe('secretvalue');
    expect(metadata.apiKey).toBe('secretvalue');
    expect(metadata.nested.token).toBe('secretvalue');
  });

  describe('auth request payloads', () => {
    const payloads = [
      [
        'registration',
        {
          name: 'Ab',
          email: 'user@example.test',
          username: 'user',
          password: 'password-canary',
          confirm_password: 'confirm-password-canary',
          token: 'invite-token-canary',
        },
      ],
      [
        'two-factor',
        {
          tempToken: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkifQ.temp-token-canary',
          token: 'totp-canary',
          backupCode: 'backup-code-canary',
        },
      ],
    ] as const;

    function render(format: winston.Logform.Format, level: string, payload: object): string {
      const info = format.transform(buildInfo(level, { name: 'Request params:', value: payload }));
      return (info as RedactInfo)[MESSAGE_SYMBOL] as string;
    }

    it.each(payloads)('redacts every secret of a %s payload in JSON output', (_label, payload) => {
      const format = winston.format.combine(
        redactFormat(),
        winston.format.splat(),
        jsonTruncateFormat(),
        winston.format.json(),
      );
      const output = render(format, 'info', payload);

      expect(output).not.toContain('canary');
      expect(JSON.parse(output).value).toEqual(
        Object.fromEntries(
          Object.entries(payload).map(([key, value]) => [
            key,
            value.includes('canary') ? expect.stringContaining('[REDACTED]') : value,
          ]),
        ),
      );
    });

    it.each(payloads)('redacts every secret of a %s payload in debug output', (_label, payload) => {
      const format = winston.format.combine(redactFormat(), winston.format.splat(), debugTraverse);
      const output = render(format, 'debug', payload);

      expect(output).toContain('value.token: "[REDACTED]"');
      expect(output).not.toContain('canary');
    });
  });

  it('redacts object messages before serialization', () => {
    const message = {
      apiKey: 'secretvalue',
      nested: { url: 'https://example.test/?api_key=secretvalue&next=true' },
    };
    const info = runRedactFormat({
      level: 'debug',
      message,
    });

    expect(info.message).toEqual({
      apiKey: '[REDACTED]',
      nested: { url: 'https://example.test/?api_key=[REDACTED]&next=true' },
    });
    expect(message.apiKey).toBe('secretvalue');
    expect(message.nested.url).toBe('https://example.test/?api_key=secretvalue&next=true');
  });

  it('redacts serializable non-plain splat values before interpolation', () => {
    const info = runRedactSplatFormat({
      level: 'info',
      message: 'values %s %s',
      [SPLAT_SYMBOL]: [
        new URL('https://example.test/?api_key=secretvalue&next=true'),
        Buffer.from('sk-abc123def'),
      ],
    });

    // Interpolation exposes sensitive patterns, so the whole arguments are masked.
    expect(info.message).toBe('values [REDACTED] [REDACTED]');
  });

  it('masks large buffer splats without scanning the whole payload', () => {
    const buffer = Buffer.concat([Buffer.alloc(9000, 'a'), Buffer.from('sk-abc123def')]);

    const info = runRedactSplatFormat({
      level: 'info',
      message: 'payload %s',
      [SPLAT_SYMBOL]: [buffer],
    });

    expect(info.message).toBe('payload [REDACTED]');
    expect(info.message).not.toContain('sk-abc123def');
  });

  it('bounds large object and array redaction work', () => {
    const metadata: Record<string, unknown> = {};
    Array.from({ length: 60 }).forEach((_, index) => {
      metadata[`field${index}`] = index === 59 ? 'sk-abc123def' : `safe-${index}`;
    });

    const info = runRedactFormat({
      level: 'info',
      message: 'visible',
      [SPLAT_SYMBOL]: [[metadata, ...Array.from({ length: 60 }, (_, index) => `safe-${index}`)]],
    });
    const splat = info[SPLAT_SYMBOL] as Array<Array<Record<string, unknown> | string>>;
    const redactedObject = splat[0][0] as Record<string, unknown>;

    expect(Object.keys(redactedObject)).toHaveLength(51);
    expect(redactedObject.field49).toBe('safe-49');
    expect(redactedObject.field59).toBeUndefined();
    expect(redactedObject.__redaction_truncated__).toBe('Additional object properties omitted');
    expect(splat[0]).toHaveLength(51);
    expect(splat[0][50]).toBe('Additional array values omitted');
    expect(JSON.stringify(splat)).not.toContain('sk-abc123def');
  });

  it('redacts over-deep object subtrees instead of traversing indefinitely', () => {
    const root: Record<string, unknown> = {};
    let current = root;
    Array.from({ length: 12 }).forEach((_, index) => {
      current.child = { label: `level-${index}` };
      current = current.child as Record<string, unknown>;
    });
    current.apiKey = 'secretvalue';

    const info = runRedactFormat({
      level: 'info',
      message: root,
    });

    const serialized = JSON.stringify(info.message);
    expect(serialized).toContain('[REDACTED]');
    expect(serialized).not.toContain('secretvalue');
  });

  it('redacts error splat arguments without mutating the original error', () => {
    const error = new Error('Bearer secretvalue');
    error.stack = 'Error: Bearer secretvalue\n    at request';

    const info = runRedactFormat({
      level: 'warn',
      message: 'request failed',
      [SPLAT_SYMBOL]: [error],
    });
    const splat = info[SPLAT_SYMBOL] as Error[];

    expect(splat[0]).toBeInstanceOf(Error);
    expect(splat[0]).not.toBe(error);
    expect(splat[0].message).toBe('Bearer [REDACTED]');
    expect(splat[0].stack).toContain('Bearer [REDACTED]');
    expect(Object.prototype.propertyIsEnumerable.call(splat[0], 'message')).toBe(false);
    expect(Object.prototype.propertyIsEnumerable.call(splat[0], 'stack')).toBe(false);
    expect(error.message).toBe('Bearer secretvalue');
    expect(error.stack).toContain('Bearer secretvalue');
  });

  it('redacts JSON OAuth bodies and password-only URIs inside errors', () => {
    const error = new Error(
      'OAuth failed: {"refresh_token":"error-json-canary"} redis://:error-uri-canary@example.test',
    );

    const info = runRedactFormat({
      level: 'error',
      message: 'token refresh failed',
      [SPLAT_SYMBOL]: [error],
    });
    const redactedError = (info[SPLAT_SYMBOL] as Error[])[0];

    expect(redactedError.message).toContain('"refresh_token":"[REDACTED]"');
    expect(redactedError.message).toContain('redis://[REDACTED]@example.test');
    expect(redactedError.message).not.toContain('error-json-canary');
    expect(redactedError.message).not.toContain('error-uri-canary');
  });

  it('preserves contextual messages when redacting error splat arguments', () => {
    const error = new Error('Bearer secretvalue');

    const info = runRedactSplatFormat({
      level: 'warn',
      message: 'request failed',
      [SPLAT_SYMBOL]: [error],
    });

    expect(info.message).toBe('request failed');
  });

  it('preserves and redacts non-enumerable error causes when cloning errors', () => {
    const cause = new Error('Bearer cause-secret');
    const error = new Error('outer');
    Object.defineProperty(error, 'cause', {
      value: cause,
      writable: true,
      enumerable: false,
      configurable: true,
    });

    const info = runRedactFormat({
      level: 'warn',
      message: 'request failed',
      [SPLAT_SYMBOL]: [error],
    });
    const splat = info[SPLAT_SYMBOL] as Array<Error & { cause?: Error }>;

    expect(splat[0].cause).toBeInstanceOf(Error);
    expect(splat[0].cause).not.toBe(cause);
    expect(splat[0].cause?.message).toBe('Bearer [REDACTED]');
    expect(Object.prototype.propertyIsEnumerable.call(splat[0], 'cause')).toBe(false);
    expect(cause.message).toBe('Bearer cause-secret');
  });
});

describe('debugTraverse request context', () => {
  it('appends request context metadata for non-debug lines', () => {
    const out = runFormatter(
      buildInfo('info', {
        tenantId: 'tenant-1',
        userId: 'user-1',
        requestId: 'req-1',
      }),
    );

    expect(out).toContain('"tenantId":"tenant-1"');
    expect(out).toContain('"userId":"user-1"');
    expect(out).toContain('"requestId":"req-1"');
  });

  it('does not append the system tenant sentinel as tenantId', () => {
    const out = runFormatter(
      buildInfo('info', {
        tenantId: '__SYSTEM__',
        userId: 'user-1',
        requestId: 'req-1',
      }),
    );

    expect(out).not.toContain('__SYSTEM__');
    expect(out).not.toContain('"tenantId"');
    expect(out).toContain('"userId":"user-1"');
    expect(out).toContain('"requestId":"req-1"');
  });

  it('omits the system tenant sentinel from debug object metadata', () => {
    const out = runFormatter(
      buildInfo('debug', {
        tenantId: '__SYSTEM__',
        userId: 'user-1',
      }),
    );

    expect(out).not.toContain('__SYSTEM__');
    expect(out).not.toMatch(/tenantId:/);
    expect(out).toContain('userId');
  });

  it('preserves structured auth metadata for non-JSON warning output', () => {
    const out = runFormatter(
      buildInfo('warn', {
        event_name: 'jwt_auth_rejected',
        request_id: 'request-123',
        request_method: 'GET',
        request_path: '/api/messages',
        token_source: 'bearer',
        reason_category: 'malformed_jwt',
        recovery_classification: 'terminal_rejection',
        response_status: 401,
      }),
    );

    expect(out).toContain('"event_name":"jwt_auth_rejected"');
    expect(out).toContain('"request_id":"request-123"');
    expect(out).toContain('"reason_category":"malformed_jwt"');
    expect(out).toContain('"response_status":401');
  });

  it('does not render application metadata as request correlation context', () => {
    const out = runFormatter(
      buildInfo('warn', {
        method: 'DELETE',
        path: '/uploads/tenant-123/user-123/file.txt',
        request_method: 'POST',
        request_path: '/api/files',
      }),
    );

    expect(out).toContain('"request_method":"POST"');
    expect(out).toContain('"request_path":"/api/files"');
    expect(out).not.toContain('"method":"DELETE"');
    expect(out).not.toContain('/uploads/tenant-123/user-123/file.txt');
  });
});

describe('jsonTruncateFormat structured events', () => {
  it('preserves short auth correlation fields when the human-readable message is truncated', () => {
    const format = jsonTruncateFormat();
    const info = {
      level: 'warn',
      message: `JWT auth rejected: ${'x'.repeat(300)}`,
      event_name: 'jwt_auth_rejected',
      request_id: 'request-123',
      request_method: 'GET',
      request_path: '/api/messages',
      token_source: 'bearer',
      reason_category: 'malformed_jwt',
      recovery_classification: 'terminal_rejection',
      response_status: 401,
    } satisfies winston.Logform.TransformableInfo;

    const output = format.transform(info, format.options);
    if (typeof output !== 'object') {
      throw new Error('Expected jsonTruncateFormat to preserve the log record');
    }

    expect(output.message).toBe(`${info.message.slice(0, 255)}...`);
    expect(output).toMatchObject({
      event_name: 'jwt_auth_rejected',
      request_id: 'request-123',
      request_method: 'GET',
      request_path: '/api/messages',
      token_source: 'bearer',
      reason_category: 'malformed_jwt',
      recovery_classification: 'terminal_rejection',
      response_status: 401,
    });
  });
});

describe('logger output', () => {
  const formats = [
    ['JSON', winston.format.combine(baseLogFormat, jsonTruncateFormat(), winston.format.json())],
    ['debug', winston.format.combine(baseLogFormat, debugTraverse)],
  ] as const;

  /** Goes through a real logger: winston copies the metadata onto `info` before any format runs. */
  function render(format: winston.Logform.Format, log: (logger: winston.Logger) => void): string {
    const lines: string[] = [];
    const logger = winston.createLogger({
      level: 'debug',
      transports: [
        new winston.transports.Stream({
          format,
          stream: new Writable({
            write(chunk: Buffer, _encoding: string, done: () => void) {
              lines.push(String(chunk));
              done();
            },
          }),
        }),
      ],
    });
    log(logger);
    return lines.join('');
  }

  it.each(formats)('removes metadata past the redaction bound in %s output', (_label, format) => {
    const metadata: Record<string, unknown> = {};
    Array.from({ length: 55 }).forEach((_, index) => {
      metadata[`field${index}`] = `safe-${index}`;
    });
    metadata.password = 'password-canary';
    metadata.authHeader = 'Bearer bearer-canary';

    const output = render(format, (logger) => logger.debug('Request params:', metadata));

    expect(output).not.toContain('canary');
    expect(output).toContain('safe-49');
    expect(output).not.toContain('safe-50');
    expect(output).toContain('Additional object properties omitted');
  });

  it('keeps the stack and the fields of an error with many properties', () => {
    const error = Object.assign(
      new Error('wide failure'),
      Object.fromEntries(Array.from({ length: 55 }, (_, index) => [`field${index}`, index])),
    );

    const output = render(formats[0][1], (logger) => logger.error('request failed', error));

    const record = JSON.parse(output);
    expect(record.stack).toContain('Error: wide failure');
    expect(record.field54).toBe(54);
    expect(record).not.toHaveProperty('__redaction_truncated__');
  });

  it.each(formats)(
    "keeps a wide record's stack and cause, masked, in %s output",
    (_label, format) => {
      const metadata: Record<string, unknown> = Object.fromEntries(
        Array.from({ length: 55 }, (_, index) => [`field${index}`, `safe-${index}`]),
      );
      metadata.stack = 'Error: upstream said Bearer stack-canary\n    at origin';
      metadata.cause = { reason: 'Bearer cause-canary' };

      const output = render(format, (logger) => {
        logger.error('failed', metadata);
        logger.debug('failed', metadata);
      });

      expect(output).not.toContain('canary');
      expect(output).toContain('at origin');
      expect(output).toMatch(
        /cause\.reason: "Bearer \[REDACTED\]"|"cause":\{"reason":"Bearer \[REDACTED\]"\}/,
      );
      expect(output).not.toContain('safe-54');
    },
  );

  it.each(formats)(
    'masks an argument interpolated into a secret in %s output',
    (_label, format) => {
      const output = render(format, (logger) => {
        logger.debug('TOTP secret=%s', 'TOTPCANARY');
        logger.debug('callback ?code=%s&state=%s', 'CODECANARY', 'visible-state');
        logger.debug('user %s logged in', 'alice');
        logger.warn('%s=%s', 'client_secret', 'PAIRCANARY');
        logger.error('%s %s', 'Bearer', 'BEARERCANARY');
      });

      expect(output).not.toContain('TOTPCANARY');
      expect(output).not.toContain('CODECANARY');
      expect(output).not.toMatch(/PAIRCANARY|BEARERCANARY/);
      expect(output).not.toMatch(/"\d+":"[A-Z]"/);
      expect(output).not.toMatch(/T\W*O\W*T\W*P\W*C\W*A\W*N/);
      expect(output).toContain('TOTP secret=[REDACTED]');
      expect(output).toContain('state=[REDACTED]');
      expect(output).toContain('user alice logged in');
    },
  );

  it.each(formats)('masks every argument of a sensitive message in %s output', (_label, format) => {
    const output = render(format, (logger) => {
      logger.debug('LOGSPLATPROBE TOTP secret=%s', 'CANARYA');
      logger.debug('secret%s', '=CANARYB');
      logger.debug('LOGSPLATxyzP0X prefix %s :: Bearer %s', 'visible', 'CANARYC');
      logger.debug('api_key%s%s', '=', 'CANARYD');
      logger.debug('%s%s%s', 'sec', 'ret=', 'CANARYE');
      logger.debug('retry %d of %s', 3, 'Authorization: Bearer CANARYF');
      logger.debug('user %s logged in', 'alice');
      logger.debug('job %s took %dms', 'sync', 42);
      logger.debug('token rejected Bearer', 'CANARYG');
      logger.warn('Authorization:', 'CANARYH');
      logger.debug('Bearer %s', 'CANARYI', 'extra', 42);
      logger.debug('user %s Authorization:', 'alice', 'CANARYJ');
    });

    expect(output).not.toContain('CANARY');
    expect(output).not.toMatch(/C\W*A\W*N\W*A\W*R\W*Y/);
    expect(output).not.toMatch(/"\d+":"/);
    expect(output).not.toContain('NaN');
    expect(output).toContain('user alice logged in');
    expect(output).toContain('job sync took 42ms');
  });

  it.each(formats)(
    'masks extra arguments after redacted interpolation in %s output',
    (_label, format) => {
      const output = render(format, (logger) => {
        logger.debug('payload %j', { auth: 'sk-ABC' }, { value: 'EXTRACANARY' });
      });
      expect(output).not.toContain('CANARY');
    },
  );

  it.each(formats)(
    'masks arguments when interpolation exceeds the analysis bound in %s output',
    (_label, format) => {
      const output = render(format, (logger) => {
        logger.debug('%s %s%s%s', 'LONGCANARY', 'x'.repeat(8192), ' secret=', 'seed');
      });
      expect(output).not.toContain('CANARY');
    },
  );

  it.each(formats)(
    'masks extra arguments when error normalization exposes a redacted message in %s output',
    (_label, format) => {
      const output = render(format, (logger) => {
        logger.error('payload %j', new Error('sk-ABC'), { value: 'ERRORJSONCANARY' });
        logger.warn('payload %j', new Error('sk-ABC'), { value: 'WARNJSONCANARY' });
        logger.error('request failed', { requestId: 'SECONDERRORCANARY' }, new Error('Bearer abc'));
        logger.warn('request failed', { requestId: 'SECONDWARNCANARY' }, new Error('Bearer abc'));
        logger.debug('context', {
          message: { secret: 'seed', value: 'MESSAGEOBJECTCANARY' },
          value: 'OUTERCANARY',
        });
      });
      expect(output).not.toContain('CANARY');
    },
  );

  it.each(formats)('redacts a record logged as a single object in %s output', (_label, format) => {
    const record = { message: 'object log', password: 'object-canary', visible: 'kept' };
    const output = render(format, (logger) => logger.warn(record));

    expect(output).not.toContain('canary');
    expect(output).toContain('object log');
    expect(record.password).toBe('object-canary');
  });

  it.each(formats)(
    'masks object arguments of sensitive messages in %s output',
    (_label, format) => {
      const metadata = { value: 'OBJECTCANARY', nested: { value: 'NESTEDCANARY' } };
      const output = render(format, (logger) => {
        logger.debug('TOTP secret=seed', metadata);
        logger.debug('secret%s', Buffer.from('=BUFFERCANARY'));
        logger.debug('payload %j', { secret: 'JSONCANARY' }, { value: 'EXTRACANARY' });
        logger.debug('TOTP secret=%s context %o', 'SEEDCANARY', { value: 'FORMATCANARY' });
        logger.debug('TOTP secret=seed', ['ARRAYCANARY']);
        logger.debug('TOTP secret=seed', new Error('ERRORCANARY'));
        logger.debug('TOTP secret=seed', {
          message: 'MESSAGECANARY',
          stack: 'STACKCANARY',
          cause: 'CAUSECANARY',
        });
        logger.debug('ordinary context', { value: 'kept-context' });
        logger.debug('context stays %% TOTP secret=seed', { message: 'TOKENMESSAGECANARY' });
        for (const level of ['debug', 'warn', 'error']) {
          const inherited: object = Object.create({
            message: 'INHERITEDMESSAGECANARY %% %s %c3',
            stack: 'INHERITEDSTACKCANARY',
            cause: 'INHERITEDCAUSECANARY',
          });
          logger.log(level, 'TOTP secret=seed', inherited);
          logger.log(level, 'TOTP secret=seed', new DOMException('DOMCANARY %d0', 'AbortError'));
          logger.log(level, 'TOTP secret=seed', new Error('ERRORPERCENTCANARY %s'));
        }
      });

      expect(output).not.toContain('CANARY');
      expect(output).toContain('kept-context');
      expect(metadata).toEqual({ value: 'OBJECTCANARY', nested: { value: 'NESTEDCANARY' } });
    },
  );

  it.each(formats)('redacts TOTP enrollment secrets in %s output', (_label, format) => {
    const otpauthUrl =
      'otpauth://totp/LibreChat:user@example.test?secret=URLCANARY&issuer=LibreChat';

    const output = render(format, (logger) => {
      logger.debug('2FA enrollment', {
        totpSecret: 'TOTPCANARY',
        pendingTotpSecret: 'PENDINGCANARY',
        otpauthUrl,
        nested: { pending_totp_secret: 'SNAKECANARY' },
        pendingBackupCodes: [{ codeHash: 'BACKUPCANARY', used: false }],
        twoFactorEnabled: false,
      });
      logger.debug(`2FA enrollment ${otpauthUrl}`);
      logger.debug('2FA body {"secret":"JSONCANARY"}');
      logger.debug(
        '2FA body {"pendingTotpSecret":"STRCANARY","otpauthUrl":"otpauth%3A%2F%2Ftotp%3Fsecret%3DENCCANARY"}',
      );
      logger.debug(
        '2FA qr https://qr.example/?data=otpauth%3A%2F%2Ftotp%3Fsecret%3DQRCANARY%26issuer%3DApp',
      );
      logger.debug(
        '2FA body {"backupCodes":["CODECANARY1","CODECANARY2"],"backupCode":"ONECANARY"}',
      );
    });

    expect(output).not.toMatch(/CANARY/i);
    expect(output).toContain('issuer=LibreChat');
    expect(output).toContain('twoFactorEnabled');
  });

  it('keeps legitimate fields that only resemble TOTP secret names', () => {
    const output = render(formats[0][1], (logger) =>
      logger.info('settings', {
        secretName: 'my-secret-label',
        totpEnabled: true,
        url: 'https://example.test/?secretary=office',
      }),
    );

    expect(JSON.parse(output)).toMatchObject({
      secretName: 'my-secret-label',
      totpEnabled: true,
      url: 'https://example.test/?secretary=office',
    });
  });
});
