const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/cache/banViolation', () => jest.fn(async () => {}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));

describe('ban-user tenant selection', () => {
  let server;
  let main;
  let banViolation;
  let userA;
  let userB;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../ban-user'));
    banViolation = require('~/cache/banViolation');
  }, 60000);
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('users').deleteMany({});
    userA = new mongoose.Types.ObjectId();
    userB = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('users').insertMany([
      { _id: userB, email: 'same@example.test', tenantId: 'tenant-b' },
      { _id: userA, email: 'same@example.test', tenantId: 'tenant-a' },
    ]);
  });
  it('bans the selected tenant user when emails are identical', async () => {
    await expect(main(['node', 'ban-user', 'same@example.test', '10', 'tenant-a'])).rejects.toThrow(
      'exit:0',
    );
    expect(String(banViolation.mock.calls[0][2].user_id)).toBe(String(userA));
  });
  it.each([undefined, '', '__SYSTEM__'])('rejects unsafe tenant %p', async (tenant) => {
    await expect(main(['node', 'ban-user', 'same@example.test', '10', tenant])).rejects.toThrow();
    expect(banViolation).not.toHaveBeenCalled();
  });
});
