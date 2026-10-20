import winston from 'winston';
import mongoose from 'mongoose';
import { Writable } from 'node:stream';
import { MongoMemoryServer } from 'mongodb-memory-server';
import logger, { baseLogFormat } from '~/config/winston';
import { debugTraverse } from '~/config/parsers';
import { createKeyMethods } from './key';
import { createModels } from '~/models';

/** The parse failure is about the plaintext, so the cipher is not what this suite exercises. */
jest.mock('~/crypto', () => ({
  encrypt: async (value: string) => value,
  decrypt: async (value: string) => value,
}));

let mongoServer: InstanceType<typeof MongoMemoryServer>;
let methods: ReturnType<typeof createKeyMethods>;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  Object.assign(mongoose.models, createModels(mongoose));
  methods = createKeyMethods(mongoose);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

describe('getUserKeyValues', () => {
  const userId = new mongoose.Types.ObjectId().toString();

  /* The debug format prints only request context for non-debug levels, so the safe metadata
     is asserted where it is rendered. */
  it.each([
    ['JSON', winston.format.json(), ['openAI', 'SyntaxError', '"valueLength":21']],
    ['debug', debugTraverse, []],
  ] as const)(
    'logs a parse failure without the key content in %s output',
    async (_label, output, fields) => {
      await methods.updateUserKey({ userId, name: 'openAI', value: 'canaryUserKeyMaterial' });
      const rendered: string[] = [];
      const capture = new winston.transports.Stream({
        format: winston.format.combine(baseLogFormat, output),
        stream: new Writable({
          write(chunk: Buffer, _encoding: string, done: () => void) {
            rendered.push(String(chunk));
            done();
          },
        }),
      });
      logger.add(capture);

      try {
        await expect(methods.getUserKeyValues({ userId, name: 'openAI' })).rejects.toThrow(
          'invalid_user_key',
        );
      } finally {
        logger.remove(capture);
      }

      const line = rendered.join('');
      expect(line).not.toContain('canary');
      expect(line).not.toContain('not valid JSON');
      expect(line).toContain('[getUserKeyValues]');
      expect(line).toContain(userId);
      fields.forEach((field) => expect(line).toContain(field));
    },
  );
});
