import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { FileSources, EModelEndpoint } from 'librechat-data-provider';
import { createMethods, createModels, runAsSystem } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import { sweepExpiredFiles } from './sweep';

describe('expired file sweep tenant configuration', () => {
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
  beforeEach(async () => {
    await mongoose.connection.db!.collection('files').deleteMany({});
  });

  it('uses each expired file tenant configuration, even with a configured global endpoint', async () => {
    const files = mongoose.connection.db!.collection('files');
    await files.insertMany([
      {
        file_id: 'file-a',
        tenantId: 'tenant-a',
        user: new mongoose.Types.ObjectId(),
        source: FileSources.openai,
        expiredAt: new Date(0),
      },
      {
        file_id: 'file-b',
        tenantId: 'tenant-b',
        user: new mongoose.Types.ObjectId(),
        source: FileSources.openai,
        expiredAt: new Date(1),
      },
    ]);
    const config = (version: string) =>
      ({ endpoints: { [EModelEndpoint.assistants]: { version } } }) as AppConfig;
    const loadAppConfig = jest.fn(async (options?: { tenantId?: string; failClosed?: boolean }) =>
      config(options?.tenantId === 'tenant-a' ? 'v1' : 'v2'),
    );
    const seen: Array<{ tenant?: string; version: string }> = [];
    const methods = createMethods(mongoose);
    const result = await runAsSystem(async () =>
      sweepExpiredFiles(
        { appConfig: config('v9'), loadAppConfig },
        {
          getExpiredFiles: methods.getExpiredFiles,
          incrementFileDeletionAttempts: methods.incrementFileDeletionAttempts,
          deferExpiredFile: methods.deferExpiredFile,
          processDeleteRequest: async ({ req, files: batch }) => {
            seen.push({ tenant: req.user.tenantId, version: req.body.version });
            return { deletedFileIds: batch.map((file) => file.file_id), failedFileIds: [] };
          },
          logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
      ),
    );
    expect(result).toEqual({ scanned: 2, deleted: 2, failed: 0 });
    expect(seen).toEqual([
      { tenant: 'tenant-a', version: '1' },
      { tenant: 'tenant-b', version: '2' },
    ]);
    expect(loadAppConfig).toHaveBeenCalledWith({ tenantId: 'tenant-a', failClosed: true });
    expect(loadAppConfig).toHaveBeenCalledWith({ tenantId: 'tenant-b', failClosed: true });
  });

  it('defers the file when its tenant configuration cannot be loaded', async () => {
    const files = mongoose.connection.db!.collection('files');
    await files.insertOne({
      file_id: 'file-a',
      tenantId: 'tenant-a',
      user: new mongoose.Types.ObjectId(),
      source: FileSources.openai,
      expiredAt: new Date(0),
    });
    const methods = createMethods(mongoose);
    const processDeleteRequest = jest.fn();
    const loadAppConfig = jest.fn().mockRejectedValue(new Error('offline'));
    const result = await runAsSystem(async () =>
      sweepExpiredFiles(
        {
          appConfig: { endpoints: { [EModelEndpoint.assistants]: { version: 'v9' } } } as AppConfig,
          loadAppConfig,
        },
        {
          getExpiredFiles: methods.getExpiredFiles,
          incrementFileDeletionAttempts: methods.incrementFileDeletionAttempts,
          deferExpiredFile: methods.deferExpiredFile,
          processDeleteRequest,
          logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
      ),
    );
    expect(result).toEqual({ scanned: 1, deleted: 0, failed: 1 });
    expect(processDeleteRequest).not.toHaveBeenCalled();
    expect((await files.findOne({ file_id: 'file-a' }))?.deletionAttempts).toBe(1);
  });

  it.each(['', '__SYSTEM__'])('never deletes a file with invalid tenant %p', async (tenantId) => {
    const files = mongoose.connection.db!.collection('files');
    await files.insertOne({
      file_id: 'invalid-file',
      tenantId,
      user: new mongoose.Types.ObjectId(),
      expiredAt: new Date(0),
    });
    const methods = createMethods(mongoose);
    const processDeleteRequest = jest.fn();
    const loadAppConfig = jest.fn().mockResolvedValue({});
    const result = await runAsSystem(async () =>
      sweepExpiredFiles(
        { loadAppConfig },
        {
          getExpiredFiles: methods.getExpiredFiles,
          incrementFileDeletionAttempts: methods.incrementFileDeletionAttempts,
          deferExpiredFile: methods.deferExpiredFile,
          processDeleteRequest,
          logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
      ),
    );
    expect(result).toEqual({ scanned: 1, deleted: 0, failed: 1 });
    expect(loadAppConfig).not.toHaveBeenCalled();
    expect(processDeleteRequest).not.toHaveBeenCalled();
  });
});
