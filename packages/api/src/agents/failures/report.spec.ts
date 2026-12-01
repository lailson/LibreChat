import {
  readModelLabel,
  readEndpointLabel,
  getProviderErrorReport,
  formatProviderErrorFields,
} from './report';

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

describe('readModelLabel', () => {
  it.each(['openrouter', 'anthropic/claude-sonnet', 'claude-3-5-sonnet@20240620', 'gpt-4o:free'])(
    'keeps %s',
    (value) => {
      expect(readModelLabel(value)).toBe(value);
    },
  );

  it.each([
    ['spaced', 'Open Router'],
    ['multi-line', 'OpenRouter\nPRIVATE'],
    ['an ANSI escape', '\u001b[31mred'],
    ['too long', 'm'.repeat(129)],
    ['an e-mail', 'someone@example.com'],
    ['an e-mail without a dotted domain', 'joao@corp'],
    ['an OpenAI-style key', 'sk-live-4eC39HqLyjWDarjtT1zdp7dc'],
    ['a Stripe-style key', 'sk_live_4eC39HqLyjWDarjtT1'],
    ['a publishable key', 'pk_test_abc'],
    ['a restricted key', 'rk_live_abc'],
    ['an AWS access key id', 'AKIAIOSFODNN7EXAMPLE'],
    ['a Google API key', 'AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY'],
    ['a long unbroken token', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'],
    ['not text', 42],
  ])('reports a %s value as other', (_name, value) => {
    expect(readModelLabel(value)).toBe('other');
  });

  it('reports nothing for an absent value', () => {
    expect(readModelLabel(undefined)).toBeUndefined();
  });
});

describe('readEndpointLabel', () => {
  it.each(['Anthropic Direto', 'Open Router', 'OpenRouter', 'azure-east'])('keeps %s', (value) => {
    expect(readEndpointLabel(value)).toBe(value);
  });

  it.each([
    ['two spaces in a row', 'Open  Router'],
    ['a leading space', ' OpenRouter'],
    ['multi-line', 'OpenRouter\nPRIVATE'],
    ['a tab', 'Open\tRouter'],
    ['an e-mail', 'joao@corp'],
    ['a key', 'sk_live_abc'],
    ['too long', `${'a'.repeat(100)} ${'b'.repeat(30)}`],
  ])('reports an endpoint with %s as other', (_name, value) => {
    expect(readEndpointLabel(value)).toBe('other');
  });
});

describe('formatProviderErrorFields', () => {
  it('writes key=value pairs in a fixed order and quotes values with spaces', () => {
    expect(
      formatProviderErrorFields({
        errtype: 'server_error',
        status: 408,
        model: 'anthropic/claude-sonnet',
        endpoint: 'Open "Router"' as string,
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
