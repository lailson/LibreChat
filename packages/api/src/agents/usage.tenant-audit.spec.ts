import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, tenantStorage } from '@librechat/data-schemas';
import { recordCollectedUsage } from './usage';

describe('collected usage billing across tenants', () => {
  let server: MongoMemoryServer;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
  }, 60_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('charges token and hosted-search usage to A without affecting B', async () => {
    const db = mongoose.connection.db!;
    const user = new mongoose.Types.ObjectId();
    await db.collection('balances').insertMany([
      { tenantId: 'tenant-a', user, tokenCredits: 100 },
      { tenantId: 'tenant-b', user, tokenCredits: 200 },
    ]);
    const methods = createMethods(mongoose);
    const usage = { input_tokens: 10, output_tokens: 5, search_cost: 3 };
    await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      recordCollectedUsage(
        {
          spendTokens: jest.fn(),
          spendStructuredTokens: jest.fn(),
          pricing: { getMultiplier: () => 1, getCacheMultiplier: () => null },
          bulkWriteOps: {
            insertMany: methods.bulkInsertTransactions,
            updateBalance: methods.updateBalance,
          },
        },
        {
          user: String(user),
          conversationId: 'fake-conversation',
          model: 'fake-model',
          balance: { enabled: true },
          transactions: { enabled: true },
          collectedUsage: [usage],
        },
      ),
    );
    const txs = await db.collection('transactions').find({ user }).toArray();
    expect(txs).toHaveLength(3);
    expect(txs.every((tx) => tx.tenantId === 'tenant-a')).toBe(true);
    expect(txs.find((tx) => tx.tokenType === 'search')?.tokenValue).toBe(-3);
    expect(
      (await db.collection('balances').findOne({ tenantId: 'tenant-a', user }))?.tokenCredits,
    ).toBe(82);
    expect(
      (await db.collection('balances').findOne({ tenantId: 'tenant-b', user }))?.tokenCredits,
    ).toBe(200);
  });
});
