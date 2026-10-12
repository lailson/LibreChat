import { Types } from 'mongoose';
import type {
  AdminBalanceAdjustmentResult,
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
    transactionId: new Types.ObjectId().toString(),
    ledgerRecorded: true,
    rejectCode: null,
    createdAt: new Date('2026-10-12T12:00:00Z').toISOString(),
    decidedAt: new Date('2026-10-12T12:00:01Z').toISOString(),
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
    maxDeltaCredits: 1_000_000,
    ...over,
  };
}

function createReqRes(
  over: { body?: unknown; params?: Record<string, string>; tenantId?: string } = {},
) {
  const req = {
    body: over.body ?? {},
    params: over.params ?? {},
    query: {},
    user: {
      _id: new Types.ObjectId(),
      id: 'service',
      email: 'svc@teste.local',
      role: 'ADMIN',
      tenantId: over.tenantId,
    },
  } as unknown as ServerRequest;
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status, json } as unknown as Response;
  return { req, res, status, json };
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

  it('409 BALANCE_DISABLED when balance is off, without writing', async () => {
    const deps = createDeps({ getAppConfig: jest.fn().mockResolvedValue({} as AppConfig) });
    const { req, res, status, json } = createReqRes({ body: validBody(), tenantId: 't1' });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(deps.getAppConfig).toHaveBeenCalledWith({ tenantId: 't1' });
    expect(status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'BALANCE_DISABLED' }));
    expect(deps.findUser).not.toHaveBeenCalled();
    expect(deps.applyAdminBalanceAdjustment).not.toHaveBeenCalled();
  });

  it('404 USER_NOT_FOUND without writing', async () => {
    const deps = createDeps({ findUser: jest.fn().mockResolvedValue(null) });
    const { req, res, status, json } = createReqRes({
      body: validBody({ userId: undefined, email: 'ninguem@teste.local' }),
    });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(deps.findUser).toHaveBeenCalledWith({ email: 'ninguem@teste.local' }, '_id email');
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'USER_NOT_FOUND' }));
    expect(deps.applyAdminBalanceAdjustment).not.toHaveBeenCalled();
  });

  it('passes the resolved user, the trimmed request and the caller to the data layer', async () => {
    const deps = createDeps();
    const { req, res } = createReqRes({ body: validBody({ reason: '  manual top-up ' }) });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(deps.applyAdminBalanceAdjustment).toHaveBeenCalledWith({
      operationId: OPERATION_ID,
      userId: userId.toString(),
      userEmail: 'cliente@teste.local',
      deltaCredits: 1000,
      reason: 'manual top-up',
      requestedBy: { id: (req.user?._id as Types.ObjectId).toString(), email: 'svc@teste.local' },
      onBehalfOf: { email: 'operador@capybaralabs.com.br', name: 'Operador' },
    });
  });

  it('accepts a request without actor: the audited actor is the caller', async () => {
    const deps = createDeps();
    const { req, res, status } = createReqRes({ body: validBody({ actor: undefined }) });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(status).toHaveBeenCalledWith(201);
    expect(deps.applyAdminBalanceAdjustment).toHaveBeenCalledWith(
      expect.objectContaining({ onBehalfOf: undefined, requestedBy: expect.any(Object) }),
    );
  });

  const rejected = receipt({
    state: 'rejected',
    rejectCode: 'INSUFFICIENT_BALANCE',
    deltaCredits: -800,
    balanceBefore: 600,
    balanceAfter: 600,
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
        receipt: receipt({ state: 'rejected', rejectCode: 'BALANCE_INVALID' }),
        replayed: false,
      },
      { code: 'BALANCE_INVALID', state: 'rejected', replayed: false },
    ],
    [
      'replay of a recorded null-balance rejection',
      409,
      {
        ok: true,
        receipt: receipt({ state: 'rejected', rejectCode: 'BALANCE_INVALID' }),
        replayed: true,
      },
      { code: 'BALANCE_INVALID', state: 'rejected', replayed: true },
    ],
    [
      'multiple balance documents',
      409,
      { ok: false, code: 'MULTIPLE_BALANCES' },
      { code: 'MULTIPLE_BALANCES' },
    ],
    ['conflict', 409, { ok: false, code: 'OPERATION_CONFLICT' }, { code: 'OPERATION_CONFLICT' }],
    [
      'balance not initialized',
      409,
      { ok: false, code: 'BALANCE_NOT_INITIALIZED' },
      { code: 'BALANCE_NOT_INITIALIZED' },
    ],
    ['outcome unknown', 503, { ok: false, code: 'OUTCOME_UNKNOWN' }, { code: 'OUTCOME_UNKNOWN' }],
    ...(['BALANCE_REPLACED', 'BALANCE_REMOVED'] as const).map(
      (code): [string, number, AdminBalanceAdjustmentResult, Record<string, unknown>] => [
        `recorded ${code}`,
        409,
        { ok: true, receipt: receipt({ state: 'rejected', rejectCode: code }), replayed: true },
        { code, state: 'rejected', replayed: true },
      ],
    ),
  ])('maps %s to %i', async (_label, expectedStatus, result, expectedBody) => {
    const deps = createDeps({ applyAdminBalanceAdjustment: jest.fn().mockResolvedValue(result) });
    const { req, res, status, json } = createReqRes({ body: validBody() });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(status).toHaveBeenCalledWith(expectedStatus);
    expect(json).toHaveBeenCalledWith(expect.objectContaining(expectedBody));
  });

  it('400 for a new operation above the ceiling, without writing', async () => {
    const deps = createDeps();
    const { req, res, status } = createReqRes({ body: validBody({ deltaCredits: -1_000_001 }) });

    await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

    expect(status).toHaveBeenCalledWith(400);
    expect(deps.applyAdminBalanceAdjustment).not.toHaveBeenCalled();
  });

  describe('an existing operation answers from itself, whatever the current state', () => {
    const stored = receipt({ deltaCredits: 5_000_000 });
    const existingDeps = () =>
      createDeps({
        getAppConfig: jest.fn().mockResolvedValue({} as AppConfig),
        findUser: jest.fn().mockResolvedValue(null),
        getAdminBalanceAdjustment: jest.fn().mockResolvedValue(stored),
        applyAdminBalanceAdjustment: jest
          .fn()
          .mockResolvedValue({ ok: true, receipt: stored, replayed: true }),
      });

    it('replays with balance disabled, the user gone and the ceiling lowered', async () => {
      const deps = existingDeps();
      const { req, res, status } = createReqRes({
        body: validBody({ deltaCredits: 5_000_000 }),
      });

      await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.getAppConfig).not.toHaveBeenCalled();
      expect(deps.findUser).not.toHaveBeenCalled();
      expect(deps.applyAdminBalanceAdjustment).toHaveBeenCalledWith(
        expect.objectContaining({ userId: userId.toString(), deltaCredits: 5_000_000 }),
      );
    });

    it('resolves an email target against the operation, and a different email is a conflict', async () => {
      const deps = existingDeps();
      const same = createReqRes({
        body: validBody({
          userId: undefined,
          email: 'CLIENTE@teste.local',
          deltaCredits: 5_000_000,
        }),
      });
      await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(same.req, same.res);
      expect(same.status).toHaveBeenCalledWith(200);

      const other = createReqRes({
        body: validBody({ userId: undefined, email: 'outro@teste.local', deltaCredits: 5_000_000 }),
      });
      await createAdminBalanceAdjustmentsHandlers(deps).createAdjustment(other.req, other.res);
      expect(other.status).toHaveBeenCalledWith(409);
      expect(other.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'OPERATION_CONFLICT' }),
      );
    });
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
