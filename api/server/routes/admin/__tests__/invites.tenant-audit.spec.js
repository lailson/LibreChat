const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    req.user = { id: 'fake-admin', role: 'ADMIN', tenantId: 'tenant-a' };
    return require('@librechat/data-schemas').tenantStorage.run(
      { tenantId: 'tenant-a' },
      async () => next(),
    );
  },
  checkAdmin: (req, res, next) => next(),
}));
jest.mock('~/server/utils', () => ({
  ...jest.requireActual('~/server/utils'),
  sendEmail: jest.fn().mockResolvedValue(undefined),
}));

const { sendEmail } = require('~/server/utils');
require('~/db/models');

describe('admin invites across tenants', () => {
  let server;
  let app;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    app = express();
    app.use(express.json());
    app.use('/invites', require('../invites'));
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  it('invites in A despite a B user and neither lists nor revokes the B invite', async () => {
    const db = mongoose.connection.db;
    const email = 'shared@example.test';
    const foreignInviteId = new mongoose.Types.ObjectId();
    await db.collection('users').insertOne({ email, tenantId: 'tenant-b' });
    await db.collection('tokens').insertOne({
      _id: foreignInviteId,
      userId: new mongoose.Types.ObjectId(),
      type: 'invite',
      email,
      token: 'fake-hash',
      tenantId: 'tenant-b',
      expiresAt: new Date(Date.now() + 3600000),
    });
    const created = await request(app).post('/invites').send({ email });
    expect(created.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(
      await db.collection('tokens').countDocuments({ type: 'invite', email, tenantId: 'tenant-a' }),
    ).toBe(1);
    const listed = await request(app).get('/invites');
    expect(listed.status).toBe(200);
    expect(listed.body.map((token) => token.email)).toEqual([email]);
    expect(listed.body[0]._id).not.toBe(String(foreignInviteId));
    const revoked = await request(app).delete(`/invites/${foreignInviteId}`);
    expect(revoked.status).toBe(404);
    expect(
      await db.collection('tokens').countDocuments({ _id: foreignInviteId, tenantId: 'tenant-b' }),
    ).toBe(1);
  }, 30000);
});
