const fs = require('fs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/server/utils', () => ({ sendEmail: jest.fn(async () => {}) }));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));

describe('send-welcome-emails tenant selection', () => {
  let server;
  let main;
  let sendEmail;
  let savedFrom;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../send-welcome-emails'));
    ({ sendEmail } = require('~/server/utils'));
    savedFrom = process.env.EMAIL_FROM;
    process.env.EMAIL_FROM = 'sender@example.test';
  }, 60000);
  afterAll(async () => {
    if (savedFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = savedFrom;
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('users').deleteMany({});
    await mongoose.connection.db.collection('users').insertMany([
      { tenantId: 'tenant-a', email: 'a@example.test', name: 'A' },
      { tenantId: 'tenant-b', email: 'b@example.test', name: 'B' },
    ]);
    jest.spyOn(mongoose, 'disconnect').mockResolvedValue();
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());
  it('sends only to A and records a tenant-scoped sent key', async () => {
    await expect(
      main(['node', 'send-welcome', '--yes'], { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }),
    ).rejects.toThrow('exit:0');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].email).toBe('a@example.test');
    const sent = JSON.parse(fs.writeFileSync.mock.calls[0][1]);
    expect(Object.keys(sent)).toEqual(['tenant-a:a@example.test']);
  });
  it('refuses ambiguous legacy sent records rather than sending again', async () => {
    fs.existsSync.mockReturnValue(true);
    jest
      .spyOn(fs, 'readFileSync')
      .mockReturnValue(JSON.stringify({ 'a@example.test': '2020-01-01' }));
    await expect(
      main(['node', 'send-welcome', '--yes'], { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' }),
    ).rejects.toThrow('Legacy sent log entries');
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it.each([undefined, '', '__SYSTEM__'])(
    'rejects unsafe tenant %p before sending',
    async (tenant) => {
      await expect(
        main(['node', 'send-welcome', '--yes'], { LIBRECHAT_CLI_TENANT_ID: tenant }),
      ).rejects.toThrow('A valid tenant ID is required');
      expect(sendEmail).not.toHaveBeenCalled();
    },
  );
});
