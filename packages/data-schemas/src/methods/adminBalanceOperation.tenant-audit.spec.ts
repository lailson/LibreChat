import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createAdminBalanceOperationMethods } from './adminBalanceOperation';
import { runAsSystem } from '~/config/tenantContext';
import { createModels } from '~/models';

describe('system balance sweep across tenants', () => {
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
  it('converges an operation in A without changing B with the same user', async () => {
    const db = mongoose.connection.db!;
    const user = new mongoose.Types.ObjectId();
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    const operations = db.collection<{ _id: string; [key: string]: unknown }>(
      'adminbalanceoperations',
    );
    const id = randomUUID();
    const old = new Date(Date.now() - 3600000);
    await db.collection('balances').insertMany([
      { _id: a, tenantId: 'tenant-a', user, tokenCredits: 100 },
      { _id: b, tenantId: 'tenant-b', user, tokenCredits: 200 },
    ]);
    await operations.insertOne({
      _id: id,
      tenantId: 'tenant-a',
      user,
      balanceId: a,
      deltaCredits: 7,
      reason: 'fake test',
      requestedBy: { id: 'fake-admin' },
      requestHash: 'fake-hash',
      state: 'pending',
      transactionId: new mongoose.Types.ObjectId(),
      ledgerDue: false,
      auditDue: false,
      createdAt: old,
      pendingNextAt: old,
      pendingDueSince: old,
    });
    const methods = createAdminBalanceOperationMethods(mongoose, { sleep: async () => undefined });
    await runAsSystem(async () => methods.sweepAdminBalanceOperations());
    expect((await operations.findOne({ _id: id }))?.state).toBe('applied');
    expect((await db.collection('balances').findOne({ _id: a }))?.tokenCredits).toBe(107);
    expect((await db.collection('balances').findOne({ _id: b }))?.tokenCredits).toBe(200);
    expect(await db.collection('transactions').countDocuments({ tenantId: 'tenant-a', user })).toBe(
      1,
    );
    expect(await db.collection('transactions').countDocuments({ tenantId: 'tenant-b', user })).toBe(
      0,
    );
  }, 30000);
});
