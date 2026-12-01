import mongoose from 'mongoose';
import { AIMessage } from '@langchain/core/messages';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { BaseChatModelParams } from '@langchain/core/language_models/chat_models';
import type { BalanceConfig, IBalance } from '@librechat/data-schemas';
import type { ChatResult } from '@langchain/core/outputs';
import type { UsageMetadata } from '../../stream/interfaces/IJobStore';
import type { RecordUsageDeps } from '../usage';
import { checkBalance, weeklyChargeContext } from '../../middleware/checkBalance';
import { withTransientRetry, createTransientRetryHandler } from './transient';
import { productionTxDeps } from '~/utils/tokens.deps.helper';
import { recordCollectedUsage } from '../usage';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const CREDIT_CHECK_TIMEOUT =
  'OpenRouter could not verify available credits for this request in time. Retry shortly.';
const MODEL = 'gpt-4o-mini';
const PROMPT_TOKENS = 1000;
const COMPLETION_TOKENS = 500;

/** A chat model whose request goes through LangChain's caller, as the provider clients' do. */
class ProviderModel extends BaseChatModel {
  constructor(
    fields: BaseChatModelParams,
    private readonly openResponse: () => Promise<string>,
  ) {
    super(fields);
  }

  _llmType(): string {
    return 'provider-test';
  }

  async _generate(): Promise<ChatResult> {
    const text = await this.caller.call(this.openResponse);
    const message = new AIMessage({
      content: text,
      usage_metadata: {
        input_tokens: PROMPT_TOKENS,
        output_tokens: COMPLETION_TOKENS,
        total_tokens: PROMPT_TOKENS + COMPLETION_TOKENS,
      },
    });
    return { generations: [{ text, message }] };
  }
}

describe('a retried credit check timeout against the real billing store', () => {
  let mongoServer: MongoMemoryServer;
  let methods: ReturnType<typeof createMethods>;
  let Balance: mongoose.Model<IBalance>;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    Balance = mongoose.models.Balance as mongoose.Model<IBalance>;
    methods = createMethods(mongoose, productionTxDeps);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    await mongoose.connection.dropDatabase();
  });

  it('reserves once, settles one usage and releases the reservation once', async () => {
    const user = new mongoose.Types.ObjectId().toString();
    const startingCredits = 1_000_000;
    await Balance.create({ user, tokenCredits: startingCredits });
    const balanceConfig: BalanceConfig = { enabled: true };
    const reserveBalance = jest.fn(methods.reserveBalance);
    const releaseBalanceReservation = jest.fn(methods.releaseBalanceReservation);
    const insertMany = jest.fn(methods.bulkInsertTransactions);
    const updateBalance = jest.fn(methods.updateBalance);

    /** Admission, as BaseClient does it before the run: one reservation for the request. */
    const reservation = await checkBalance(
      { txData: { user, tokenType: 'prompt', amount: PROMPT_TOKENS, model: MODEL } },
      {
        getMultiplier: methods.getMultiplier,
        reserveBalance,
        renewBalanceReservation: methods.renewBalanceReservation,
        releaseBalanceReservation,
        logViolation: jest.fn(),
        balanceConfig,
      },
    );

    /** The run: the first request hits the credit check timeout, the extra attempt succeeds. */
    const openResponse = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(Object.assign(new Error(CREDIT_CHECK_TIMEOUT), { status: 400 }))
      .mockResolvedValueOnce('Hello');
    const collectedUsage: UsageMetadata[] = [];
    const model = new ProviderModel(
      withTransientRetry(
        {
          maxRetries: 6,
          callbacks: [
            {
              handleLLMEnd(output) {
                const message = (output.generations[0]?.[0] as { message?: AIMessage }).message;
                if (message?.usage_metadata != null) {
                  collectedUsage.push({ ...message.usage_metadata, model: MODEL } as UsageMetadata);
                }
              },
            },
          ],
        },
        createTransientRetryHandler(),
      ),
      openResponse,
    );
    await expect(model.invoke('hi')).resolves.toMatchObject({ content: 'Hello' });

    /** Settlement, as AgentClient.recordCollectedUsage does it: the bulk path, real store. */
    await recordCollectedUsage(
      {
        spendTokens: methods.spendTokens as RecordUsageDeps['spendTokens'],
        spendStructuredTokens:
          methods.spendStructuredTokens as RecordUsageDeps['spendStructuredTokens'],
        pricing: {
          getMultiplier: methods.getMultiplier,
          getCacheMultiplier: methods.getCacheMultiplier,
        },
        bulkWriteOps: { insertMany, updateBalance },
      },
      {
        user,
        conversationId: 'convo-1',
        model: MODEL,
        context: 'message',
        balance: balanceConfig,
        weekly: weeklyChargeContext(balanceConfig, reservation),
        transactions: { enabled: true },
        collectedUsage,
      },
    );
    await reservation.release();

    expect(openResponse).toHaveBeenCalledTimes(2);
    expect(reserveBalance).toHaveBeenCalledTimes(1);
    expect(collectedUsage).toHaveLength(1);
    expect(insertMany).toHaveBeenCalledTimes(1);
    expect(updateBalance).toHaveBeenCalledTimes(1);
    expect(releaseBalanceReservation).toHaveBeenCalledTimes(1);

    const transactions = await mongoose.models.Transaction.find({ user }).lean();
    expect(transactions).toHaveLength(2);
    const promptRate = methods.getMultiplier({ model: MODEL, tokenType: 'prompt' });
    const completionRate = methods.getMultiplier({ model: MODEL, tokenType: 'completion' });
    const stored = await Balance.findOne({ user }).select('+reservations').lean();
    expect(stored?.tokenCredits).toBeCloseTo(
      startingCredits - PROMPT_TOKENS * promptRate - COMPLETION_TOKENS * completionRate,
      0,
    );
    expect(stored?.reservations ?? []).toEqual([]);
  });
});
