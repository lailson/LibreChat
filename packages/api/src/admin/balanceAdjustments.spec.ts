import { Types } from 'mongoose';
import type {
  AdminBalanceAdjustmentResult,
  AdminBalanceAdjustmentGate,
  AdminBalanceReceipt,
  AppConfig,
  IUser,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { AdminBalanceAdjustmentsDeps } from './balanceAdjustments';
import {
  createAdminBalanceAdjustmentsHandlers,
  DEFAULT_BALANCE_ADJUST_MAX_CREDITS,
  parseAdjustmentRequest,
  resolveMaxDeltaCredits,
} from './balanceAdjustments';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const OPERATION_ID = '3f1c2b9a-7d4e-4c1a-9b2f-8e6d5c4b3a21';
const userId = new Types.ObjectId();

function validBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operationId: OPERATION_ID,
    userId: userId.toString(),
    deltaCredits: 1000,
    reason: 'manual top-up',
    actor: { email: 'operador@capybaralabs.com.br', name: 'Operador' },
    ...over,
  };
}

function receipt(over: Partial<AdminBalanceReceipt> = {}): AdminBalanceReceipt {
  return {
    operationId: OPERATION_ID,
    state: 'applied',
    user: { id: userId.toString(), email: 'cliente@teste.local' },
    deltaCredits: 1000,
    reason: 'manual top-up',
    requestedBy: { id: 'service-account', email: 'dashboard-ops@capybaralabs.com.br' },
    onBehalfOf: { email: 'operador@capybaralabs.com.br' },
    replays: [],
    balanceBefore: 500,
    balanceAfter: 1500,
    balanceReserved: 0,
    balanceAvailable: 500,
    transactionId: new Types.ObjectId().toString(),
    ledgerRecorded: true,
    rejectCode: null,
    createdAt: new Date('2026-10-12T12:00:00Z').toISOString(),
    decidedAt: new Date('2026-10-12T12:00:01Z').toISOString(),
    voidReason: null,
    ...over,
  };
}

function createDeps(over: Partial<AdminBalanceAdjustmentsDeps> = {}): AdminBalanceAdjustmentsDeps {
  return {
    getAppConfig: jest.fn().mockResolvedValue({ balance: { enabled: true } } as AppConfig),
    findUser: jest
      .fn()
      .mockResolvedValue({ _id: userId, email: 'cliente@teste.local' } as unknown as IUser),
    applyAdminBalanceAdjustment: jest
      .fn()
      .mockResolvedValue({ ok: true, receipt: receipt(), replayed: false }),
    getAdminBalanceAdjustment: jest.fn().mockResolvedValue(null),
    listAppliedAdminBalanceAdjustments: jest.fn().mockResolvedValue([]),
    maxDeltaCredits: 1_000_000,
    ...over,
  };
}

function createReqRes(
  over: {
    body?: unknown;
    params?: Record<string, string>;
    query?: Record<string, string>;
    tenantId?: string;
  } = {},
) {
  const req = {
    body: over.body ?? {},
    params: over.params ?? {},
    query: over.query ?? {},
    user: {
      _id: new Types.ObjectId(),
      id: 'service',
      email: 'svc@teste.local',
      role: 'ADMIN',
      tenantId: over.tenantId,
    },
  } as unknown as ServerRequest;
  const json = jest.fn();
  const set = jest.fn();
  const chain = { json, set };
  set.mockReturnValue(chain);
  const status = jest.fn().mockReturnValue(chain);
  const res = { status, json } as unknown as Response;
  return { req, res, status, json, set };
}

describe('parseAdjustmentRequest', () => {
  const max = 1_000_000;

  it.each([
    ['body is not an object', 'nope'],
    ['operationId missing', validBody({ operationId: undefined })],
    ['operationId not a uuid', validBody({ operationId: 'abc' })],
    ['both userId and email', validBody({ email: 'cliente@teste.local' })],
    ['neither userId nor email', validBody({ userId: undefined })],
    ['userId not an ObjectId', validBody({ userId: 'not-an-id' })],
    ['email without @', validBody({ userId: undefined, email: 'cliente' })],
    ['delta zero', validBody({ deltaCredits: 0 })],
    ['delta fractional', validBody({ deltaCredits: 1.5 })],
    ['delta as string', validBody({ deltaCredits: '100' })],
    ['delta unsafe integer', validBody({ deltaCredits: Number.MAX_SAFE_INTEGER + 1 })],
    ['reason too short after trim', validBody({ reason: '   abc    ' })],
    ['reason too long', validBody({ reason: 'x'.repeat(301) })],
    ['reason missing', validBody({ reason: undefined })],
    ['actor not an object', validBody({ actor: 'operador' })],
    ['actor without email', validBody({ actor: { name: 'Operador' } })],
    ['actor name not a string', validBody({ actor: { email: 'a@b.c', name: 42 } })],
  ])('rejects: %s', (_label, body) => {
    expect(parseAdjustmentRequest(body).ok).toBe(false);
  });

  it('accepts a debit at the ceiling, trims the reason and normalizes the id', () => {
    const parsed = parseAdjustmentRequest(
      validBody({
        operationId: OPERATION_ID.toUpperCase(),
        deltaCredits: -max,
        reason: '  refund of a double charge  ',
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        operationId: OPERATION_ID,
        target: { userId: userId.toString() },
        deltaCredits: -max,
        reason: 'refund of a double charge',
        onBehalfOf: { email: 'operador@capybaralabs.com.br', name: 'Operador' },
      },
    });
  });

  it('accepts an email target instead of userId', () => {
    const parsed = parseAdjustmentRequest(
      validBody({ userId: undefined, email: ' Cliente@Teste.local ' }),
    );
    expect(parsed.ok && parsed.value.target).toEqual({ email: 'Cliente@Teste.local' });
  });
});

describe('resolveMaxDeltaCredits', () => {
  it('defaults to 100,000,000 and accepts a positive integer override', () => {
    expect(resolveMaxDeltaCredits(undefined)).toBe(DEFAULT_BALANCE_ADJUST_MAX_CREDITS);
    expect(DEFAULT_BALANCE_ADJUST_MAX_CREDITS).toBe(100_000_000);
    expect(resolveMaxDeltaCredits('5000')).toBe(5000);
    expect(resolveMaxDeltaCredits('-1')).toBe(DEFAULT_BALANCE_ADJUST_MAX_CREDITS);
    expect(resolveMaxDeltaCredits('abc')).toBe(DEFAULT_BALANCE_ADJUST_MAX_CREDITS);
  });
});

describe('createAdjustment', () => {
  it('400 on invalid input, without touching config, users or balance', async () => {
    const deps = createDeps();
    const { req, res, status, json } = createReqRes({ body: validBody({ deltaCredits: 0 }) });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    expect(deps.getAppConfig).not.toHaveBeenCalled();
    expect(deps.applyAdminBalanceAdjustment).not.toHaveBeenCalled();
  });

  /** The gate the handler hands to the data layer, captured from the last call. */
  function gateOf(deps: AdminBalanceAdjustmentsDeps): AdminBalanceAdjustmentGate {
    const calls = (deps.applyAdminBalanceAdjustment as jest.Mock).mock.calls;
    return calls[calls.length - 1][1] as AdminBalanceAdjustmentGate;
  }

  it('passes the target, the trimmed request and the caller in one call, with no read of its own', async () => {
    const deps = createDeps();
    const { req, res } = createReqRes({
      body: validBody({ reason: '  manual top-up ', userId: userId.toString().toUpperCase() }),
    });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(deps.getAdminBalanceAdjustment).not.toHaveBeenCalled();
    expect(deps.findUser).not.toHaveBeenCalled();
    expect(deps.getAppConfig).not.toHaveBeenCalled();
    expect(deps.applyAdminBalanceAdjustment).toHaveBeenCalledWith(
      {
        operationId: OPERATION_ID,
        target: { userId: userId.toString() },
        deltaCredits: 1000,
        reason: 'manual top-up',
        requestedBy: {
          id: (req.user?._id as Types.ObjectId).toString(),
          email: 'svc@teste.local',
        },
        onBehalfOf: { email: 'operador@capybaralabs.com.br', name: 'Operador' },
      },
      expect.objectContaining({
        resolveUser: expect.any(Function),
        checkFirstDecision: expect.any(Function),
      }),
    );
  });

  it('the gate checks the ceiling, then the balance switch of the caller tenant', async () => {
    const open = createDeps();
    await createAdminBalanceAdjustmentsHandlers(open).createAdjustment(
      createReqRes({ body: validBody(), tenantId: 't1' }).req,
      createReqRes().res,
    );
    expect(await gateOf(open).checkFirstDecision()).toBeNull();
    expect(open.getAppConfig).toHaveBeenCalledWith({ tenantId: 't1' });

    const disabled = createDeps({ getAppConfig: jest.fn().mockResolvedValue({} as AppConfig) });
    await createAdminBalanceAdjustmentsHandlers(disabled).createAdjustment(
      createReqRes({ body: validBody() }).req,
      createReqRes().res,
    );
    expect(await gateOf(disabled).checkFirstDecision()).toBe('BALANCE_DISABLED');

    const above = createDeps();
    await createAdminBalanceAdjustmentsHandlers(above).createAdjustment(
      createReqRes({ body: validBody({ deltaCredits: -1_000_001 }) }).req,
      createReqRes().res,
    );
    expect(await gateOf(above).checkFirstDecision()).toBe('DELTA_ABOVE_CEILING');
    expect(above.getAppConfig).not.toHaveBeenCalled();
  });

  it('the gate resolves users by id or e-mail', async () => {
    const deps = createDeps();
    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(
      createReqRes({ body: validBody() }).req,
      createReqRes().res,
    );
    const gate = gateOf(deps);

    expect(await gate.resolveUser({ email: 'cliente@teste.local' })).toEqual({
      id: userId.toString(),
      email: 'cliente@teste.local',
    });
    expect(deps.findUser).toHaveBeenCalledWith({ email: 'cliente@teste.local' }, '_id email');
    (deps.findUser as jest.Mock).mockResolvedValueOnce(null);
    expect(await gate.resolveUser({ userId: userId.toString() })).toBeNull();
  });

  it('accepts a request without actor: the audited actor is the caller', async () => {
    const deps = createDeps();
    const { req, res, status } = createReqRes({ body: validBody({ actor: undefined }) });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(status).toHaveBeenCalledWith(201);
    expect(deps.applyAdminBalanceAdjustment).toHaveBeenCalledWith(
      expect.objectContaining({ onBehalfOf: undefined, requestedBy: expect.any(Object) }),
      expect.anything(),
    );
  });

  const rejected = receipt({
    state: 'rejected',
    rejectCode: 'INSUFFICIENT_BALANCE',
    deltaCredits: -800,
    balanceBefore: 600,
    balanceAfter: 600,
    balanceReserved: 250,
    balanceAvailable: 350,
    ledgerRecorded: false,
  });

  it.each<[string, number, AdminBalanceAdjustmentResult, Record<string, unknown>]>([
    [
      'applied',
      201,
      { ok: true, receipt: receipt(), replayed: false },
      { state: 'applied', replayed: false },
    ],
    [
      'replay of an applied operation',
      200,
      { ok: true, receipt: receipt(), replayed: true },
      { state: 'applied', replayed: true },
    ],
    [
      'insufficient balance',
      422,
      { ok: true, receipt: rejected, replayed: false },
      {
        code: 'INSUFFICIENT_BALANCE',
        state: 'rejected',
        replayed: false,
        tokenCredits: 600,
        reservedCredits: 250,
        available: 350,
        error:
          'Debit exceeds the available balance (balance 600, reserved 250); nothing was debited',
      },
    ],
    [
      'replay of an insufficient-balance rejection',
      422,
      { ok: true, receipt: rejected, replayed: true },
      { code: 'INSUFFICIENT_BALANCE', state: 'rejected', replayed: true, tokenCredits: 600 },
    ],
    [
      'recorded rejection of a null balance',
      409,
      {
        ok: true,
        receipt: receipt({
          state: 'rejected',
          rejectCode: 'BALANCE_INVALID',
          balanceBefore: null,
          balanceAfter: null,
        }),
        replayed: false,
      },
      {
        code: 'BALANCE_INVALID',
        state: 'rejected',
        replayed: false,
        error: expect.stringContaining('The balance is not a usable number'),
      },
    ],
    [
      'replay of a recorded null-balance rejection',
      409,
      {
        ok: true,
        receipt: receipt({
          state: 'rejected',
          rejectCode: 'BALANCE_INVALID',
          balanceBefore: null,
          balanceAfter: null,
        }),
        replayed: true,
      },
      { code: 'BALANCE_INVALID', state: 'rejected', replayed: true },
    ],
    [
      'rejection caused by unreadable reserved credits',
      409,
      {
        ok: true,
        receipt: receipt({
          state: 'rejected',
          rejectCode: 'BALANCE_INVALID',
          balanceBefore: 600,
          balanceAfter: 600,
          balanceReserved: null,
          balanceAvailable: null,
        }),
        replayed: false,
      },
      {
        code: 'BALANCE_INVALID',
        field: 'reservedCredits',
        tokenCredits: 600,
        reservedCredits: null,
        error:
          'The reserved credits on this balance cannot be trusted (not a usable number, or below the reservations in flight; balance 600); nothing was changed',
      },
    ],
    [
      'multiple balance documents',
      409,
      { ok: false, code: 'MULTIPLE_BALANCES' },
      { code: 'MULTIPLE_BALANCES' },
    ],
    ['conflict', 409, { ok: false, code: 'OPERATION_CONFLICT' }, { code: 'OPERATION_CONFLICT' }],
    ['ceiling', 400, { ok: false, code: 'DELTA_ABOVE_CEILING' }, { code: 'DELTA_ABOVE_CEILING' }],
    ['unknown user', 404, { ok: false, code: 'USER_NOT_FOUND' }, { code: 'USER_NOT_FOUND' }],
    [
      'balance disabled',
      409,
      { ok: false, code: 'BALANCE_DISABLED' },
      { code: 'BALANCE_DISABLED' },
    ],
    [
      'balance not initialized',
      409,
      { ok: false, code: 'BALANCE_NOT_INITIALIZED' },
      { code: 'BALANCE_NOT_INITIALIZED' },
    ],
    ['outcome unknown', 503, { ok: false, code: 'OUTCOME_UNKNOWN' }, { code: 'OUTCOME_UNKNOWN' }],
    [
      'service unavailable before anything was written',
      503,
      { ok: false, code: 'SERVICE_UNAVAILABLE' },
      {
        code: 'SERVICE_UNAVAILABLE',
        error: expect.stringContaining('This request recorded nothing'),
      },
    ],
    [
      'schema rejection before the server',
      400,
      { ok: false, code: 'INVALID_REQUEST', field: 'requestedBy.id' },
      { code: 'INVALID_REQUEST', field: 'requestedBy.id' },
    ],
    [
      'recorded MARKER_LIMIT',
      409,
      {
        ok: true,
        receipt: receipt({ state: 'rejected', rejectCode: 'MARKER_LIMIT' }),
        replayed: false,
      },
      { code: 'MARKER_LIMIT', state: 'rejected' },
    ],
    [
      'void operation',
      409,
      {
        ok: true,
        receipt: receipt({ state: 'void', voidReason: 'BALANCE_DELETED', transactionId: null }),
        replayed: true,
      },
      { code: 'OPERATION_VOID', state: 'void', voidReason: 'BALANCE_DELETED' },
    ],
    [
      'still pending',
      503,
      { ok: true, receipt: receipt({ state: 'pending' }), replayed: true },
      { code: 'OUTCOME_UNKNOWN', state: 'pending' },
    ],
    [
      'applied with the ledger still being written',
      201,
      { ok: true, receipt: receipt({ ledgerRecorded: false }), replayed: false },
      { state: 'applied', ledgerRecorded: false },
    ],
  ])('maps %s to %i', async (_label, expectedStatus, result, expectedBody) => {
    const deps = createDeps({ applyAdminBalanceAdjustment: jest.fn().mockResolvedValue(result) });
    const { req, res, status, json } = createReqRes({ body: validBody() });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(status).toHaveBeenCalledWith(expectedStatus);
    expect(json).toHaveBeenCalledWith(expect.objectContaining(expectedBody));
  });

  it('every 503 carries Retry-After', async () => {
    for (const result of [
      { ok: false, code: 'OUTCOME_UNKNOWN' },
      { ok: false, code: 'SERVICE_UNAVAILABLE' },
      { ok: true, receipt: receipt({ state: 'pending' }), replayed: true },
    ]) {
      const deps = createDeps({ applyAdminBalanceAdjustment: jest.fn().mockResolvedValue(result) });
      const { req, res, status, set } = createReqRes({ body: validBody() });
      await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);
      expect(status).toHaveBeenCalledWith(503);
      expect(set).toHaveBeenCalledWith('Retry-After', '2');
    }
  });

  it('503 OUTCOME_UNKNOWN when the data layer throws', async () => {
    const deps = createDeps({
      applyAdminBalanceAdjustment: jest.fn().mockRejectedValue(new Error('socket closed')),
    });
    const { req, res, status, json } = createReqRes({ body: validBody() });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'OUTCOME_UNKNOWN' }));
  });
});

describe('getAdjustment', () => {
  it('200 with the receipt', async () => {
    const stored = receipt();
    const deps = createDeps({ getAdminBalanceAdjustment: jest.fn().mockResolvedValue(stored) });
    const { req, res, status, json } = createReqRes({ params: { operationId: OPERATION_ID } });

    await createAdminBalanceAdjustmentsHandlers(deps).getAdjustment(req, res);

    expect(deps.getAdminBalanceAdjustment).toHaveBeenCalledWith(OPERATION_ID);
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith(stored);
  });

  it('404 OPERATION_NOT_FOUND for an unknown id and 400 for a malformed one', async () => {
    const deps = createDeps({ getAdminBalanceAdjustment: jest.fn().mockResolvedValue(null) });
    const handlers = createAdminBalanceAdjustmentsHandlers(deps);

    const missing = createReqRes({ params: { operationId: OPERATION_ID } });
    await handlers.getAdjustment(missing.req, missing.res);
    expect(missing.status).toHaveBeenCalledWith(404);
    expect(missing.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'OPERATION_NOT_FOUND' }),
    );

    const malformed = createReqRes({ params: { operationId: 'capabilities-ish' } });
    await handlers.getAdjustment(malformed.req, malformed.res);
    expect(malformed.status).toHaveBeenCalledWith(400);
  });
});

describe('listAdjustments', () => {
  const decidedSince = '2026-10-21T00:00:00.000Z';

  it("lists the caller's applied operations from decidedSince", async () => {
    const stored = [receipt()];
    const deps = createDeps({
      listAppliedAdminBalanceAdjustments: jest.fn().mockResolvedValue(stored),
    });
    const { req, res, status, json } = createReqRes({ query: { decidedSince, limit: '50' } });

    await createAdminBalanceAdjustmentsHandlers(deps).listAdjustments(req, res);

    expect(deps.listAppliedAdminBalanceAdjustments).toHaveBeenCalledWith({
      requestedById: (req.user?._id as Types.ObjectId).toString(),
      decidedSince: new Date(decidedSince),
      limit: 50,
    });
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ operations: stored, limit: 50 });
  });

  it.each([
    ['decidedSince missing', {}],
    ['decidedSince not a date', { decidedSince: 'yesterday' }],
    ['limit zero', { decidedSince, limit: '0' }],
    ['limit above the cap', { decidedSince, limit: '501' }],
    ['limit not an integer', { decidedSince, limit: '1.5' }],
  ])('400 INVALID_REQUEST when %s', async (_label, query) => {
    const deps = createDeps();
    const { req, res, status, json } = createReqRes({ query });

    await createAdminBalanceAdjustmentsHandlers(deps).listAdjustments(req, res);

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    expect(deps.listAppliedAdminBalanceAdjustments).not.toHaveBeenCalled();
  });

  it('500 without the error text when the read fails', async () => {
    const deps = createDeps({
      listAppliedAdminBalanceAdjustments: jest.fn().mockRejectedValue(new Error('mongo down')),
    });
    const { req, res, status, json } = createReqRes({ query: { decidedSince } });

    await createAdminBalanceAdjustmentsHandlers(deps).listAdjustments(req, res);

    expect(status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(json.mock.calls)).not.toContain('mongo down');
  });
});

describe('getCapabilities', () => {
  it('reports version, balance switch and ceiling', async () => {
    const deps = createDeps();
    const { req, res, status, json } = createReqRes();

    await createAdminBalanceAdjustmentsHandlers(deps).getCapabilities(req, res);

    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({
      version: 1,
      balanceEnabled: true,
      maxDeltaCredits: 1_000_000,
    });
  });
});
