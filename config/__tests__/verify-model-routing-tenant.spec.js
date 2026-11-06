const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('../connect', () => jest.fn(async () => {}));
jest.mock('~/models', () => ({ getMultiplier: () => 1, getCacheMultiplier: () => null }));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  silentExit: (code) => {
    throw new Error(`exit:${code}`);
  },
}));

describe('verify-model-routing tenant selection', () => {
  let server;
  let main;
  let directory;
  let filename;
  beforeAll(async () => {
    mongoose.set('autoIndex', false);
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    ({ main } = require('../verify-model-routing'));
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-routing-'));
    filename = path.join(directory, 'config.yaml');
    fs.writeFileSync(
      filename,
      'modelSpecs:\n  list:\n    - name: test-model\n      label: Test\n      preset:\n        endpoint: expected\n        model: test-model\n',
    );
  }, 60000);
  afterAll(async () => {
    fs.rmSync(directory, { recursive: true, force: true });
    await mongoose.disconnect();
    await server.stop();
  });
  beforeEach(async () => {
    await mongoose.connection.db.collection('messages').deleteMany({});
    await mongoose.connection.db.collection('transactions').deleteMany({});
    await mongoose.connection.db.collection('messages').insertMany([
      {
        tenantId: 'tenant-a',
        messageId: 'same',
        conversationId: 'a',
        isCreatedByUser: false,
        createdAt: new Date(),
        sender: 'Test',
        endpoint: 'expected',
        model: 'test-model',
      },
      {
        tenantId: 'tenant-b',
        messageId: 'same',
        conversationId: 'b',
        isCreatedByUser: false,
        createdAt: new Date(),
        sender: 'Test',
        endpoint: 'wrong',
        model: 'test-model',
      },
    ]);
    await mongoose.connection.db.collection('transactions').insertOne({
      tenantId: 'tenant-b',
      messageId: 'same',
      tokenType: 'prompt',
      context: 'test',
      model: 'test-model',
      rate: 99,
      rawAmount: -1,
    });
  });
  const args = () => ['node', 'verify-model-routing', 'test-model', `--config=${filename}`];
  it('reports A as healthy despite unrelated routing and billing in B', async () => {
    await expect(main(args(), { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' })).rejects.toThrow('exit:0');
  });
  it.each([undefined, '', '__SYSTEM__'])('rejects unsafe tenant %p', async (tenant) => {
    await expect(main(args(), { LIBRECHAT_CLI_TENANT_ID: tenant })).rejects.toThrow(
      'A valid tenant ID is required',
    );
  });
});
