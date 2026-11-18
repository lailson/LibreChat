import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, runAsSystem } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import { sweepExpiredFiles } from './sweep';

describe('expired file sweep tenant isolation', () => {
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

  it('records the failed deletion only on the expired tenant file', async () => {
    const files = mongoose.connection.db!.collection('files');
    await files.insertMany([
      {
        file_id: 'same-file',
        tenantId: 'tenant-b',
        user: new mongoose.Types.ObjectId(),
        deletionAttempts: 0,
      },
      {
        file_id: 'same-file',
        tenantId: 'tenant-a',
        user: new mongoose.Types.ObjectId(),
        deletionAttempts: 0,
        expiredAt: new Date(0),
      },
    ]);
    const methods = createMethods(mongoose);
    const result = await runAsSystem(async () =>
      sweepExpiredFiles(
        { loadAppConfig: async () => ({}) as AppConfig },
        {
          getExpiredFiles: methods.getExpiredFiles,
          incrementFileDeletionAttempts: methods.incrementFileDeletionAttempts,
          deferExpiredFile: methods.deferExpiredFile,
          processDeleteRequest: async () => ({ deletedFileIds: [], failedFileIds: ['same-file'] }),
          logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
      ),
    );
    expect(result).toEqual({ scanned: 1, deleted: 0, failed: 1 });
    const a = await files.findOne({ file_id: 'same-file', tenantId: 'tenant-a' });
    const b = await files.findOne({ file_id: 'same-file', tenantId: 'tenant-b' });
    expect(a?.deletionAttempts).toBe(1);
    expect(a?.deletionRetryAt).toBeInstanceOf(Date);
    expect(b?.deletionAttempts).toBe(0);
    expect(b?.deletionRetryAt).toBeUndefined();
  });
});
