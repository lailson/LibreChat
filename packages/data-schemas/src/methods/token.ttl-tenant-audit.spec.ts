import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels } from '~/models';

describe('invite TTL across tenants', () => {
  let server: MongoMemoryServer;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create({
      instance: { args: ['--setParameter', 'ttlMonitorSleepSecs=1'] },
    });
    await mongoose.connect(server.getUri());
    const { Token } = createModels(mongoose);
    await Token.createIndexes();
  }, 60_000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('expires old invites in both tenants and preserves unexpired invites', async () => {
    const tokens = mongoose.connection.db!.collection('tokens');
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60 * 60_000);
    await tokens.insertMany([
      { token: 'expired-a', type: 'invite', tenantId: 'tenant-a', expiresAt: past },
      { token: 'expired-b', type: 'invite', tenantId: 'tenant-b', expiresAt: past },
      { token: 'future-a', type: 'invite', tenantId: 'tenant-a', expiresAt: future },
      { token: 'future-b', type: 'invite', tenantId: 'tenant-b', expiresAt: future },
    ]);
    const deadline = Date.now() + 30_000;
    while ((await tokens.countDocuments({ expiresAt: past })) !== 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(await tokens.countDocuments({ expiresAt: past })).toBe(0);
    const remaining = await tokens.find({}).sort({ tenantId: 1 }).toArray();
    expect(remaining.map(({ token, tenantId }) => [token, tenantId])).toEqual([
      ['future-a', 'tenant-a'],
      ['future-b', 'tenant-b'],
    ]);
  }, 40_000);
});
