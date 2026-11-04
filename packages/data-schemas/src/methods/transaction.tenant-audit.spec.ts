import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createTransactionMethods } from './transaction';
import { tenantStorage } from '~/config/tenantContext';
import { createModels } from '~/models';

describe('transaction recording across tenants', () => {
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
  it('charges A and reads only its transactions when B has the same user identifier', async () => {
    const db = mongoose.connection.db!;
    const user = new mongoose.Types.ObjectId();
    await db.collection('balances').insertMany([
      { tenantId: 'tenant-a', user, tokenCredits: 100 },
      { tenantId: 'tenant-b', user, tokenCredits: 200 },
    ]);
    await db.collection('transactions').insertOne({
      tenantId: 'tenant-b',
      user,
      tokenType: 'search',
      rawAmount: -20,
      tokenValue: -20,
    });
    const methods = createTransactionMethods(mongoose, {
      getMultiplier: () => 1,
      getCacheMultiplier: () => null,
    });
    const transactions = await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      await methods.createTransaction({
        user: String(user),
        tokenType: 'search',
        rawAmount: -10,
        balance: { enabled: true },
      });
      return methods.getTransactions({ user });
    });
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({ tenantId: 'tenant-a', tokenValue: -10 });
    expect(
      (await db.collection('balances').findOne({ tenantId: 'tenant-a', user }))?.tokenCredits,
    ).toBe(90);
    expect(
      (await db.collection('balances').findOne({ tenantId: 'tenant-b', user }))?.tokenCredits,
    ).toBe(200);
    expect(await db.collection('transactions').countDocuments({ tenantId: 'tenant-b', user })).toBe(
      1,
    );
  });
});
