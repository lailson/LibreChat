import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { assertShareOfferIndexes, migrateShareOfferIndexes } from './shareOfferIndexes';
import { createShareOfferMethods } from '~/methods/shareOffer';
import { createShareOfferModel } from '~/models/shareOffer';
import { createShareGrantModel } from '~/models/shareGrant';

it('rejects duplicates before building and verifies indexes with autoIndex disabled', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  await db.connect(server.getUri(), { autoIndex: false });
  const Offer = createShareOfferModel(db);
  createShareGrantModel(db);
  try {
    const data = {
      resourceType: 'agent',
      resourceId: new db.Types.ObjectId(),
      senderId: new db.Types.ObjectId(),
      recipientId: new db.Types.ObjectId(),
      requestedRoleId: new db.Types.ObjectId(),
      status: 'pending',
    };
    await Offer.createCollection();
    await db.models.ShareGrant.createCollection();
    await expect(assertShareOfferIndexes(db)).rejects.toThrow('uniqueness index');
    const methods = createShareOfferMethods(db);
    await expect(
      methods.createShareOffer({
        ...data,
        resourceId: String(data.resourceId),
        senderId: String(data.senderId),
        recipientId: String(data.recipientId),
        requestedRoleId: String(data.requestedRoleId),
        resourceType: 'agent',
      }),
    ).rejects.toThrow('uniqueness index');
    await Offer.create([data, data]);
    await expect(migrateShareOfferIndexes(db)).rejects.toThrow('duplicate identities');
    await Offer.deleteMany({});
    await migrateShareOfferIndexes(db);
    await migrateShareOfferIndexes(db);
    await Offer.create(data);
    await expect(Offer.create(data)).rejects.toMatchObject({ code: 11000 });
  } finally {
    await db.disconnect();
    await server.stop();
  }
});

it('creates global indexes without mutating offers in either tenant', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  await db.connect(server.getUri(), { autoIndex: false });
  const Offer = createShareOfferModel(db);
  const Grant = createShareGrantModel(db);
  try {
    await Offer.createCollection();
    await Grant.createCollection();
    const recipientId = new db.Types.ObjectId();
    const senderId = new db.Types.ObjectId();
    const requestedRoleId = new db.Types.ObjectId();
    await Offer.collection.insertMany([
      {
        tenantId: 'tenant-a',
        resourceType: 'agent',
        resourceId: new db.Types.ObjectId(),
        recipientId,
        senderId,
        requestedRoleId,
        status: 'pending',
      },
      {
        tenantId: 'tenant-b',
        resourceType: 'agent',
        resourceId: new db.Types.ObjectId(),
        recipientId,
        senderId,
        requestedRoleId,
        status: 'pending',
      },
    ]);
    const before = await Offer.collection.find({}).sort({ tenantId: 1 }).toArray();
    await migrateShareOfferIndexes(db);
    await migrateShareOfferIndexes(db);
    expect(await Offer.collection.find({}).sort({ tenantId: 1 }).toArray()).toEqual(before);
    await expect(assertShareOfferIndexes(db)).resolves.toBeUndefined();
  } finally {
    await db.disconnect();
    await server.stop();
  }
});
