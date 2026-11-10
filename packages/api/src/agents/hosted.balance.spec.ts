import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, toolCallValues } from '@librechat/data-schemas';
import { recordCollectedUsage } from './usage';
import { extractSearchCost } from './hosted';

describe('hosted search reaches the balance', () => {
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

  it('debits Grok, Gemini and Claude searches as one search row', async () => {
    const db = mongoose.connection.db!;
    const user = new mongoose.Types.ObjectId();
    await db.collection('balances').insertOne({ user, tokenCredits: 100_000 });

    const calls = [
      {
        output: {
          response_metadata: { output: [{ type: 'web_search_call', status: 'completed' }] },
        },
        context: { provider: 'openai', baseURL: 'https://api.x.ai/v1' },
      },
      {
        output: {
          response_metadata: {
            grounding_metadata: {
              webSearchQueries: ['q1', 'q2'],
              groundingChunks: [{ web: { uri: 'https://a' } }],
            },
          },
        },
        context: { provider: 'vertexai', model: 'gemini-3.7-flash' },
      },
      {
        output: {
          content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result' }] }],
        },
        context: { provider: 'anthropic', model: 'claude-haiku-4-5' },
      },
    ];
    const collectedUsage = calls.map(({ output, context }) => ({
      input_tokens: 0,
      output_tokens: 0,
      search_cost: extractSearchCost(output, { rates: toolCallValues, ...context }),
    }));
    expect(collectedUsage.map((usage) => usage.search_cost)).toEqual([5000, 28000, 10000]);

    const methods = createMethods(mongoose);
    await recordCollectedUsage(
      {
        spendTokens: jest.fn(),
        spendStructuredTokens: jest.fn(),
        pricing: { getMultiplier: () => 1, getCacheMultiplier: () => null },
        bulkWriteOps: {
          insertMany: methods.bulkInsertTransactions,
          updateBalance: methods.updateBalance,
        },
      },
      {
        user: String(user),
        conversationId: 'conversation',
        model: 'model',
        balance: { enabled: true },
        transactions: { enabled: true },
        collectedUsage,
      },
    );

    const search = await db
      .collection('transactions')
      .find({ user, tokenType: 'search' })
      .toArray();
    expect(search).toHaveLength(1);
    expect(search[0].tokenValue).toBe(-43000);
    expect((await db.collection('balances').findOne({ user }))?.tokenCredits).toBe(57_000);
  });
});
