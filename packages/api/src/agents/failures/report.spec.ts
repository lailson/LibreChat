import { readLogLabel, getProviderErrorReport, formatProviderErrorFields } from './report';

describe('getProviderErrorReport', () => {
  it('reads status, provider code and type, never the provider message', () => {
    const error = Object.assign(new Error('400 your prompt "PRIVATE-PROMPT" was rejected'), {
      status: 400,
      code: 'content_filter',
      type: 'invalid_request_error',
    });

    const report = getProviderErrorReport(error);

    expect(report).toEqual({
      status: 400,
      errcode: 'content_filter',
      errtype: 'invalid_request_error',
    });
    expect(JSON.stringify(report)).not.toContain('PRIVATE-PROMPT');
  });

  it('reads the nested OpenAI-compatible error body and the response status', () => {
    const error = Object.assign(new Error('failed'), {
      response: { status: 503 },
      error: { code: 'provider_unavailable', type: 'server_error' },
    });

    expect(getProviderErrorReport(error)).toEqual({
      status: 503,
      errcode: 'provider_unavailable',
      errtype: 'server_error',
    });
  });

  it.each([
    ['a sentence', 'tell me about PRIVATE things'],
    ['a capitalized token that may be a prompt word', 'Paris'],
    ['a lowercase prompt word', 'hello'],
    ['mixed case', 'InternalServerException'],
    ['an AWS access key id', 'AKIAIOSFODNN7EXAMPLE'],
    ['a secret-shaped lowercase token', 'sk-live-4eC39HqLyjWDarjtT1zdp7dc'],
    ['kebab-case', 'provider-unavailable'],
    ['snake_case with digits', 'error_12345678'],
    ['a long token', `a_${'a'.repeat(64)}`],
    ['a token with other punctuation', 'x:y'],
  ])('reports a code that is %s as other', (_name, code) => {
    const error = Object.assign(new Error('failed'), { status: 500, code, type: code });

    expect(getProviderErrorReport(error)).toEqual({
      status: 500,
      errcode: 'other',
      errtype: 'other',
    });
  });

  it('reports a non-string code as other and omits an absent one', () => {
    const error = Object.assign(new Error('failed'), { status: 500, code: { nested: 'PRIVATE' } });

    expect(getProviderErrorReport(error)).toEqual({ status: 500, errcode: 'other' });
  });

  it.each(['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET'])('keeps the system code %s', (code) => {
    const error = Object.assign(new Error('failed'), { code });

    expect(getProviderErrorReport(error)).toEqual({ errcode: code });
  });

  it('finds a network code on the cause when the error itself has none', () => {
    const socket = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    const error = new TypeError('terminated', { cause: socket });

    expect(getProviderErrorReport(error)).toEqual({ errcode: 'UND_ERR_SOCKET' });
  });

  it('prefers a valid nested code over an invalid direct one', () => {
    const cause = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    const error = Object.assign(new Error('failed', { cause }), { code: 'Some Prompt Words' });

    expect(getProviderErrorReport(error)).toEqual({ errcode: 'ECONNRESET' });
  });

  it('keeps a numeric provider code as text', () => {
    const error = Object.assign(new Error('failed'), { status: 402, code: 402 });

    expect(getProviderErrorReport(error)).toEqual({ status: 402, errcode: '402' });
  });

  it('contains hostile accessors', () => {
    const error = new Proxy(new Error('x'), {
      get() {
        throw new Error('PRIVATE-TRAP');
      },
    });

    expect(getProviderErrorReport(error)).toEqual({});
  });
});

describe('readLogLabel', () => {
  it('keeps a single-line label up to 128 characters, spaces and accents included', () => {
    expect(readLogLabel('Anthropic Direto')).toBe('Anthropic Direto');
    expect(readLogLabel('Provedor Ágil')).toBe('Provedor Ágil');
    expect(readLogLabel('m'.repeat(128))).toBe('m'.repeat(128));
  });

  it.each([
    ['multi-line', 'OpenRouter\nPRIVATE'],
    ['control characters', 'Open\u0007Router'],
    ['an ANSI escape', '\u001b[31mred'],
    ['too long', 'm'.repeat(129)],
    ['blank', '   '],
    ['not text', 42],
  ])('drops a label that is %s', (_name, value) => {
    expect(readLogLabel(value)).toBeUndefined();
  });
});

describe('formatProviderErrorFields', () => {
  it('writes key=value pairs in a fixed order and quotes values with spaces', () => {
    expect(
      formatProviderErrorFields({
        errtype: 'server_error',
        status: 408,
        model: 'anthropic/claude-sonnet',
        endpoint: 'Open "Router"',
        provider: 'openrouter',
        errcode: 'timeout',
      }),
    ).toBe(
      'provider=openrouter endpoint="Open \\"Router\\"" model=anthropic/claude-sonnet ' +
        'status=408 errcode=timeout errtype=server_error',
    );
  });

  it('skips absent fields', () => {
    expect(formatProviderErrorFields({ status: 500 })).toBe('status=500');
  });
});
