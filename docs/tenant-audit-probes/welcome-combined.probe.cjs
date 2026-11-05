const fs = require('fs');
const os = require('os');
const path = require('path');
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

test('the two scripts share per-tenant sent history', async () => {
  const server = await MongoMemoryServer.create();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-combined-'));
  const file = path.join(dir, 'recipients.json');
  fs.writeFileSync(file, JSON.stringify([{ name: 'A', email: 'a@example.test' }]));
  const priorFrom = process.env.EMAIL_FROM;
  try {
    mongoose.set('autoIndex', false);
    await mongoose.connect(server.getUri());
    createModels(mongoose);
    await mongoose.connection.db.collection('users').insertMany([
      { tenantId: 'tenant-a', email: 'a@example.test', name: 'A' },
      { tenantId: 'tenant-b', email: 'a@example.test', name: 'B' },
    ]);
    const first = require('../send-welcome-emails').main;
    const second = require('../send-welcome-emails-list').main;
    const { sendEmail } = require('~/server/utils');
    process.env.EMAIL_FROM = 'sender@example.test';
    jest.spyOn(mongoose, 'disconnect').mockResolvedValue();
    let sentLog;
    const origExists = fs.existsSync;
    const origRead = fs.readFileSync;
    const origWrite = fs.writeFileSync;
    jest
      .spyOn(fs, 'existsSync')
      .mockImplementation((p) =>
        String(p).endsWith('.sent-welcome-emails.json') ? sentLog != null : origExists(p),
      );
    jest
      .spyOn(fs, 'readFileSync')
      .mockImplementation((p, ...args) =>
        String(p).endsWith('.sent-welcome-emails.json') ? sentLog : origRead(p, ...args),
      );
    jest.spyOn(fs, 'writeFileSync').mockImplementation((p, data, ...args) => {
      if (String(p).endsWith('.sent-welcome-emails.json')) {
        sentLog = data;
        return;
      }
      return origWrite(p, data, ...args);
    });
    const env = { LIBRECHAT_CLI_TENANT_ID: 'tenant-a' };
    await expect(first(['node', 'welcome', '--yes'], env)).rejects.toThrow('exit:0');
    await expect(second(['node', 'welcome-list', `--file=${file}`, '--yes'], env)).rejects.toThrow(
      'exit:0',
    );
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(Object.keys(JSON.parse(sentLog))).toEqual(['tenant-a:a@example.test']);
  } finally {
    jest.restoreAllMocks();
    if (priorFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = priorFrom;
    await mongoose.disconnect();
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 60000);
