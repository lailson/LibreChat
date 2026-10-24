/**
 * The HTTP handler wired to the real data-schemas methods, on both topologies. The data layer
 * uses guarded single-document writes and no transactions (production Mongo is standalone), so
 * exactly-once must hold on a standalone server and on a replica set alike. Races are forced
 * with a barrier; nothing relies on scheduling luck.
 */
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer, MongoMemoryReplSet } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { AppConfig, IBalance, IUser } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { AdminBalanceAdjustmentsDeps } from './balanceAdjustments';
import type { ServerRequest } from '~/types/http';
import { createAdminBalanceAdjustmentsHandlers } from './balanceAdjustments';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

type Server = MongoMemoryServer | MongoMemoryReplSet;
type Handler = (req: ServerRequest, res: Response) => Promise<Response>;

const caller = { _id: new mongoose.Types.ObjectId(), email: 'svc@teste.local', role: 'ADMIN' };

/** Calls one handler the way Express would and returns what the client would have received. */
async function call(
  handler: Handler,
  input: { body?: unknown; params?: Record<string, string> },
): Promise<Answer> {
  const answer: Answer = { status: 0, headers: {}, body: {} };
  const res = {
    status(code: number) {
      answer.status = code;
      return res;
    },
    set(name: string, value: string) {
      answer.headers[name.toLowerCase()] = value;
      return res;
    },
    json(body: Record<string, unknown>) {
      answer.body = body;
      return res;
    },
  } as unknown as Response;
  const req = {
    body: input.body ?? {},
    params: input.params ?? {},
    query: {},
    user: caller,
  } as unknown as ServerRequest;
  await handler(req, res);
  return answer;
}

/**
 * Holds every call to `fn` on `target` until `parties` calls arrived, then lets them run. After
 * 5 s it lets them run anyway, so a missing call fails on `arrived()` instead of a test timeout.
 */
function barrierOn<T extends object>(target: T, fn: keyof T & string, parties: number) {
  const original = (target[fn] as (...args: unknown[]) => Promise<unknown>).bind(target);
  const outcomes: Array<'ok' | number | string> = [];
  const held: Array<() => void> = [];
  jest.spyOn(target, fn as never).mockImplementation((async (...args: unknown[]) => {
    await new Promise<void>((release) => {
      held.push(release);
      if (held.length === parties) for (const r of held) r();
      else setTimeout(release, 5_000).unref();
    });
    try {
      const result = await original(...args);
      outcomes.push('ok');
      return result;
    } catch (error) {
      outcomes.push((error as { code?: number }).code ?? String(error));
      throw error;
    }
  }) as never);
  return { arrived: () => held.length, outcomes };
}

const topologies: Array<[string, () => Promise<Server>]> = [
  ['standalone (production)', () => MongoMemoryServer.create()],
  ['replica set', () => MongoMemoryReplSet.create({ replSet: { count: 1 } })],
];

describe.each(topologies)('admin balance adjustment over HTTP — %s', (_name, start) => {
  let server: Server | undefined;
  let methods: ReturnType<typeof createMethods>;
  let Balance: mongoose.Model<IBalance>;
  let User: mongoose.Model<IUser>;
  let Operation: mongoose.Model<unknown>;

  function handlersWith(over: Partial<AdminBalanceAdjustmentsDeps> = {}) {
    return createAdminBalanceAdjustmentsHandlers({
      getAppConfig: async () => ({ balance: { enabled: true } }) as AppConfig,
      findUser: methods.findUser,
      applyAdminBalanceAdjustment: methods.applyAdminBalanceAdjustment,
      getAdminBalanceAdjustment: methods.getAdminBalanceAdjustment,
      listAppliedAdminBalanceAdjustments: methods.listAppliedAdminBalanceAdjustments,
      maxDeltaCredits: 1_000_000,
      ...over,
    });
  }

  beforeAll(async () => {
    server = await start();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    Balance = mongoose.models.Balance as mongoose.Model<IBalance>;
    User = mongoose.models.User as mongoose.Model<IUser>;
    Operation = mongoose.models.AdminBalanceOperation;
    await Operation.syncIndexes();
    methods = createMethods(mongoose);
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });

  beforeEach(async () => {
    /** AuditLog is append-only through the model, so the test clears the raw collection. */
    await Promise.all([
      ...['Balance', 'User', 'AdminBalanceOperation', 'Transaction'].map((name) =>
        mongoose.models[name].deleteMany({}),
      ),
      mongoose.models.AuditLog.collection.deleteMany({}),
    ]);
  });

  async function customer(tokenCredits: number): Promise<string> {
    const user = await User.create({
      email: `${randomUUID()}@teste.local`,
      provider: 'local',
      emailVerified: true,
    });
    await Balance.create({ user: user._id, tokenCredits });
    return user._id.toString();
  }

  async function credits(userId: string): Promise<number | undefined> {
    return (await Balance.findOne({ user: userId }).lean())?.tokenCredits;
  }

  function ledgerRows(userId: string): Promise<number> {
    return mongoose.models.Transaction.countDocuments({ user: userId });
  }

  function audits(operationId: string): Promise<number> {
    return mongoose.models.AuditLog.countDocuments({
      action: 'balance.adjusted',
      'metadata.operationId': operationId,
    });
  }

  function topUp(userId: string, deltaCredits = 1000) {
    return { operationId: randomUUID(), userId, deltaCredits, reason: 'recarga manual' };
  }

  it('two parallel POSTs with one operationId: [200, 201] and the credit applied once', async () => {
    const userId = await customer(500);
    const body = topUp(userId);
    const handlers = handlersWith();
    /** Both requests found no operation and both try to insert it: the unique _id decides. */
    const inserts = barrierOn(Operation, 'create', 2);

    const answers = await Promise.all([
      call(handlers.createAdjustment, { body }),
      call(handlers.createAdjustment, { body }),
    ]);

    expect(inserts.arrived()).toBe(2);
    expect(inserts.outcomes.filter((o) => o === 'ok')).toHaveLength(1);
    expect(inserts.outcomes.filter((o) => o === 11000)).toHaveLength(1);
    expect(
      answers.map((a) => [a.status, a.body.replayed]).sort((a, b) => Number(a[0]) - Number(b[0])),
    ).toEqual([
      [200, true],
      [201, false],
    ]);
    expect(answers.every((a) => a.body.balanceAfter === 1500)).toBe(true);
    expect(await credits(userId)).toBe(1500);
    expect(await ledgerRows(userId)).toBe(1);
    /** The operationId is the operation's `_id`: one document, by the primary-key index. */
    expect(await Operation.countDocuments({ _id: body.operationId })).toBe(1);
    expect(await audits(body.operationId)).toBe(1);
  });

  it('Mongo applied the credit but its acknowledgement was lost: 201 from the marker, the repeat replays', async () => {
    const userId = await customer(500);
    const body = topUp(userId);
    const handlers = handlersWith();
    const original = Balance.updateOne.bind(Balance) as (...args: unknown[]) => Promise<unknown>;
    let lost = false;
    /** The decision write is the one pushing a marker; it lands, then the connection drops. */
    jest.spyOn(Balance, 'updateOne').mockImplementation(((...args: unknown[]) => {
      const update = args[1] as { $push?: { adminOps?: unknown } } | undefined;
      if (lost || !update?.$push?.adminOps) {
        return original(...args);
      }
      lost = true;
      return original(...args).then(() => {
        throw new Error('connection reset after write');
      });
    }) as unknown as typeof Balance.updateOne);

    const first = await call(handlers.createAdjustment, { body });
    const repeat = await call(handlers.createAdjustment, { body });

    expect(lost).toBe(true);
    expect(first).toMatchObject({ status: 201, body: { replayed: false, balanceAfter: 1500 } });
    expect(repeat).toMatchObject({ status: 200, body: { replayed: true, balanceAfter: 1500 } });
    expect(await credits(userId)).toBe(1500);
    expect(await ledgerRows(userId)).toBe(1);
    expect(await audits(body.operationId)).toBe(1);
  });

  it.each([
    ['the call throws (socket closed)', 'throws'],
    ['the data layer answers OUTCOME_UNKNOWN', 'unknown'],
  ] as const)(
    'the write landed but the answer did not — %s: 503 Retry-After, GET reads it, the repeat recovers it',
    async (_name, how) => {
      const userId = await customer(500);
      const body = topUp(userId);
      let dropped = false;
      const handlers = handlersWith({
        applyAdminBalanceAdjustment: async (input, gate) => {
          const result = await methods.applyAdminBalanceAdjustment(input, gate);
          if (dropped) {
            return result;
          }
          dropped = true;
          if (how === 'throws') {
            throw new Error('socket closed before the result came back');
          }
          return { ok: false, code: 'OUTCOME_UNKNOWN' };
        },
      });

      const lost = await call(handlers.createAdjustment, { body });
      expect(lost).toMatchObject({
        status: 503,
        headers: { 'retry-after': '2' },
        body: { code: 'OUTCOME_UNKNOWN' },
      });
      expect(await credits(userId)).toBe(1500);

      const read = await call(handlers.getAdjustment, {
        params: { operationId: body.operationId },
      });
      const repeat = await call(handlers.createAdjustment, { body });

      expect(read).toMatchObject({
        status: 200,
        body: { state: 'applied', balanceAfter: 1500, transactionId: expect.any(String) },
      });
      expect(repeat).toMatchObject({
        status: 200,
        body: {
          replayed: true,
          state: 'applied',
          balanceAfter: 1500,
          transactionId: read.body.transactionId,
        },
      });
      expect(await credits(userId)).toBe(1500);
      expect(await ledgerRows(userId)).toBe(1);
      expect(await audits(body.operationId)).toBe(1);
    },
  );

  it('a refusal before the write records nothing and leaves the operationId unknown, in parallel too', async () => {
    const userId = await customer(500);
    const body = topUp(userId, 2_000_000);
    const handlers = handlersWith();

    const refused = await Promise.all([
      call(handlers.createAdjustment, { body }),
      call(handlers.createAdjustment, { body }),
    ]);

    for (const r of refused) {
      expect(r).toMatchObject({ status: 400, body: { code: 'DELTA_ABOVE_CEILING' } });
    }
    expect(await credits(userId)).toBe(500);
    expect(await ledgerRows(userId)).toBe(0);
    expect(await Operation.countDocuments({})).toBe(0);
    const read = await call(handlers.getAdjustment, { params: { operationId: body.operationId } });
    expect(read.status).toBe(404);
  });
});
