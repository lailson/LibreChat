import type { AppConfig, IBalance } from '@librechat/data-schemas';
import type { ChatCompletionRunEnvelope } from '../envelope';
import type { AgentExecutionConnection } from './host';
import type { ExecuteAgentRunParams } from './host';
import type { AgentRunBillingDb } from './balance';
import { AgentRunBalanceRefusal } from './balance';
import { GenerationJobManager } from '~/stream';
import { executeAgentRun } from './host';

jest.mock('~/stream', () => ({
  GenerationJobManager: {
    createJob: jest.fn(),
    beginProviderExecution: jest.fn(),
    completeJob: jest.fn(),
    markProviderExecutionDrained: jest.fn(),
  },
}));

const manager = GenerationJobManager as jest.Mocked<typeof GenerationJobManager>;

/** Balance off and no usage recorded: the lifecycle specs never touch the store. */
const offBilling = { db: {} as AgentRunBillingDb, refuse: jest.fn() };

function createEnvelope(): ChatCompletionRunEnvelope {
  return {
    version: 1,
    protocol: 'chat.completions',
    requestId: 'request-1',
    receivedAt: 1,
    principal: { userId: 'user-1' },
    payload: {
      model: 'agent-1',
      messages: [{ role: 'user', content: 'hello' }],
    },
  };
}

describe('executeAgentRun', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    manager.createJob.mockResolvedValue({
      streamId: 'run-1',
      createdAt: 10,
      status: 'running',
      abortController: new AbortController(),
      metadata: { providerExecutionId: 'provider-1' },
    } as never);
    manager.beginProviderExecution.mockResolvedValue(true);
    manager.completeJob.mockResolvedValue(true);
    manager.markProviderExecutionDrained.mockResolvedValue(true);
  });

  it('executes and settles from an envelope without HTTP request or response objects', async () => {
    const execute = jest.fn(async () => 'done');

    await expect(
      executeAgentRun({
        envelope: createEnvelope(),
        runId: 'run-1',
        conversationId: 'conversation-1',
        isPrincipalActive: async () => true,
        billing: offBilling,
        execute,
      }),
    ).resolves.toBe('done');

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1' }),
      expect.objectContaining({ admit: expect.any(Function) }),
    );
    expect(manager.completeJob).toHaveBeenCalledWith('run-1', undefined, 10);
    expect(manager.markProviderExecutionDrained).toHaveBeenCalledWith('run-1', 10, 'provider-1');
  });

  it('aborts the enrolled run when the transport closes', async () => {
    let closeListener: (() => void) | undefined;
    const connection: AgentExecutionConnection = {
      isClosed: () => false,
      onClose: (listener) => {
        closeListener = listener;
        return () => {
          closeListener = undefined;
        };
      },
    };

    await executeAgentRun({
      envelope: createEnvelope(),
      runId: 'run-1',
      conversationId: 'conversation-1',
      connection,
      isPrincipalActive: async () => true,
      billing: offBilling,
      execute: async (execution) => {
        closeListener?.();
        expect(execution.signal.aborted).toBe(true);
      },
    });
  });

  it('settles failed execution with terminal error evidence', async () => {
    const failure = new Error('provider failed');

    await expect(
      executeAgentRun({
        envelope: createEnvelope(),
        runId: 'run-1',
        conversationId: 'conversation-1',
        isPrincipalActive: async () => true,
        billing: offBilling,
        execute: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);

    expect(manager.completeJob).toHaveBeenCalledWith('run-1', 'Remote agent execution failed', 10);
  });

  it('renders an execution error before terminal settlement', async () => {
    const events: string[] = [];
    manager.completeJob.mockImplementation(async () => {
      events.push('settled');
      return true;
    });

    await expect(
      executeAgentRun({
        envelope: createEnvelope(),
        runId: 'run-1',
        conversationId: 'conversation-1',
        isPrincipalActive: async () => true,
        billing: offBilling,
        execute: async () => {
          throw new Error('provider failed');
        },
        handleExecutionError: () => {
          events.push('rendered');
          return 'handled';
        },
      }),
    ).resolves.toBe('handled');

    expect(events).toEqual(['rendered', 'settled']);
  });

  it('passes the canonical aborted signal to execution error handling', async () => {
    let closeListener: (() => void) | undefined;
    const handleExecutionError = jest.fn<string, [unknown, AbortSignal?]>(() => 'handled');
    const abortError = Object.assign(new Error('request aborted'), { name: 'AbortError' });

    await expect(
      executeAgentRun({
        envelope: createEnvelope(),
        runId: 'run-1',
        conversationId: 'conversation-1',
        connection: {
          isClosed: () => false,
          onClose: (listener) => {
            closeListener = listener;
            return () => undefined;
          },
        },
        isPrincipalActive: async () => true,
        billing: offBilling,
        execute: async () => {
          closeListener?.();
          throw abortError;
        },
        handleExecutionError,
      }),
    ).resolves.toBe('handled');

    expect(handleExecutionError).toHaveBeenCalledWith(abortError, expect.any(AbortSignal));
    const executionSignal = handleExecutionError.mock.calls[0]?.[1];
    expect(executionSignal).toBeDefined();
    expect(executionSignal?.aborted).toBe(true);
  });

  it('settles even when trailing-write registration fails', async () => {
    const failure = new Error('trailing write registration failed');

    await expect(
      executeAgentRun({
        envelope: createEnvelope(),
        runId: 'run-1',
        conversationId: 'conversation-1',
        isPrincipalActive: async () => true,
        billing: offBilling,
        execute: async () => 'done',
        beforeSettle: async () => {
          throw failure;
        },
      }),
    ).resolves.toBe('done');

    expect(manager.completeJob).toHaveBeenCalledWith('run-1', 'Remote agent execution failed', 10);
  });

  describe('billing', () => {
    const storeWith = (record: Partial<IBalance> | null) => ({
      findBalanceByUser: jest.fn(async () => record as IBalance | null),
      getMultiplier: jest.fn(() => 1),
      getCacheMultiplier: jest.fn(() => null),
      reserveBalance: jest.fn(async () => ({ reserved: true, balance: 1_000 })),
      renewBalanceReservation: jest.fn(async () => undefined),
      releaseBalanceReservation: jest.fn(async () => undefined),
      spendTokens: jest.fn(async () => undefined),
      spendStructuredTokens: jest.fn(async () => undefined),
      bulkInsertTransactions: jest.fn(async () => undefined),
      updateBalance: jest.fn(async () => undefined),
    });

    const run = (
      db: ReturnType<typeof storeWith>,
      execute: ExecuteAgentRunParams<string>['execute'],
      handleExecutionError = jest.fn(async () => 'failed'),
    ) => {
      const refuse = jest.fn(
        async (refusal: AgentRunBalanceRefusal) => `refused ${refusal.status}`,
      );
      const result = executeAgentRun({
        envelope: createEnvelope(),
        runId: 'run-1',
        conversationId: 'conversation-1',
        isPrincipalActive: async () => true,
        billing: { appConfig: { balance: { enabled: true } } as AppConfig, db, refuse },
        execute,
        handleExecutionError,
      });
      return { result, refuse, handleExecutionError };
    };

    const prompt = { messages: [{ role: 'user', content: 'hello' }] };

    it('reads the balance only after enrollment admitted the run', async () => {
      manager.createJob.mockRejectedValueOnce(new Error('principal deleted'));
      const db = storeWith({ tokenCredits: -1 });
      const { result, refuse, handleExecutionError } = run(db, async () => 'done');

      await expect(result).resolves.toBe('failed');
      expect(handleExecutionError).toHaveBeenCalledWith(expect.any(Error), undefined);
      expect(refuse).not.toHaveBeenCalled();
      expect(db.findBalanceByUser).not.toHaveBeenCalled();
    });

    it('renders a precheck refusal without settling the run as failed', async () => {
      const db = storeWith({ tokenCredits: -1 });
      const { result, refuse, handleExecutionError } = run(db, async (_execution, billing) => {
        await billing.precheck();
        return 'done';
      });

      await expect(result).resolves.toBe('refused 402');
      expect(refuse).toHaveBeenCalledWith(expect.any(AgentRunBalanceRefusal));
      expect(handleExecutionError).not.toHaveBeenCalled();
      expect(manager.completeJob).toHaveBeenCalledWith('run-1', undefined, 10);
    });

    it('renders an admission refusal and holds nothing', async () => {
      const db = storeWith({ tokenCredits: 10 });
      db.reserveBalance.mockResolvedValueOnce({ reserved: false, balance: 10 } as never);
      const { result, refuse } = run(db, async (_execution, billing) => {
        await billing.admit(prompt);
        return 'done';
      });

      await expect(result).resolves.toBe('refused 402');
      expect(refuse).toHaveBeenCalledTimes(1);
      expect(db.releaseBalanceReservation).not.toHaveBeenCalled();
    });

    it('releases the admission after the run usage is written, within settlement', async () => {
      const db = storeWith({ tokenCredits: 1_000 });
      let recordUsage: () => void = () => undefined;
      db.bulkInsertTransactions.mockImplementationOnce(
        () => new Promise<undefined>((resolve) => (recordUsage = () => resolve(undefined))),
      );
      const { result } = run(db, async (_execution, billing) => {
        await billing.admit(prompt);
        await billing.run(async () => undefined, {
          collectedUsage: [{ input_tokens: 10, output_tokens: 5 }],
          conversationId: 'conversation-1',
          messageId: 'run-1',
        });
        return 'done';
      });

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(db.bulkInsertTransactions).toHaveBeenCalledTimes(1);
      expect(db.releaseBalanceReservation).not.toHaveBeenCalled();
      recordUsage();

      await expect(result).resolves.toBe('done');
      expect(db.releaseBalanceReservation).toHaveBeenCalledTimes(1);
    });

    it('releases the admission when the execution fails', async () => {
      const db = storeWith({ tokenCredits: 1_000 });
      const { result } = run(db, async (_execution, billing) => {
        await billing.admit(prompt);
        throw new Error('provider failed');
      });

      await expect(result).resolves.toBe('failed');
      expect(db.releaseBalanceReservation).toHaveBeenCalledTimes(1);
    });
  });
});
