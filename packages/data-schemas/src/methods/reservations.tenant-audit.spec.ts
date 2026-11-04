import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage } from '~/config/tenantContext';
import { removeReservations } from './reservations';
import { createModels } from '~/models';

describe('reservation release across tenants', () => {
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
  it('clamps only A with identical user and reservation identifiers in B', async () => {
    const balances = mongoose.connection.db!.collection('balances');
    const user = new mongoose.Types.ObjectId();
    const reservation = { id: 'fake-reservation', amount: 20, expiresAt: new Date('2020-01-01') };
    await balances.insertMany([
      {
        tenantId: 'tenant-a',
        user,
        tokenCredits: 100,
        reservedCredits: 5,
        reservations: [reservation],
      },
      {
        tenantId: 'tenant-b',
        user,
        tokenCredits: 200,
        reservedCredits: 5,
        reservations: [reservation],
      },
    ]);
    await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      removeReservations(mongoose.models.Balance, { user }, [reservation]),
    );
    const a = await balances.findOne({ tenantId: 'tenant-a', user });
    const b = await balances.findOne({ tenantId: 'tenant-b', user });
    expect(a?.reservedCredits).toBe(0);
    expect(a?.reservations).toEqual([]);
    expect(b?.reservedCredits).toBe(5);
    expect(b?.reservations).toEqual([reservation]);
    expect(b?.tokenCredits).toBe(200);
  });
});
