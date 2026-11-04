import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { createAgentCategoryMethods } from './agentCategory';
import { createModels } from '~/models';

describe('boot category initialization', () => {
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
  beforeEach(async () => mongoose.connection.db!.collection('agentcategories').deleteMany({}));
  it('updates legacy categories without modifying the same category in other tenants', async () => {
    const categories = mongoose.connection.db!.collection('agentcategories');
    await categories.insertMany([
      { value: 'general', tenantId: 'tenant-a', label: 'aaa', order: 99, custom: false },
      { value: 'general', tenantId: 'tenant-b', label: 'bbb', order: 99, custom: false },
      { value: 'general', label: 'zzz', order: 99, custom: false },
    ]);
    await runAsSystem(async () => createAgentCategoryMethods(mongoose).ensureDefaultCategories());
    expect((await categories.findOne({ value: 'general', tenantId: 'tenant-a' }))?.label).toBe(
      'aaa',
    );
    expect((await categories.findOne({ value: 'general', tenantId: 'tenant-b' }))?.label).toBe(
      'bbb',
    );
    expect((await categories.findOne({ value: 'general', tenantId: null }))?.label).toBe(
      'com_agents_category_general',
    );
  });
  it('creates a missing global category even when both tenants already have it', async () => {
    const categories = mongoose.connection.db!.collection('agentcategories');
    await categories.insertMany([
      { value: 'general', tenantId: 'tenant-a', label: 'A', order: 99, custom: true },
      { value: 'general', tenantId: 'tenant-b', label: 'B', order: 99, custom: true },
    ]);
    await runAsSystem(async () => {
      const methods = createAgentCategoryMethods(mongoose);
      await methods.ensureDefaultCategories();
      await methods.ensureDefaultCategories();
    });
    expect(await categories.countDocuments({ value: 'general', tenantId: null })).toBe(1);
    expect((await categories.findOne({ value: 'general', tenantId: 'tenant-a' }))?.label).toBe('A');
    expect((await categories.findOne({ value: 'general', tenantId: 'tenant-b' }))?.label).toBe('B');
  });
  it('retains tenant-scoped initialization for an explicit tenant', async () => {
    const categories = mongoose.connection.db!.collection('agentcategories');
    await categories.insertOne({
      value: 'general',
      tenantId: 'tenant-b',
      label: 'B',
      order: 99,
      custom: true,
    });
    await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      createAgentCategoryMethods(mongoose).ensureDefaultCategories(),
    );
    expect(await categories.countDocuments({ value: 'general', tenantId: 'tenant-a' })).toBe(1);
    expect((await categories.findOne({ value: 'general', tenantId: 'tenant-b' }))?.label).toBe('B');
    expect(await categories.countDocuments({ tenantId: null })).toBe(0);
  });
});
