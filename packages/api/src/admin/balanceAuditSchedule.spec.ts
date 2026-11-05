/**
 * The scheduled reconcile wired to the real data-schemas methods on a standalone Mongo (production
 * has no replica set): the scheduler fires every second, and the test watches it rebuild the one
 * audit entry that went missing while leaving alone the one the outbox still owes.
 */
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, runAsSystem, tenantStorage } from '@librechat/data-schemas';
import type { TBalanceAuditReconcileConfig } from 'librechat-data-provider';
import type { AdminBalanceAdjustmentGate } from '@librechat/data-schemas';
import type { BalanceAuditScheduleDeps, BalanceAuditRunReport } from './balanceAuditSchedule';
import {
  WINDOW_SLACK_MS,
  startBalanceAuditSchedule,
  runBalanceAuditReconcile,
} from './balanceAuditSchedule';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const EVERY_SECOND: TBalanceAuditReconcileConfig = {
  enabled: true,
  schedule: '* * * * * *',
  timezone: 'UTC',
  windowHours: 1,
};

const gate: AdminBalanceAdjustmentGate = {
  resolveUser: async (target) =>
    'userId' in target ? { id: target.userId, email: 'cliente@teste.local' } : null,
  checkFirstDecision: async () => null,
};

function quietLogger() {
  return { info: jest.fn(), error: jest.fn() };
}

describe('balance audit schedule — real data layer', () => {
  let server: MongoMemoryServer;
  let methods: ReturnType<typeof createMethods>;
  let job: ReturnType<typeof startBalanceAuditSchedule> = null;

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    await mongoose.models.AdminBalanceOperation.syncIndexes();
    methods = createMethods(mongoose);
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  beforeEach(async () => {
    /** AuditLog is append-only through the model, so the test clears the raw collection. */
    await runAsSystem(async () =>
      Promise.all([
        ...['Balance', 'AdminBalanceOperation', 'Transaction'].map((name) =>
          mongoose.models[name].deleteMany({}),
        ),
        mongoose.models.AuditLog.collection.deleteMany({}),
      ]),
    );
  });

  /** stop() does not cancel a pass already running: wait for it, or the next test's cleanup and
   *  assertions race the leftover pass's reads and writes. */
  async function stopAndDrain(running: ReturnType<typeof startBalanceAuditSchedule>) {
    running?.stop();
    const deadline = Date.now() + 10_000;
    while (running?.isBusy() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  afterEach(async () => {
    await stopAndDrain(job);
    job = null;
  });

  function deps(logger = quietLogger()): BalanceAuditScheduleDeps {
    return {
      listAdminBalanceAuditRequesters: methods.listAdminBalanceAuditRequesters,
      listAppliedAdminBalanceAdjustments: methods.listAppliedAdminBalanceAdjustments,
      findAuditEntryByKey: methods.findAuditEntryByKey,
      recordAuditEntry: methods.recordAuditEntry,
      runAsSystem,
      isLeader: async () => true,
      logger,
    };
  }

  async function applied(userId: string, deltaCredits: number): Promise<string> {
    const operationId = randomUUID();
    await methods.applyAdminBalanceAdjustment(
      {
        operationId,
        target: { userId },
        deltaCredits,
        reason: 'recarga manual',
        requestedBy: { id: 'admin-1', email: 'admin@teste.local' },
        onBehalfOf: { email: 'operador@teste.local', name: 'Operador' },
      },
      gate,
    );
    return operationId;
  }

  function auditsOf(operationId: string) {
    return mongoose.models.AuditLog.find({
      action: 'balance.adjusted',
      'metadata.operationId': operationId,
    }).lean<Array<{ severity: string; metadata: Record<string, unknown> }>>();
  }

  /** Three applied top-ups: one whose audit entry was lost, one intact, one the outbox owes. */
  async function pendingState() {
    const userId = new mongoose.Types.ObjectId().toString();
    await mongoose.models.Balance.create({ user: userId, tokenCredits: 0 });
    const lost = await applied(userId, 100);
    const intact = await applied(userId, 200);
    const owed = await applied(userId, 300);
    const AuditLog = mongoose.models.AuditLog.collection;
    await AuditLog.deleteMany({ 'metadata.operationId': { $in: [lost, owed] } });
    await mongoose.models.AdminBalanceOperation.updateOne({ _id: owed }, { auditDue: true });
    return { lost, intact, owed };
  }

  it('reconstructs each operation in its own tenant audit chain', async () => {
    const operations: Array<{ tenantId: string; operationId: string }> = [];
    for (const tenantId of ['tenant-a', 'tenant-b']) {
      const userId = new mongoose.Types.ObjectId().toString();
      const operationId = await tenantStorage.run({ tenantId }, async () => {
        await mongoose.models.Balance.create({ user: userId, tokenCredits: 0 });
        return applied(userId, 100);
      });
      operations.push({ tenantId, operationId });
    }
    await mongoose.models.AuditLog.collection.deleteMany({});
    const report = await runAsSystem(() =>
      runBalanceAuditReconcile(deps(), { windowMs: 48 * 60 * 60_000 }),
    );
    expect(report).toMatchObject({ reconstruidos: 2, erros: 0 });
    const entries = await mongoose.models.AuditLog.collection
      .find({ action: 'balance.adjusted' })
      .toArray();
    for (const { tenantId, operationId } of operations) {
      expect(entries.filter((entry) => entry.metadata?.operationId === operationId)).toMatchObject([
        { tenantId, metadata: { operationId, reconstruida: true } },
      ]);
    }
  });

  it('retries a poisoned operation without starving later operations or losing error counts', async () => {
    const { lost, intact } = await pendingState();
    await mongoose.models.AuditLog.collection.deleteMany({ 'metadata.operationId': intact });
    const d = deps();
    const append = d.recordAuditEntry;
    d.recordAuditEntry = async (input, options) => {
      if (input.metadata?.operationId === lost) {
        throw new Error('private@example.com');
      }
      return append(input, options);
    };
    const first = await runAsSystem(() =>
      runBalanceAuditReconcile(d, { windowMs: 48 * 60 * 60_000 }),
    );
    expect(first).toMatchObject({ reconstruidos: 1, verificados: 0, erros: 1, pulados: 1 });
    expect(await auditsOf(lost)).toHaveLength(0);
    expect(await auditsOf(intact)).toHaveLength(1);
    const repeated = await runAsSystem(() =>
      runBalanceAuditReconcile(d, { windowMs: 48 * 60 * 60_000 }),
    );
    expect(repeated).toMatchObject({ reconstruidos: 0, verificados: 1, erros: 1 });
    const second = await runAsSystem(() =>
      runBalanceAuditReconcile(deps(), { windowMs: 48 * 60 * 60_000 }),
    );
    expect(second).toMatchObject({ reconstruidos: 1, verificados: 1, erros: 0 });
    expect(await auditsOf(lost)).toHaveLength(1);
    expect(await auditsOf(intact)).toHaveLength(1);
  });

  it('rebuilds the missing entry on its own schedule and leaves the outbox its share', async () => {
    const { lost, intact, owed } = await pendingState();
    expect(await auditsOf(lost)).toHaveLength(0);
    const logger = quietLogger();

    job = startBalanceAuditSchedule(EVERY_SECOND, deps(logger));
    expect(job).not.toBeNull();
    const deadline = Date.now() + 10_000;
    while (!logger.info.mock.calls.some(([message]) => message.includes('run done'))) {
      if (Date.now() > deadline) {
        throw new Error('the scheduled run never finished');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await stopAndDrain(job);

    const [rebuilt] = await auditsOf(lost);
    expect(rebuilt).toMatchObject({
      severity: 'warning',
      metadata: expect.objectContaining({ reconstruida: true, operationId: lost }),
    });
    expect(await auditsOf(lost)).toHaveLength(1);
    expect(await auditsOf(intact)).toHaveLength(1);
    expect((await auditsOf(intact))[0].metadata.reconstruida).toBeUndefined();
    expect(await auditsOf(owed)).toHaveLength(0);

    const [, report] = logger.info.mock.calls.find(([message]) => message.includes('run done'));
    expect(report).toMatchObject({
      requesters: 1,
      verificados: 1,
      reconstruidos: 1,
      ignorados: 0,
      pulados: 1,
      erros: 0,
    });
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('@teste.local');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('a second pass over the same window writes nothing', async () => {
    const { lost } = await pendingState();
    const first = await runAsSystem(() =>
      runBalanceAuditReconcile(deps(), { windowMs: 60 * 60_000 }),
    );
    const second = await runAsSystem(() =>
      runBalanceAuditReconcile(deps(), { windowMs: 60 * 60_000 }),
    );

    expect(first.reconstruidos).toBe(1);
    expect(second).toMatchObject({ verificados: 2, reconstruidos: 0, pulados: 1, erros: 0 });
    expect(await auditsOf(lost)).toHaveLength(1);
  });
});

describe('startBalanceAuditSchedule', () => {
  function fakeDeps(over: Partial<BalanceAuditScheduleDeps> = {}): BalanceAuditScheduleDeps {
    return {
      listAdminBalanceAuditRequesters: jest.fn().mockResolvedValue([]),
      listAppliedAdminBalanceAdjustments: jest.fn().mockResolvedValue([]),
      findAuditEntryByKey: jest.fn().mockResolvedValue(null),
      recordAuditEntry: jest.fn().mockResolvedValue({}),
      runAsSystem: (fn) => fn(),
      isLeader: jest.fn().mockResolvedValue(true),
      logger: quietLogger(),
      ...over,
    };
  }

  async function firstPass(d: BalanceAuditScheduleDeps, done: () => boolean) {
    const job = startBalanceAuditSchedule(EVERY_SECOND, d);
    const deadline = Date.now() + 5_000;
    try {
      while (!done()) {
        if (Date.now() > deadline) {
          throw new Error('no pass ran');
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      job?.stop();
    }
  }

  it.each([
    ['absent', undefined],
    ['disabled', { ...EVERY_SECOND, enabled: false }],
  ])('schedules nothing when the config is %s', (_name, config) => {
    const d = fakeDeps();
    expect(startBalanceAuditSchedule(config, d)).toBeNull();
    expect(d.logger.info).toHaveBeenCalledWith(expect.stringContaining('Disabled'));
  });

  it('applies the defaults the loader leaves out of a bare `enabled: true`', () => {
    const d = fakeDeps();
    const job = startBalanceAuditSchedule({ enabled: true }, d);
    try {
      expect(job?.getPattern()).toBe('0 4 * * *');
      expect(d.logger.info).toHaveBeenCalledWith(
        '[balanceAuditSchedule] Scheduled',
        expect.objectContaining({ timezone: 'America/Sao_Paulo', windowHours: 48 }),
      );
      /* Guard against the double offset: the expression is São Paulo wall clock, so 04:00
         local is 07:00Z — not 04:00Z (read as UTC) nor 10:00Z (offset applied twice). */
      const next = job?.nextRun(new Date('2026-10-27T12:00:00Z'))?.toISOString();
      expect(next).toBe('2026-10-28T07:00:00.000Z');
      expect(next).not.toBe('2026-10-28T04:00:00.000Z');
      expect(next).not.toBe('2026-10-28T10:00:00.000Z');
      expect(job?.nextRun(new Date('2026-10-28T06:59:59Z'))?.toISOString()).toBe(
        '2026-10-28T07:00:00.000Z',
      );
    } finally {
      job?.stop();
    }
  });

  it('reads the expression in the configured timezone, whatever the host timezone', () => {
    const job = startBalanceAuditSchedule({ enabled: true, timezone: 'UTC' }, fakeDeps());
    try {
      expect(job?.nextRun(new Date('2026-10-27T12:00:00Z'))?.toISOString()).toBe(
        '2026-10-28T04:00:00.000Z',
      );
    } finally {
      job?.stop();
    }
  });

  it('an invalid schedule disables the job instead of failing the boot', () => {
    const d = fakeDeps();
    expect(startBalanceAuditSchedule({ enabled: true, schedule: 'every day' }, d)).toBeNull();
    expect(d.logger.error).toHaveBeenCalledWith(
      '[balanceAuditSchedule] Not scheduled: invalid schedule or timezone',
      expect.anything(),
    );
  });

  it('an unknown timezone disables the job instead of failing the boot', () => {
    const d = fakeDeps();
    expect(startBalanceAuditSchedule({ enabled: true, timezone: 'America/Sao Paulo' }, d)).toBe(
      null,
    );
    expect(d.logger.error).toHaveBeenCalledWith(
      '[balanceAuditSchedule] Not scheduled: invalid schedule or timezone',
      expect.anything(),
    );
  });

  it.each([
    ['weekly with the default 48 h', { schedule: '0 4 * * 0' }, true],
    ['daily with 24 h (equal to the interval)', { windowHours: 24 }, true],
    ['daily with 47 h (a missed run leaves a gap)', { windowHours: 47 }, true],
    ['daily with the default 48 h', {}, false],
  ])('flags a window that cannot cover one missed run: %s', async (_name, over, flagged) => {
    const d = fakeDeps();
    const job = startBalanceAuditSchedule({ enabled: true, ...over }, d);
    await new Promise((resolve) => setImmediate(resolve));
    job?.stop();
    const flags = (d.logger.error as jest.Mock).mock.calls.filter(
      ([message]) => message === '[balanceAuditSchedule] windowHours does not cover one missed run',
    );
    expect(flags).toHaveLength(flagged ? 1 : 0);
  });

  it.each([
    ['February 31', '0 4 31 2 *'],
    ['a single date', '2026-01-01T00:00:00'],
    ['a year field', '0 0 4 * * * 2027-2028'],
  ])('a schedule that does not recur (%s) is not scheduled', (_name, schedule) => {
    const d = fakeDeps();
    expect(startBalanceAuditSchedule({ enabled: true, schedule }, d)).toBeNull();
    expect(d.logger.error).toHaveBeenCalledWith(
      '[balanceAuditSchedule] Not scheduled: the schedule does not recur',
      expect.anything(),
    );
  });

  it('a misspelt `enabled` is an error, not a silent off', () => {
    const d = fakeDeps();
    const misspelt = { enable: true } as Partial<TBalanceAuditReconcileConfig>;
    expect(startBalanceAuditSchedule(misspelt, d)).toBeNull();
    expect(d.logger.error).toHaveBeenCalledWith(
      '[balanceAuditSchedule] Not scheduled: invalid balance.auditReconcile',
      { issues: [{ path: '', code: 'unrecognized_keys' }] },
    );
  });

  it('every pass reaches back one window plus the slack', async () => {
    const listAdminBalanceAuditRequesters = jest.fn().mockResolvedValue([]);
    const d = fakeDeps({ listAdminBalanceAuditRequesters });
    await firstPass(d, () => listAdminBalanceAuditRequesters.mock.calls.length > 0);
    const [{ decidedSince, decidedUntil }] = listAdminBalanceAuditRequesters.mock.calls[0];
    expect(decidedUntil.getTime() - decidedSince.getTime()).toBe(
      EVERY_SECOND.windowHours * 60 * 60_000 + WINDOW_SLACK_MS,
    );
  });

  it('a misspelt key disables the job instead of running on defaults', () => {
    const d = fakeDeps();
    const misspelt = { enabled: true, timeZone: 'UTC' } as Partial<TBalanceAuditReconcileConfig>;
    expect(startBalanceAuditSchedule(misspelt, d)).toBeNull();
    expect(d.logger.error).toHaveBeenCalledWith(
      '[balanceAuditSchedule] Not scheduled: invalid balance.auditReconcile',
      { issues: [{ path: '', code: 'unrecognized_keys' }] },
    );
  });

  it('a block that never went through the loader (out of range) still cannot start the job', () => {
    const d = fakeDeps();
    expect(startBalanceAuditSchedule({ enabled: true, windowHours: 0 }, d)).toBeNull();
    expect(d.logger.error).toHaveBeenCalledWith(
      '[balanceAuditSchedule] Not scheduled: invalid balance.auditReconcile',
      { issues: [{ path: 'windowHours', code: 'too_small' }] },
    );
  });

  it('a follower does not run the pass', async () => {
    const isLeader = jest.fn().mockResolvedValue(false);
    const d = fakeDeps({ isLeader });
    await firstPass(d, () => isLeader.mock.calls.length > 0);
    expect(d.listAdminBalanceAuditRequesters).not.toHaveBeenCalled();
  });

  it('a failing requester is counted and logged without personal data; the others still run', async () => {
    const listAppliedAdminBalanceAdjustments = jest
      .fn()
      .mockRejectedValueOnce(new Error('connection lost to admin@teste.local'))
      .mockResolvedValue([]);
    const d = fakeDeps({
      listAdminBalanceAuditRequesters: jest.fn().mockResolvedValue([
        { requestedById: 'admin-1', auditPending: 2 },
        { requestedById: 'admin-2', auditPending: 0 },
      ]),
      listAppliedAdminBalanceAdjustments,
    });
    const errors = d.logger.error as jest.Mock;
    await firstPass(d, () => errors.mock.calls.some(([m]) => m.includes('run done')));

    expect(listAppliedAdminBalanceAdjustments).toHaveBeenCalledWith(
      expect.objectContaining({ requestedById: 'admin-2' }),
    );
    const report = errors.mock.calls.find(([m]) =>
      m.includes('run done'),
    )[1] as BalanceAuditRunReport;
    /* admin-1 failed: its two owed operations are not reported as left to the outbox. */
    expect(report).toMatchObject({ requesters: 2, pulados: 0, erros: 1 });
    expect(errors).toHaveBeenCalledWith(
      '[balanceAuditSchedule] requester reconcile failed',
      expect.objectContaining({ requestedById: 'admin-1' }),
    );
    expect(JSON.stringify(errors.mock.calls)).not.toContain('admin@teste.local');
  });

  it('a pass that cannot list requesters is logged as failed', async () => {
    const d = fakeDeps({
      listAdminBalanceAuditRequesters: jest.fn().mockRejectedValue(new Error('mongo down')),
    });
    const errors = d.logger.error as jest.Mock;
    await firstPass(d, () => errors.mock.calls.length > 0);
    expect(errors).toHaveBeenCalledWith('[balanceAuditSchedule] run failed', expect.anything());
  });

  it('freezes one window for every requester', async () => {
    const now = new Date('2026-10-27T07:00:00Z');
    const d = fakeDeps({
      clock: () => now,
      listAdminBalanceAuditRequesters: jest.fn().mockResolvedValue([
        { requestedById: 'admin-1', auditPending: 0 },
        { requestedById: 'admin-2', auditPending: 0 },
      ]),
    });
    const report = await runBalanceAuditReconcile(d, { windowMs: 48 * 60 * 60_000 });

    expect(report).toMatchObject({
      decidedSince: '2026-10-25T07:00:00.000Z',
      decidedUntil: '2026-10-27T07:00:00.000Z',
    });
    for (const [query] of (d.listAppliedAdminBalanceAdjustments as jest.Mock).mock.calls) {
      expect(query).toMatchObject({
        decidedSince: new Date('2026-10-25T07:00:00Z'),
        decidedUntil: now,
      });
    }
  });
});
