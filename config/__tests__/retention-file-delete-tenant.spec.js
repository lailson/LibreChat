const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, createMethods, runAsSystem } = require('@librechat/data-schemas');

describe('system file deletion tenant fence', () => {
  let server;
  let methods;
  const user = new mongoose.Types.ObjectId();
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    methods = createMethods(mongoose);
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('files').deleteMany({});
  });
  it.each([
    ['tenant-a', 'tenant-a'],
    ['legacy', null],
  ])('deletes only the %s record', async (_label, tenantId) => {
    const files = mongoose.connection.db.collection('files');
    await files.insertMany([
      { file_id: 'same-id', user, tenantId: 'tenant-b' },
      { file_id: 'same-id', user, ...(tenantId ? { tenantId } : {}) },
    ]);
    const result = await runAsSystem(async () =>
      methods.deleteFiles(['same-id'], String(user), tenantId),
    );
    expect(result.deletedCount).toBe(1);
    expect(result.deletedFiles[0].tenantId ?? null).toBe(tenantId);
    const remaining = await files.find({}).toArray();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].tenantId).toBe('tenant-b');
  });
});
