import type { IBalance } from '@librechat/data-schemas';
import type { ChatCompletionRunEnvelope } from '../envelope';
import type { AgentExecutionConnection } from './host';
import type { ExecuteAgentRunParams } from './host';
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
        execute: async () => 'done',
        beforeSettle: async () => {
          throw failure;
        },
      }),
    ).resolves.toBe('done');

    expect(manager.completeJob).toHaveBeenCalledWith('run-1', 'Remote agent execution failed', 10);
  });

  describe('balance', () => {
    const balanceDeps = (record: Partial<IBalance> | null) => ({
      findBalanceByUser: jest.fn(async () => record as IBalance | null),
      getMultiplier: jest.fn(() => 1),
      reserveBalance: jest.fn(async () => ({ reserved: true, balance: 1_000 })),
      renewBalanceReservation: jest.fn(async () => undefined),
      releaseBalanceReservation: jest.fn(async () => undefined),
    });

    const run = (
      deps: ReturnType<typeof balanceDeps>,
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
        balance: { config: { enabled: true }, deps, refuse },
        execute,
        handleExecutionError,
      });
      return { result, refuse, handleExecutionError };
    };

    it('refuses an exhausted balance before enrolling the run', async () => {
      const execute = jest.fn(async () => 'done');
      const { result, refuse } = run(balanceDeps({ tokenCredits: 0 }), execute);

      await expect(result).resolves.toBe('refused 402');
      expect(refuse).toHaveBeenCalledWith(expect.any(AgentRunBalanceRefusal));
      expect(manager.createJob).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });

    it('renders an admission refusal without settling the run as failed', async () => {
      const deps = balanceDeps({ tokenCredits: 10 });
      deps.reserveBalance.mockResolvedValueOnce({ reserved: false, balance: 10 } as never);
      const { result, refuse, handleExecutionError } = run(deps, async (_execution, balance) => {
        await balance.admit({ messages: [{ role: 'user', content: 'hello' }] });
        return 'done';
      });

      await expect(result).resolves.toBe('refused 402');
      expect(refuse).toHaveBeenCalledTimes(1);
      expect(handleExecutionError).not.toHaveBeenCalled();
      expect(manager.completeJob).toHaveBeenCalledWith('run-1', undefined, 10);
      expect(deps.releaseBalanceReservation).not.toHaveBeenCalled();
    });

    it('releases the admission after the held usage write, within settlement', async () => {
      const deps = balanceDeps({ tokenCredits: 1_000 });
      let recordUsage: () => void = () => undefined;
      const { result } = run(deps, async (execution, balance) => {
        await balance.admit({ messages: [{ role: 'user', content: 'hello' }] });
        balance.hold(execution.track(new Promise<void>((resolve) => (recordUsage = resolve))));
        return 'done';
      });

      await new Promise((resolve) => setImmediate(resolve));
      expect(deps.releaseBalanceReservation).not.toHaveBeenCalled();
      recordUsage();

      await expect(result).resolves.toBe('done');
      expect(deps.releaseBalanceReservation).toHaveBeenCalledTimes(1);
    });

    it('releases the admission when the execution fails', async () => {
      const deps = balanceDeps({ tokenCredits: 1_000 });
      const { result } = run(deps, async (_execution, balance) => {
        await balance.admit({ messages: [{ role: 'user', content: 'hello' }] });
        throw new Error('provider failed');
      });

      await expect(result).resolves.toBe('failed');
      expect(deps.releaseBalanceReservation).toHaveBeenCalledTimes(1);
    });
  });
});
