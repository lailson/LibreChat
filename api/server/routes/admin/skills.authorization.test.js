const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { PrincipalType } = require('librechat-data-provider');
const {
  createModels,
  tenantStorage,
  runAsSystem,
  SystemCapabilities,
} = require('@librechat/data-schemas');

let mockUser;
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, _res, next) => {
    req.user = mockUser;
    require('@librechat/data-schemas').tenantStorage.run({ tenantId: mockUser.tenantId }, next);
  },
}));
jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = {};
  next();
});
jest.mock('~/server/services/Config', () => ({ getAppConfig: async () => ({}) }));
jest.mock('~/server/services/Skills/sync', () => ({
  getGitHubSkillSyncRunnerForRequest: () => {
    throw new Error('Unauthorized runner access');
  },
}));
jest.mock('~/models', () => require('@librechat/data-schemas').createMethods(require('mongoose')));

const methods = require('~/models');
// Real capability middleware, real grant/principal queries, and the production router.
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const router = require('./skills');

describe('platform skill sync routes with tenant administrators', () => {
  let server;
  const app = express();
  app.use(express.json());
  app.use('/api/admin/skills', router);

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    await runAsSystem(async () => {
      await methods.seedSystemGrants();
      for (const tenantId of ['tenant-a', 'tenant-b']) {
        await mongoose.models.SystemGrant.create(
          [
            SystemCapabilities.ACCESS_ADMIN,
            SystemCapabilities.MANAGE_SKILLS,
            SystemCapabilities.READ_SKILLS,
          ].map((capability) => ({
            tenantId,
            capability,
            principalType: PrincipalType.ROLE,
            principalId: 'ADMIN',
          })),
        );
      }
    });
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it.each(['tenant-a', 'tenant-b'])(
    'denies all three platform mutation routes to %s',
    async (tenantId) => {
      mockUser = { id: new mongoose.Types.ObjectId().toString(), role: 'ADMIN', tenantId };
      await tenantStorage.run({ tenantId }, async () => {
        expect(await hasCapability(mockUser, SystemCapabilities.ACCESS_ADMIN)).toBe(true);
        expect(await hasCapability(mockUser, SystemCapabilities.MANAGE_SKILLS)).toBe(true);
      });
      for (const [verb, path] of [
        ['post', '/sync/run'],
        ['put', '/sync/credentials/github-test'],
        ['delete', '/sync/credentials/github-test'],
      ]) {
        const response = await request(app)
          [verb](`/api/admin/skills${path}`)
          .send({ token: 'test-token' });
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ message: 'Forbidden' });
      }
      expect(await runAsSystem(() => mongoose.models.SkillSyncCredential.countDocuments({}))).toBe(
        0,
      );
    },
  );
});
