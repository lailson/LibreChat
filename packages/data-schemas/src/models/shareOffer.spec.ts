import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage } from '~/config/tenantContext';
import { createModels } from './index';

let server: MongoMemoryServer;
let models: ReturnType<typeof createModels>;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  models = createModels(mongoose);
  await Promise.all([models.ShareOffer.init(), models.ShareGrant.init()]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

it('prevents overlapping active offers globally while allowing a new offer after decline', async () => {
  const data = {
    resourceType: 'agent',
    resourceId: new mongoose.Types.ObjectId(),
    recipientId: new mongoose.Types.ObjectId(),
    senderId: new mongoose.Types.ObjectId(),
    requestedRoleId: new mongoose.Types.ObjectId(),
    status: 'pending',
  };
  const inTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
    tenantStorage.run({ tenantId }, fn);
  const first = await inTenant('a', () => new models.ShareOffer(data).save());
  await expect(
    inTenant('a', () => new models.ShareOffer({ ...data, status: 'deferred' }).save()),
  ).rejects.toMatchObject({ code: 11000 });
  await expect(inTenant('b', () => new models.ShareOffer(data).save())).rejects.toMatchObject({
    code: 11000,
  });
  await inTenant('a', () =>
    models.ShareOffer.updateOne({ _id: first._id }, { status: 'declined' }).exec(),
  );
  await expect(inTenant('a', () => new models.ShareOffer(data).save())).resolves.toBeDefined();
  expect(await inTenant('a', () => models.ShareOffer.countDocuments().exec())).toBe(2);
  expect(await inTenant('b', () => models.ShareOffer.countDocuments().exec())).toBe(0);
});
