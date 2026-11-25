import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { weeklyBalanceSchema } from 'librechat-data-provider';
import { logger, balanceSchema, createMethods } from '@librechat/data-schemas';
import { FileSources, balanceSchema as configBalanceSchema } from 'librechat-data-provider';
import type { NextFunction, Request as ServerRequest, Response as ServerResponse } from 'express';
import type { IBalance } from '@librechat/data-schemas';
import type { BalanceMiddlewareOptions } from './balance';
import { buildBalanceUpdateFields, createSetBalanceConfig } from './balance';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: {
    error: jest.fn(),
  },
}));

let mongoServer: MongoMemoryServer;
let Balance: mongoose.Model<IBalance>;

const { findBalanceByUser, upsertBalanceFields } = createMethods(mongoose);

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const mongoUri = mongoServer.getUri();
  Balance = mongoose.models.Balance || mongoose.model('Balance', balanceSchema);
  await mongoose.connect(mongoUri);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

describe('createSetBalanceConfig', () => {
  const createMockRequest = (userId: string | mongoose.Types.ObjectId): Partial<ServerRequest> => ({
    user: {
      _id: userId,
      id: userId.toString(),
      email: 'test@example.com',
    },
  });

  const createMockResponse = (): Partial<ServerResponse> => ({
    locals: {},
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  });

  const mockNext: NextFunction = jest.fn();
  describe('Weekly configuration', () => {
    test.each([undefined, { enabled: false, general: 100, premium: 50 }])(
      'does not change legacy balances or read groups when weekly is %j',
      async (weekly) => {
        const userId = new mongoose.Types.ObjectId();
        await Balance.create({ user: userId, tokenCredits: 827000000 });
        const before = await Balance.findOne({ user: userId }).lean();
        const findBalanceGroupNames = jest.fn();
        const upsert = jest.fn(upsertBalanceFields);
        const middleware = createSetBalanceConfig({
          getAppConfig: async () => ({
            config: {},
            fileStrategy: FileSources.local,
            imageOutputType: 'png',
            balance: configBalanceSchema.parse({
              enabled: true,
              startBalance: 1000,
              ...(weekly ? { weekly } : {}),
            }),
          }),
          findBalanceByUser,
          upsertBalanceFields: upsert,
          findBalanceGroupNames,
        });
        await middleware(
          createMockRequest(userId) as ServerRequest,
          createMockResponse() as ServerResponse,
          mockNext,
        );
        expect(mockNext).toHaveBeenCalledWith();
        expect(findBalanceGroupNames).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
        expect(await Balance.findOne({ user: userId }).lean()).toEqual(before);
        expect(before).not.toHaveProperty('weekly');
        expect(before).not.toHaveProperty('weeklyLimit');
      },
    );
    test('persists only the resolved limits and does not reset or charge the balance', async () => {
      const userId = new mongoose.Types.ObjectId();
      await Balance.create({ user: userId, tokenCredits: 1000 });
      const findBalanceGroupNames = jest.fn().mockResolvedValue(['engineering', 'research']);
      const middleware = createSetBalanceConfig({
        getAppConfig: async () => ({
          config: {},
          fileStrategy: FileSources.local,
          imageOutputType: 'png',
          balance: configBalanceSchema.parse({
            enabled: true,
            startBalance: 1000,
            weekly: {
              enabled: true,
              general: 100,
              premium: 50,
              groups: {
                engineering: { general: 200, premium: 20 },
                research: { general: 80, premium: 300 },
              },
            },
          }),
        }),
        findBalanceByUser,
        upsertBalanceFields,
        findBalanceGroupNames,
      });
      const req = createMockRequest(userId);
      req.user = {
        ...req.user,
        idOnTheSource: 'external-member',
        tenantId: 'tenant-a',
      } as typeof req.user;
      await middleware(req as ServerRequest, createMockResponse() as ServerResponse, mockNext);
      expect(mockNext).toHaveBeenCalledWith();
      expect(findBalanceGroupNames).toHaveBeenCalledWith('external-member', 'tenant-a');
      const result = await Balance.findOne({ user: userId }).lean();
      expect(result?.weeklyLimit).toEqual({ general: 200, premium: 300 });
      expect(result?.tokenCredits).toBe(1000);
      expect(result).not.toHaveProperty('weekly');
    });
  });
  test.each(['USER', 'ADMIN'])(
    'applies base weekly limits to %s without reading groups',
    async (role) => {
      const userId = new mongoose.Types.ObjectId();
      const findBalanceGroupNames = jest.fn();
      const upsert = jest.fn(upsertBalanceFields);
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          weekly: { enabled: true, general: 100, premium: 50, groups: {} },
        },
      });
      const middleware = createSetBalanceConfig({
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields: upsert,
        findBalanceGroupNames,
      });
      const req = createMockRequest(userId);
      req.user = { ...req.user, role } as typeof req.user;
      await middleware(req as ServerRequest, createMockResponse() as ServerResponse, mockNext);
      expect(mockNext).toHaveBeenCalledWith();
      expect((await Balance.findOne({ user: userId }).lean())?.weeklyLimit).toEqual({
        general: 100,
        premium: 50,
      });
      upsert.mockClear();
      await middleware(req as ServerRequest, createMockResponse() as ServerResponse, mockNext);
      expect(upsert).not.toHaveBeenCalled();
      expect(findBalanceGroupNames).not.toHaveBeenCalled();
    },
  );

  test('forwards group lookup failure without updating the balance', async () => {
    const failure = new Error('group storage unavailable');
    const upsert = jest.fn(upsertBalanceFields);
    const middleware = createSetBalanceConfig({
      getAppConfig: jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          weekly: {
            enabled: true,
            general: 100,
            premium: 50,
            groups: {
              engineering: { general: 200, premium: 100 },
            },
          },
        },
      }),
      findBalanceByUser,
      upsertBalanceFields: upsert,
      findBalanceGroupNames: jest.fn().mockRejectedValue(failure),
    });
    await middleware(
      createMockRequest(new mongoose.Types.ObjectId()) as ServerRequest,
      createMockResponse() as ServerResponse,
      mockNext,
    );
    expect(mockNext).toHaveBeenCalledWith(failure);
    expect(upsert).not.toHaveBeenCalled();
  });

  test.each(['find', 'upsert'])('keeps reset audit out of real %s return', async (operation) => {
    const userId = new mongoose.Types.ObjectId();
    const windowStart = new Date('2026-11-21T03:00:00Z');
    await Balance.create({
      user: userId,
      weekly: {
        windowStart,
        used: { general: 0, premium: 0 },
        reserved: { general: 0, premium: 0 },
        resets: [
          { at: windowStart, actor: 'admin', reason: 'private reason', bar: 'both', windowStart },
        ],
      },
    });
    const result =
      operation === 'find'
        ? await findBalanceByUser(userId.toString())
        : await upsertBalanceFields(userId.toString(), {
            weeklyLimit: { general: 100, premium: 50 },
          });
    expect(result).not.toHaveProperty('weekly');
    const stored = await Balance.findOne({ user: userId }).select('+weekly').lean();
    expect(stored?.weekly?.resets[0].reason).toBe('private reason');
  });

  describe('Basic Functionality', () => {
    test('does not overwrite credits another writer set after the balance was read', async () => {
      const userId = new mongoose.Types.ObjectId();
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: { enabled: true, startBalance: 1000 },
      });
      const findThenCharge = async (id: string) => {
        const record = await findBalanceByUser(id);
        await Balance.create({ user: id, tokenCredits: 50 });
        return record;
      };

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser: findThenCharge,
        upsertBalanceFields,
      });
      const res = createMockResponse();

      await middleware(createMockRequest(userId) as ServerRequest, res as ServerResponse, mockNext);

      expect((await Balance.findOne({ user: userId }).lean())?.tokenCredits).toBe(50);
      expect((res.locals as { balanceData?: IBalance }).balanceData?.tokenCredits).toBe(50);
    });

    test('should create balance record for new user with start balance', async () => {
      const userId = new mongoose.Types.ObjectId();
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(getAppConfig).toHaveBeenCalled();
      expect(mockNext).toHaveBeenCalled();

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord).toBeTruthy();
      expect(balanceRecord?.tokenCredits).toBe(1000);
      expect(balanceRecord?.autoRefillEnabled).toBe(true);
      expect(balanceRecord?.refillIntervalValue).toBe(30);
      expect(balanceRecord?.refillIntervalUnit).toBe('days');
      expect(balanceRecord?.refillAmount).toBe(500);
      expect(balanceRecord?.lastRefill).toBeInstanceOf(Date);
      expect((res.locals as { balanceConfigEnabled?: boolean }).balanceConfigEnabled).toBe(true);
      expect((res.locals as { balanceData?: IBalance }).balanceData?.tokenCredits).toBe(1000);
    });

    test('should skip if balance config is not enabled', async () => {
      const userId = new mongoose.Types.ObjectId();
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: false,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect((res.locals as { balanceConfigEnabled?: boolean }).balanceConfigEnabled).toBe(false);

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord).toBeNull();
    });

    test('should skip if startBalance is null', async () => {
      const userId = new mongoose.Types.ObjectId();
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: null,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord).toBeNull();
    });

    test('should handle user._id as string', async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord).toBeTruthy();
      expect(balanceRecord?.tokenCredits).toBe(1000);
    });

    test('should skip if user is not present in request', async () => {
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = {} as ServerRequest;
      const res = createMockResponse();

      await middleware(req, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(getAppConfig).toHaveBeenCalled();
    });
  });

  describe('Edge Case: Auto-refill without lastRefill', () => {
    test('should initialize lastRefill when enabling auto-refill for existing user without lastRefill', async () => {
      const userId = new mongoose.Types.ObjectId();

      // Create existing balance record without lastRefill
      // Note: We need to unset lastRefill after creation since the schema has a default
      const doc = await Balance.create({
        user: userId,
        tokenCredits: 500,
        autoRefillEnabled: false,
      });

      // Remove lastRefill to simulate existing user without it
      await Balance.updateOne({ _id: doc._id }, { $unset: { lastRefill: 1 } });

      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      const beforeTime = new Date();
      await middleware(req as ServerRequest, res as ServerResponse, mockNext);
      const afterTime = new Date();

      expect(mockNext).toHaveBeenCalled();

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord).toBeTruthy();
      expect(balanceRecord?.tokenCredits).toBe(500); // Should not change existing credits
      expect(balanceRecord?.autoRefillEnabled).toBe(true);
      expect(balanceRecord?.lastRefill).toBeInstanceOf(Date);

      // Verify lastRefill was set to current time
      const lastRefillTime = balanceRecord?.lastRefill?.getTime() || 0;
      expect(lastRefillTime).toBeGreaterThanOrEqual(beforeTime.getTime());
      expect(lastRefillTime).toBeLessThanOrEqual(afterTime.getTime());
    });

    test('should not update lastRefill if it already exists', async () => {
      const userId = new mongoose.Types.ObjectId();
      const existingLastRefill = new Date('2024-01-01');

      // Create existing balance record with lastRefill
      await Balance.create({
        user: userId,
        tokenCredits: 500,
        autoRefillEnabled: true,
        refillIntervalValue: 30,
        refillIntervalUnit: 'days',
        refillAmount: 500,
        lastRefill: existingLastRefill,
      });

      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord?.lastRefill?.getTime()).toBe(existingLastRefill.getTime());
    });

    test('should handle existing user with auto-refill enabled but missing lastRefill', async () => {
      const userId = new mongoose.Types.ObjectId();

      // Create a balance record with auto-refill enabled but missing lastRefill
      // This simulates the exact edge case reported by the user
      const doc = await Balance.create({
        user: userId,
        tokenCredits: 500,
        autoRefillEnabled: true,
        refillIntervalValue: 30,
        refillIntervalUnit: 'days',
        refillAmount: 500,
      });

      // Remove lastRefill to simulate the edge case
      await Balance.updateOne({ _id: doc._id }, { $unset: { lastRefill: 1 } });

      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord).toBeTruthy();
      expect(balanceRecord?.autoRefillEnabled).toBe(true);
      expect(balanceRecord?.lastRefill).toBeInstanceOf(Date);
      // This should have fixed the issue - user should no longer get the error
    });

    test('should not set lastRefill when auto-refill is disabled', async () => {
      const userId = new mongoose.Types.ObjectId();

      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,

          startBalance: 1000,
          autoRefillEnabled: false,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord).toBeTruthy();
      expect(balanceRecord?.tokenCredits).toBe(1000);
      expect(balanceRecord?.autoRefillEnabled).toBe(false);
      // lastRefill should have default value from schema
      expect(balanceRecord?.lastRefill).toBeInstanceOf(Date);
    });

    test('should pass user identity when resolving balance config', async () => {
      const userId = new mongoose.Types.ObjectId();
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: { enabled: false },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      req.user = {
        ...req.user,
        role: 'USER',
        tenantId: 'tenant-a',
      } as typeof req.user;

      await middleware(req as ServerRequest, createMockResponse() as ServerResponse, mockNext);

      expect(getAppConfig).toHaveBeenCalledWith({
        role: 'USER',
        userId: userId.toString(),
        tenantId: 'tenant-a',
      });
    });
  });

  describe('Update Scenarios', () => {
    test('should update auto-refill settings for existing user', async () => {
      const userId = new mongoose.Types.ObjectId();

      // Create existing balance record
      await Balance.create({
        user: userId,
        tokenCredits: 500,
        autoRefillEnabled: false,
        refillIntervalValue: 7,
        refillIntervalUnit: 'days',
        refillAmount: 100,
      });

      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord?.tokenCredits).toBe(500); // Should not change
      expect(balanceRecord?.autoRefillEnabled).toBe(true);
      expect(balanceRecord?.refillIntervalValue).toBe(30);
      expect(balanceRecord?.refillIntervalUnit).toBe('days');
      expect(balanceRecord?.refillAmount).toBe(500);
    });

    test('should not update if values are already the same', async () => {
      const userId = new mongoose.Types.ObjectId();
      const lastRefillTime = new Date();

      // Create existing balance record with same values
      await Balance.create({
        user: userId,
        tokenCredits: 1000,
        autoRefillEnabled: true,
        refillIntervalValue: 30,
        refillIntervalUnit: 'days',
        refillAmount: 500,
        lastRefill: lastRefillTime,
      });

      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      const upsertSpy = jest.fn();
      const spiedMiddleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields: upsertSpy,
      });

      await spiedMiddleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(upsertSpy).not.toHaveBeenCalled();
      expect((res.locals as { balanceData?: IBalance }).balanceData?.tokenCredits).toBe(1000);
    });

    test('should set tokenCredits for user with null tokenCredits', async () => {
      const userId = new mongoose.Types.ObjectId();

      // Create balance record with null tokenCredits
      await Balance.create({
        user: userId,
        tokenCredits: null,
      });

      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,

          startBalance: 2000,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord?.tokenCredits).toBe(2000);
    });
  });

  describe('Error Handling', () => {
    test('should handle database errors gracefully', async () => {
      const userId = new mongoose.Types.ObjectId();
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });
      const dbError = new Error('Database error');

      const failingFindBalance = () => Promise.reject(dbError);

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser: failingFindBalance,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(logger.error).toHaveBeenCalledWith('Error setting user balance:', dbError);
      expect(mockNext).toHaveBeenCalledWith(dbError);
    });

    test('should handle getAppConfig errors', async () => {
      const userId = new mongoose.Types.ObjectId();
      const configError = new Error('Config error');
      const getAppConfig = jest.fn().mockRejectedValue(configError);

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(logger.error).toHaveBeenCalledWith('Error setting user balance:', configError);
      expect(mockNext).toHaveBeenCalledWith(configError);
    });

    test('should handle invalid auto-refill configuration', async () => {
      const userId = new mongoose.Types.ObjectId();

      // Missing required auto-refill fields
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,

          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: null, // Invalid
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res = createMockResponse();

      await middleware(req as ServerRequest, res as ServerResponse, mockNext);

      expect(mockNext).toHaveBeenCalled();

      const balanceRecord = await Balance.findOne({ user: userId });
      expect(balanceRecord).toBeTruthy();
      expect(balanceRecord?.tokenCredits).toBe(1000);
      // Auto-refill fields should not be updated due to invalid config
      expect(balanceRecord?.autoRefillEnabled).toBe(false);
    });
  });

  describe('Concurrent Updates', () => {
    test('should handle concurrent middleware calls for same user', async () => {
      const userId = new mongoose.Types.ObjectId();
      const getAppConfig = jest.fn().mockResolvedValue({
        balance: {
          enabled: true,
          startBalance: 1000,
          autoRefillEnabled: true,
          refillIntervalValue: 30,
          refillIntervalUnit: 'days',
          refillAmount: 500,
        },
      });

      const middleware = createSetBalanceConfig({
        findBalanceGroupNames: jest.fn().mockResolvedValue([]),
        getAppConfig,
        findBalanceByUser,
        upsertBalanceFields,
      });

      const req = createMockRequest(userId);
      const res1 = createMockResponse();
      const res2 = createMockResponse();
      const mockNext1 = jest.fn();
      const mockNext2 = jest.fn();

      // Run middleware concurrently
      await Promise.all([
        middleware(req as ServerRequest, res1 as ServerResponse, mockNext1),
        middleware(req as ServerRequest, res2 as ServerResponse, mockNext2),
      ]);

      expect(mockNext1).toHaveBeenCalled();
      expect(mockNext2).toHaveBeenCalled();

      // Should only have one balance record
      const balanceRecords = await Balance.find({ user: userId });
      expect(balanceRecords).toHaveLength(1);
      expect(balanceRecords[0].tokenCredits).toBe(1000);
    });
  });

  describe('Integration with Different refillIntervalUnits', () => {
    test.each(['seconds', 'minutes', 'hours', 'days', 'weeks', 'months'])(
      'should handle refillIntervalUnit: %s',
      async (unit) => {
        const userId = new mongoose.Types.ObjectId();

        const getAppConfig = jest.fn().mockResolvedValue({
          balance: {
            enabled: true,

            startBalance: 1000,
            autoRefillEnabled: true,
            refillIntervalValue: 10,
            refillIntervalUnit: unit,
            refillAmount: 100,
          },
        });

        const middleware = createSetBalanceConfig({
          findBalanceGroupNames: jest.fn().mockResolvedValue([]),
          getAppConfig,
          findBalanceByUser,
          upsertBalanceFields,
        });

        const req = createMockRequest(userId);
        const res = createMockResponse();

        await middleware(req as ServerRequest, res as ServerResponse, mockNext);

        const balanceRecord = await Balance.findOne({ user: userId });
        expect(balanceRecord?.refillIntervalUnit).toBe(unit);
        expect(balanceRecord?.refillIntervalValue).toBe(10);
        expect(balanceRecord?.lastRefill).toBeInstanceOf(Date);
      },
    );
  });
});

test('requires group lookup injection in the middleware contract', () => {
  const required: Record<never, never> extends Pick<
    BalanceMiddlewareOptions,
    'findBalanceGroupNames'
  >
    ? false
    : true = true;
  expect(required).toBe(true);
});
test('reuses validated weekly policy without reparsing it per request', () => {
  const weekly = weeklyBalanceSchema.parse({ enabled: true, general: 100, premium: 50 });
  const parse = jest.spyOn(weeklyBalanceSchema, 'parse');
  expect(buildBalanceUpdateFields({ weekly }, null, 'user').weeklyLimit).toEqual({
    general: 100,
    premium: 50,
  });
  expect(parse).not.toHaveBeenCalled();
});
