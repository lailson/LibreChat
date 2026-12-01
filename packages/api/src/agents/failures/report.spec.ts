import { getProviderErrorReport, formatProviderErrorFields } from './report';

describe('getProviderErrorReport', () => {
  it('reads status, provider code and type without the provider message', () => {
    const error = Object.assign(new Error('400 your prompt "PRIVATE-PROMPT" was rejected'), {
      status: 400,
      code: 'content_filter',
      type: 'invalid_request_error',
    });

    const report = getProviderErrorReport(error, { includeMessage: false });

    expect(report).toEqual({ status: 400, code: 'content_filter', type: 'invalid_request_error' });
    expect(JSON.stringify(report)).not.toContain('PRIVATE-PROMPT');
  });

  it('reads the nested OpenAI-compatible error body and the response status', () => {
    const error = Object.assign(new Error('failed'), {
      response: { status: 503 },
      error: { code: 'provider_unavailable', type: 'server_error' },
    });

    expect(getProviderErrorReport(error, { includeMessage: false })).toEqual({
      status: 503,
      code: 'provider_unavailable',
      type: 'server_error',
    });
  });

  it('drops a code or type that is not a machine identifier', () => {
    const error = Object.assign(new Error('failed'), {
      status: 500,
      code: 'tell me about PRIVATE things',
      type: { nested: 'PRIVATE' },
    });

    const report = getProviderErrorReport(error, { includeMessage: false });

    expect(report).toEqual({ status: 500 });
  });

  it('keeps a numeric provider code as text', () => {
    const error = Object.assign(new Error('failed'), { status: 402, code: 402 });

    expect(getProviderErrorReport(error, { includeMessage: false })).toEqual({
      status: 402,
      code: '402',
    });
  });

  it('keeps only the first line of the message with keys and organization ids masked', () => {
    const error = Object.assign(
      new Error(
        'OpenRouter could not verify available credits for key sk-or-v1-abc123DEF456ghi789 ' +
          'in org-AbCdEf123456 (Bearer abc.def) at https://openrouter.ai/api/v1/x?k=1. Retry shortly.\n' +
          'second line PRIVATE-PROMPT',
      ),
      { status: 408 },
    );

    const report = getProviderErrorReport(error, { includeMessage: true });

    expect(report.message).toBe(
      'OpenRouter could not verify available credits for key [key] in [org] ' +
        '(Bearer [redacted]) at https://openrouter.ai/[redacted] Retry shortly.',
    );
    expect(JSON.stringify(report)).not.toContain('PRIVATE-PROMPT');
    expect(JSON.stringify(report)).not.toContain('abc123DEF456');
  });

  it('bounds the logged message', () => {
    const error = new Error(`rejected ${'x'.repeat(1000)}`);

    const report = getProviderErrorReport(error, { includeMessage: true });

    expect(report.message?.length).toBeLessThanOrEqual(200);
  });

  it('contains hostile accessors', () => {
    const error = new Proxy(new Error('x'), {
      get() {
        throw new Error('PRIVATE-TRAP');
      },
    });

    expect(getProviderErrorReport(error, { includeMessage: true })).toEqual({});
  });
});

describe('formatProviderErrorFields', () => {
  it('writes key=value pairs in a fixed order and quotes values with spaces', () => {
    expect(
      formatProviderErrorFields({
        message: 'Retry "shortly".',
        status: 408,
        model: 'anthropic/claude-sonnet',
        endpoint: 'Open Router',
        provider: 'openrouter',
      }),
    ).toBe(
      'provider=openrouter endpoint="Open Router" model=anthropic/claude-sonnet status=408 ' +
        'message="Retry \\"shortly\\"."',
    );
  });

  it('skips absent fields', () => {
    expect(formatProviderErrorFields({ status: 500 })).toBe('status=500');
  });
});
