import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { runAsSystem } from '~/config/tenantContext';
import { createModels } from '~/models';
import { createFileMethods } from './file';

describe('boot preview recovery across tenants', () => {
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

  it('marks only stale pending previews in both tenants', async () => {
    const files = mongoose.connection.db!.collection('files');
    const stale = new Date(Date.now() - 10 * 60_000);
    const fresh = new Date();
    await files.insertMany([
      { file_id: 'old-a', tenantId: 'tenant-a', status: 'pending', updatedAt: stale },
      { file_id: 'old-b', tenantId: 'tenant-b', status: 'pending', updatedAt: stale },
      { file_id: 'fresh-a', tenantId: 'tenant-a', status: 'pending', updatedAt: fresh },
      { file_id: 'ready-b', tenantId: 'tenant-b', status: 'ready', updatedAt: stale },
    ]);
    const count = await runAsSystem(() => createFileMethods(mongoose).sweepOrphanedPreviews());
    expect(count).toBe(2);
    const rows = await files.find({}).toArray();
    expect(
      rows
        .filter((f) => f.status === 'failed')
        .map((f) => f.file_id)
        .sort(),
    ).toEqual(['old-a', 'old-b']);
    expect(rows.find((f) => f.file_id === 'fresh-a')?.status).toBe('pending');
    expect(rows.find((f) => f.file_id === 'ready-b')?.status).toBe('ready');
  });
});
