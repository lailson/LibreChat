import { keepsStoredTools, takeAgentUpdatePrecondition } from './precondition';

describe('takeAgentUpdatePrecondition', () => {
  it('removes the precondition from the body and returns it', () => {
    const body = {
      model: 'gpt-6-luna',
      expected: {
        updatedAt: '2026-01-01T00:00:00.000Z',
        version: 3,
        provider: 'openAI',
        model: null,
      },
    };

    const result = takeAgentUpdatePrecondition(body);

    expect(result).toEqual({
      ok: true,
      value: { updatedAt: '2026-01-01T00:00:00.000Z', version: 3, provider: 'openAI', model: null },
    });
    expect(body).toEqual({ model: 'gpt-6-luna' });
  });

  it('returns no precondition for clients that send none', () => {
    const body = { name: 'x' };

    expect(takeAgentUpdatePrecondition(body)).toEqual({ ok: true, value: undefined });
    expect(body).toEqual({ name: 'x' });
  });

  it.each([
    [{}],
    [{ version: -1 }],
    [{ version: 1.5 }],
    [{ updatedAt: 'yesterday' }],
    [{ provider: '' }],
    [{ version: 1, extra: true }],
    ['not-an-object'],
    [null],
  ])('rejects a malformed precondition %#', (expected) => {
    const body = { model: 'm', expected };

    const result = takeAgentUpdatePrecondition(body);

    expect(result.ok).toBe(false);
    expect(body).toEqual({ model: 'm' });
  });

  it('tolerates a body that is not an object', () => {
    expect(takeAgentUpdatePrecondition(undefined)).toEqual({ ok: true, value: undefined });
  });
});

describe('keepsStoredTools', () => {
  const expected = { version: 1 };

  it('keeps the stored tools for a conditional update that does not name them', () => {
    expect(keepsStoredTools({}, expected)).toBe(true);
  });

  it('lets the tool gates run for an update that names tools or carries no precondition', () => {
    expect(keepsStoredTools({ tools: [] }, expected)).toBe(false);
    expect(keepsStoredTools({}, undefined)).toBe(false);
  });
});
