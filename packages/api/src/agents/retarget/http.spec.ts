import type { HttpRequest, HttpResponse } from './http';
import { createRetargetGateway, createRetargetReader } from './http';
import { RetargetGatewayError } from './types';

function respond(...responses: Array<HttpResponse | Error>) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const request: HttpRequest = async (method, path, body) => {
    calls.push({ method, path, body });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? { status: 500, body: null };
  };
  return { request, calls };
}

async function kindOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof RetargetGatewayError ? `${error.kind}:${error.code}` : 'other';
  }
}

const REVISION = {
  updatedAt: '2026-12-01T00:00:00.000Z',
  version: 3,
  provider: 'p0',
  model: 'm0',
};
const APPLIED = { 'x-agent-precondition': 'applied' };

describe('retarget HTTP gateway', () => {
  it('reads the expanded agent through the ACL-checked route', async () => {
    const { request, calls } = respond({ status: 200, body: { id: 'agent_a', model: 'm' } });

    const agent = await createRetargetReader(request).getAgent('agent_a');

    expect(agent).toEqual({ id: 'agent_a', model: 'm' });
    expect(calls).toEqual([
      { method: 'GET', path: '/api/agents/agent_a/expanded', body: undefined },
    ]);
  });

  it('maps 404 to absence and refuses a body for a different agent', async () => {
    const { request } = respond(
      { status: 404, body: {} },
      { status: 200, body: { id: 'agent_b' } },
    );
    const reader = createRetargetReader(request);

    expect(await reader.getAgent('agent_a')).toBeNull();
    expect(await kindOf(reader.getAgent('agent_a'))).toBe('rejected:unexpected_body');
  });

  it.each([
    [{ status: 403, body: {} }, 'rejected:http_403'],
    [{ status: 401, body: {} }, 'rejected:http_401'],
    [{ status: 429, body: {} }, 'transient:http_429'],
    [{ status: 503, body: {} }, 'transient:http_503'],
    [new Error('socket hang up'), 'transient:network'],
  ])('classifies a failed read %#', async (response, expected) => {
    const { request } = respond(response);

    expect(await kindOf(createRetargetReader(request).getAgent('agent_a'))).toBe(expected);
  });

  it.each([
    [{ status: 400, body: {} }, 'rejected:http_400'],
    [{ status: 409, body: {} }, 'rejected:precondition_failed'],
    [{ status: 200, body: {} }, 'unprotected:precondition_not_applied'],
    [
      { status: 200, body: {}, headers: { 'x-agent-precondition': 'no' } },
      'unprotected:precondition_not_applied',
    ],
    [{ status: 429, body: {} }, 'transient:http_429'],
    [{ status: 500, body: {} }, 'uncertain:http_500'],
    [{ status: 504, body: {} }, 'uncertain:http_504'],
    [new Error('reset'), 'uncertain:network'],
  ])('classifies a failed write %#', async (response, expected) => {
    const { request } = respond(response);
    const gateway = createRetargetGateway(request);

    expect(
      await kindOf(gateway.updateAgent('agent_a', { provider: 'p', model: 'm' }, REVISION)),
    ).toBe(expected);
  });

  it('sends only provider, model and the precondition, whatever else the caller passes', async () => {
    const { request, calls } = respond({ status: 200, body: { id: 'agent_a' }, headers: APPLIED });
    const update = { provider: 'p', model: 'm', model_parameters: { model: 'm' } };
    const revision = { ...REVISION, extra: 'x' };

    await createRetargetGateway(request).updateAgent('agent_a', update, revision);

    expect(calls[0]).toEqual({
      method: 'PATCH',
      path: '/api/agents/agent_a',
      body: { provider: 'p', model: 'm', expected: REVISION },
    });
  });

  it('reads the agent a write is decided on, with the capability its server announced', async () => {
    const { request, calls } = respond(
      { status: 200, body: { id: 'agent_a' }, headers: { 'x-agent-precondition': 'supported' } },
      { status: 200, body: { id: 'agent_a' } },
      { status: 200, body: { id: 'agent_a' }, headers: APPLIED },
      { status: 404, body: {} },
    );
    const gateway = createRetargetGateway(request);

    expect(await gateway.readAgent('agent_a')).toEqual({
      agent: { id: 'agent_a' },
      preconditionSupported: true,
    });
    expect((await gateway.readAgent('agent_a')).preconditionSupported).toBe(false);
    expect((await gateway.readAgent('agent_a')).preconditionSupported).toBe(false);
    expect((await gateway.readAgent('agent_a')).agent).toBeNull();
    expect(calls.every((call) => call.method === 'GET' && call.path.endsWith('/expanded'))).toBe(
      true,
    );
  });

  it.each([
    [{ status: 403, body: {} }, 'rejected:http_403'],
    [{ status: 503, body: {} }, 'transient:http_503'],
    [new Error('reset'), 'transient:network'],
  ])('classifies a failed read before a write %#', async (response, expected) => {
    const { request } = respond(response);

    expect(await kindOf(createRetargetGateway(request).readAgent('agent_a'))).toBe(expected);
  });

  it('validates the served catalog', async () => {
    const { request } = respond(
      { status: 200, body: { openAI: ['a', 'b'] } },
      { status: 200, body: { openAI: 'a' } },
    );
    const reader = createRetargetReader(request);

    expect(await reader.getCatalog()).toEqual({ openAI: ['a', 'b'] });
    expect(await kindOf(reader.getCatalog())).toBe('rejected:unexpected_body');
  });

  it('refuses an id that would change the request path', async () => {
    const { request, calls } = respond();

    expect(await kindOf(createRetargetReader(request).getAgent('../models'))).toBe(
      'rejected:invalid_id',
    );
    expect(calls).toHaveLength(0);
  });
});
