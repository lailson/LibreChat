import type { AdminBalanceReceipt } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import {
  createBalanceAuditHandlers,
  reconcileBalanceAuditEntries,
  type BalanceAuditReconcileDeps,
} from './balanceAudit';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const NOW = new Date('2026-10-24T12:00:00Z');
const WINDOW_MS = 48 * 60 * 60_000;

function receipt(over: Partial<AdminBalanceReceipt> = {}): AdminBalanceReceipt {
  return {
    operationId: 'op-1',
    state: 'applied',
    requestedBy: { id: 'req-1', name: 'Operator', email: 'op@teste.local' },
    user: { id: 'user-1', email: 'user@teste.local' },
    deltaCredits: 5_000_000,
    balanceBefore: 1_000_000,
    balanceAfter: 6_000_000,
    balanceReserved: 0,
    balanceAvailable: 6_000_000,
    transactionId: 'tx-1',
    onBehalfOf: null,
    reason: 'carga inicial',
    decidedAt: new Date('2026-10-23T23:00:00Z'),
    ...over,
  } as AdminBalanceReceipt;
}

function makeDeps(
  pages: AdminBalanceReceipt[][],
  over: Partial<BalanceAuditReconcileDeps> = {},
): BalanceAuditReconcileDeps {
  let call = 0;
  return {
    listAppliedAdminBalanceAdjustments: jest.fn(() => {
      const page = pages[Math.min(call, pages.length - 1)];
      call += 1;
      return Promise.resolve(page);
    }),
    findAuditEntryByKey: jest.fn().mockResolvedValue(null),
    recordAuditEntry: jest.fn().mockResolvedValue({}),
    clock: () => NOW,
    ...over,
  };
}

function createReqRes(over: { user?: unknown; semUser?: boolean } = {}) {
  const req = {
    user: over.semUser
      ? undefined
      : (over.user ?? {
          _id: { toString: () => 'req-1' },
          id: 'req-1',
          email: 'op@teste.local',
          role: 'ADMIN',
          tenantId: 'tenant-1',
        }),
  } as unknown as ServerRequest;
  const status = jest.fn().mockReturnThis();
  const json = jest.fn();
  return { req, res: { status, json } as unknown as Response, status, json };
}

describe('reconcileBalanceAuditEntries', () => {
  it('writes a reconstructed balance.adjusted entry for an applied op with no audit entry', async () => {
    const deps = makeDeps([[receipt()]]);
    const result = await reconcileBalanceAuditEntries(deps, {
      requestedById: 'req-1',
      tenantId: 'tenant-1',
    });

    expect(result).toEqual({ verificados: 0, reconstruidos: 1, ignorados: 0 });
    expect(deps.recordAuditEntry).toHaveBeenCalledTimes(1);
    expect(deps.recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'balance.adjusted',
        outcome: 'success',
        severity: 'warning',
        actor: { type: 'user', id: 'req-1', name: 'req-1' },
        target: expect.objectContaining({ type: 'user', id: 'user-1' }),
        metadata: expect.objectContaining({
          reconstruida: true,
          operationId: 'op-1',
          deltaCredits: 5_000_000,
        }),
        idempotencyKey: 'op-1:decided',
        tenantId: 'tenant-1',
      }),
      { failClosed: true },
    );
  });
  it('reconstructs without personal data and inside the operation tenant', async () => {
    const logger = { error: jest.fn(), info: jest.fn() };
    const recordAuditEntry = jest.fn().mockResolvedValue({});
    const findAuditEntryByKey = jest.fn().mockResolvedValue(null);
    await reconcileBalanceAuditEntries(
      {
        listAppliedAdminBalanceAdjustments: jest
          .fn()
          .mockResolvedValue([receipt({ tenantId: 'op-tenant' })]),
        findAuditEntryByKey,
        recordAuditEntry,
        logger,
      } as unknown as BalanceAuditReconcileDeps,
      { requestedById: 'req-1', tenantId: 'caller-tenant', clock: () => NOW },
    );

    const entry = recordAuditEntry.mock.calls[0][0];
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain('op@teste.local');
    expect(serialized).not.toContain('user@teste.local');
    expect(serialized).not.toContain('Operator');
    expect(entry.actor).toEqual({ type: 'user', id: 'req-1', name: 'req-1' });
    expect(findAuditEntryByKey).toHaveBeenCalledWith(
      'op-tenant',
      'balance.adjusted',
      expect.any(String),
    );
  });

  it('counts an op whose audit entry already exists without writing', async () => {
    const deps = makeDeps([[receipt()]], {
      findAuditEntryByKey: jest.fn().mockResolvedValue({ id: 'entry-1' }),
    });
    const result = await reconcileBalanceAuditEntries(deps, {
      requestedById: 'req-1',
      tenantId: 'tenant-1',
    });

    expect(result).toEqual({ verificados: 1, reconstruidos: 0, ignorados: 0 });
    expect(deps.recordAuditEntry).not.toHaveBeenCalled();
  });

  it('counts ledger rows without an operationId as ignorados', async () => {
    const deps = makeDeps([[receipt({ operationId: undefined })]]);
    const result = await reconcileBalanceAuditEntries(deps, {
      requestedById: 'req-1',
      tenantId: 'tenant-1',
    });

    expect(result).toEqual({ verificados: 0, reconstruidos: 0, ignorados: 1 });
    expect(deps.findAuditEntryByKey).not.toHaveBeenCalled();
    expect(deps.recordAuditEntry).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run finds the entries the first one wrote', async () => {
    const findAuditEntryByKey = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: 'entry-1' });
    const deps = makeDeps([[receipt()]], { findAuditEntryByKey });

    const first = await reconcileBalanceAuditEntries(deps, { requestedById: 'req-1' });
    const second = await reconcileBalanceAuditEntries(deps, { requestedById: 'req-1' });

    expect(first.reconstruidos).toBe(1);
    expect(second).toEqual({ verificados: 1, reconstruidos: 0, ignorados: 0 });
  });

  it('windows the ledger read on the injected clock minus 48h', async () => {
    const deps = makeDeps([[receipt()]]);
    await reconcileBalanceAuditEntries(deps, { requestedById: 'req-1' });

    expect(deps.listAppliedAdminBalanceAdjustments).toHaveBeenCalledWith({
      requestedById: 'req-1',
      decidedSince: new Date(NOW.getTime() - WINDOW_MS),
      decidedUntil: NOW,
      limit: 500,
      afterDecidedAt: undefined,
      afterOperationId: undefined,
    });
  });

  it('fails closed: a rejected audit write surfaces instead of being swallowed', async () => {
    const deps = makeDeps([[receipt()]], {
      recordAuditEntry: jest.fn().mockRejectedValue(new Error('mongo down')),
    });

    await expect(reconcileBalanceAuditEntries(deps, { requestedById: 'req-1' })).rejects.toThrow(
      'mongo down',
    );
  });
});

describe('createBalanceAuditHandlers', () => {
  function handlerDeps(over: Partial<BalanceAuditReconcileDeps> = {}) {
    return makeDeps([[receipt()]], over);
  }

  it('refuses an unauthenticated caller with 401', async () => {
    const handlers = createBalanceAuditHandlers(handlerDeps());
    const { req, res, status } = createReqRes({ semUser: true });

    await handlers.reconcile(req, res);

    expect(status).toHaveBeenCalledWith(401);
  });

  it('returns the reconciliation result with 200', async () => {
    const handlers = createBalanceAuditHandlers(handlerDeps());
    const { req, res, status, json } = createReqRes();

    await handlers.reconcile(req, res);

    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ verificados: 0, reconstruidos: 1, ignorados: 0 });
  });

  it('maps a reconciliation failure to 500 without leaking the error', async () => {
    const handlers = createBalanceAuditHandlers(
      handlerDeps({
        listAppliedAdminBalanceAdjustments: jest.fn().mockRejectedValue(new Error('mongo down')),
      }),
    );
    const { req, res, status, json } = createReqRes();

    await handlers.reconcile(req, res);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ error: 'Failed to reconcile the audit trail' });
  });
});
