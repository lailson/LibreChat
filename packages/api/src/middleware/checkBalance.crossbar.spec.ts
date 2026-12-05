/**
 * A turn that reaches both bars, along production's path (api/app/clients/BaseClient.js):
 * checkBalance on the primary bar, checkReachableBars on the other, weeklyChargeContext, then the
 * usage of the other bar's model. With a daily General bar the two holds live in different
 * windows, so each bar must settle against its own hold (#400 round 2, probes S3a-S3d).
 */
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { BalanceConfig, IBalance } from '@librechat/data-schemas';
import {
  checkBalance,
  checkReachableBars,
  weeklyChargeContext,
  createBalanceReservations,
} from './checkBalance';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.setTimeout(120000);

const PREMIUM = 'anthropic/claude-opus-4.6';
const GENERAL = 'gpt-5.4-mini';
let mongo: MongoMemoryServer;
let methods: ReturnType<typeof createMethods>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose);
});
afterEach(() => {
  jest.useRealTimers();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function turn(
  windows: Record<string, string> | undefined,
  at: string,
  primaryModel: string,
  usedModel: string,
  settleAt?: string,
) {
  jest.useFakeTimers({
    now: new Date(at),
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'queueMicrotask',
      'hrtime',
      'performance',
    ],
  });
  const user = new mongoose.Types.ObjectId().toString();
  const balanceConfig = {
    enabled: true,
    weekly: {
      enabled: true,
      general: 2_000_000,
      premium: 2_000_000,
      premiumModels: [PREMIUM],
      ...(windows ? { windows } : {}),
      reset: { weekday: 6, hour: 0, tz: 'America/Fortaleza' },
    },
  } as unknown as BalanceConfig;
  const deps = {
    getMultiplier: () => 1,
    reserveBalance: methods.reserveBalance,
    renewBalanceReservation: methods.renewBalanceReservation,
    releaseBalanceReservation: methods.releaseBalanceReservation,
    logViolation: jest.fn().mockResolvedValue(undefined),
    balanceConfig,
  };
  const admission = {
    txData: { user, tokenType: 'prompt', amount: 5000, endpoint: 'agents', model: primaryModel },
  };
  const reservations = createBalanceReservations();
  const primary = await reservations.track(checkBalance(admission as never, deps as never));
  const connected = await checkReachableBars(
    { ...admission, models: [usedModel] } as never,
    { ...deps, priceKey: (model: string) => model.toLowerCase() } as never,
    reservations,
  );
  const weekly = weeklyChargeContext(balanceConfig, primary, connected);
  if (settleAt) {
    jest.setSystemTime(new Date(settleAt));
  }
  for (let i = 0; i < 4; i++) {
    await methods.createTransaction({
      user,
      balance: balanceConfig,
      model: usedModel,
      tokenType: 'completion',
      rawAmount: -50_000,
      weekly,
    } as never);
  }
  const record = await mongoose.models.Balance.findOne({ user }).select('+weekly').lean<IBalance>();
  if (!record) {
    throw new Error('Expected a balance after the turn');
  }
  await primary?.release();
  for (const held of connected) {
    await held.release();
  }
  const rows = await mongoose.models.Transaction.find({ user }).lean<{ tokenValue: number }[]>();
  return {
    barStarts: record.weekly?.barStarts,
    used: record.weekly?.used,
    spent: rows.reduce((sum, row) => sum + Math.abs(row.tokenValue), 0),
    windows: [primary?.windowStart, ...connected.map((held) => held.windowStart)],
  };
}

const WEDNESDAY = '2026-12-09T15:00:00Z';

test('S3a: a General agent with a Premium subagent on a Wednesday charges the Premium bar', async () => {
  const { used, spent, windows } = await turn({ general: 'day' }, WEDNESDAY, GENERAL, PREMIUM);
  expect(windows[0]).not.toEqual(windows[1]);
  expect(spent).toBeGreaterThan(0);
  expect(used).toEqual({ general: 0, premium: spent });
});

test('S3b: a Premium agent running a General model on a Wednesday charges the General day', async () => {
  const { used, spent } = await turn({ general: 'day' }, WEDNESDAY, PREMIUM, GENERAL);
  expect(spent).toBeGreaterThan(0);
  expect(used).toEqual({ general: spent, premium: 0 });
});

test('S3c/S3d: Saturday and a weekly-only policy charge the Premium bar as before', async () => {
  const saturday = await turn({ general: 'day' }, '2026-12-05T15:00:00Z', GENERAL, PREMIUM);
  expect(saturday.used).toEqual({ general: 0, premium: saturday.spent });
  const weekly = await turn(undefined, WEDNESDAY, GENERAL, PREMIUM);
  expect(weekly.used).toEqual({ general: 0, premium: weekly.spent });
});

test('V1: a turn admitted at 23:59 and settled at 00:00:30, with no admission between, charges the new day', async () => {
  const { used, spent, barStarts } = await turn(
    { general: 'day' },
    '2026-12-09T02:59:00Z',
    GENERAL,
    GENERAL,
    '2026-12-09T03:00:30Z',
  );
  expect(spent).toBeGreaterThan(0);
  expect(barStarts?.general).toEqual(new Date('2026-12-09T03:00:00Z'));
  expect(used).toEqual({ general: spent, premium: 0 });
});
