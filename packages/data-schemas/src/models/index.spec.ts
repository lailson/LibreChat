import mongoose from 'mongoose';
import { MongoServerError } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { migrateTenantIndexes } from '~/migrations/tenantIndexes';
import { createModels } from './index';
import logger from '~/config/winston';

describe('index build diagnostics', () => {
  const instance = new mongoose.Mongoose();
  instance.set('autoIndex', false);
  instance.set('autoCreate', false);
  const models = createModels(instance);

  afterEach(() => jest.restoreAllMocks());

  it.each([85, 86])('explains offline migration for legacy index conflict code %i', (code) => {
    const error = new MongoServerError({ message: 'Index options conflict', code });
    const log = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    models.Role.emit('index', error);
    expect(log).toHaveBeenCalledWith('Index build failed for "Role": Index options conflict');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('This may be a legacy tenant-index conflict.'),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('stop all API replicas'));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('npm run migrate:tenant-indexes:dry-run'),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Keep writers stopped until the migration succeeds.'),
    );
  });

  it.each([11000, 13, 67])(
    'does not prescribe a tenant migration for unrelated error code %i',
    (code) => {
      const error = new MongoServerError({ message: 'Other index failure', code });
      const log = jest.spyOn(logger, 'error').mockImplementation(() => logger);
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
      models.Role.emit('index', error);
      expect(log).toHaveBeenCalledWith('Index build failed for "Role": Other index failure');
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('does not suggest the migration for a collection outside its scope', () => {
    jest.spyOn(logger, 'error').mockImplementation(() => logger);
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    models.Balance.emit('index', new MongoServerError({ message: 'Index conflict', code: 85 }));
    expect(warn).not.toHaveBeenCalled();
  });

  it('boots cleanly after migrating all reported legacy unique indexes', async () => {
    const server = await MongoMemoryServer.create();
    const database = new mongoose.Mongoose();
    database.set('autoIndex', false);
    database.set('autoCreate', false);
    const reboot = new mongoose.Mongoose();
    const log = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    const legacyIndexes = [
      { model: 'Role', collection: 'roles', field: 'name' },
      { model: 'AccessRole', collection: 'accessroles', field: 'accessRoleId' },
      { model: 'MCPServer', collection: 'mcpservers', field: 'serverName' },
      { model: 'AgentCategory', collection: 'agentcategories', field: 'value' },
      { model: 'Message', collection: 'messages', field: 'messageId' },
      { model: 'Preset', collection: 'presets', field: 'presetId' },
    ] as const;
    try {
      await database.connect(server.getUri());
      await Promise.all(
        legacyIndexes.map(async ({ collection, field }) => {
          const rows = database.connection.db!.collection(collection);
          await rows.createIndex({ [field]: 1 }, { unique: true });
          await rows.insertOne({ [field]: 'shared', user: 'owner' });
        }),
      );
      const models = createModels(database);
      for (const { model, collection, field } of legacyIndexes) {
        await expect(models[model].createIndexes()).rejects.toMatchObject({ code: 86 });
        expect(log).toHaveBeenCalledWith(
          expect.stringContaining(`Index build failed for "${model}"`),
        );
        const rows = database.connection.db!.collection(collection);
        expect((await rows.indexes()).find((index) => index.name === `${field}_1`)?.unique).toBe(
          true,
        );
        await expect(rows.insertOne({ [field]: 'shared', user: 'owner' })).rejects.toThrow(
          /E11000/,
        );
      }
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('npm run migrate:tenant-indexes'));

      const migration = await migrateTenantIndexes(database.connection);
      expect(migration.errors).toEqual([]);
      expect(migration.dropped).toEqual(
        expect.arrayContaining(
          legacyIndexes.map(({ collection, field }) => `${collection}.${field}_1`),
        ),
      );
      await database.disconnect();
      log.mockClear();
      warn.mockClear();

      await reboot.connect(server.getUri());
      const bootModels = createModels(reboot);
      await Promise.all(Object.values(bootModels).map((model) => model.init()));
      expect(log).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      for (const { collection, field } of legacyIndexes) {
        const rows = reboot.connection.db!.collection(collection);
        await expect(rows.insertOne({ [field]: 'shared', user: 'owner' })).rejects.toThrow(
          /E11000/,
        );
        await expect(
          rows.insertOne({ [field]: 'shared', user: 'owner', tenantId: 'another-tenant' }),
        ).resolves.toMatchObject({ acknowledged: true });
      }
    } finally {
      await database.disconnect();
      await reboot.disconnect();
      await server.stop();
    }
  }, 30_000);

  it('does not attach duplicate listeners or log on a successful build', () => {
    const before = models.Role.listenerCount('index');
    createModels(instance);
    expect(models.Role.listenerCount('index')).toBe(before);
    const log = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    models.Role.emit('index', null);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
