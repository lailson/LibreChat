import type { BalanceConfig } from '@librechat/data-schemas';
import type { AgentRunBalance, AgentRunBalanceDeps } from './balance';
import type { AgentExecutionEnrollment } from './lifecycle';
import type { AgentRunEnvelope } from '../envelope';
import { AgentRunBalanceRefusal, createAgentRunBalance, disabledAgentRunBalance } from './balance';
import { enrollAgentExecution } from './lifecycle';

/** Transport connection observed by the execution host for cancellation only. */
export interface AgentExecutionConnection {
  isClosed: () => boolean;
  onClose: (listener: () => void) => () => void;
}

export interface ExecuteAgentRunParams<Result> {
  envelope: AgentRunEnvelope;
  runId: string;
  conversationId: string;
  connection?: AgentExecutionConnection;
  isPrincipalActive: (userId: string) => Promise<boolean>;
  /**
   * Balance gate for the run. An exhausted balance is refused before enrollment; `execute`
   * reserves its prompt through `balance.admit` before the provider call and holds it on its
   * usage write; the hold is released when the execution settles. A refusal renders through
   * `refuse` and is not an execution failure.
   */
  balance?: {
    config?: BalanceConfig | null;
    deps: AgentRunBalanceDeps;
    refuse: (refusal: AgentRunBalanceRefusal) => Result | Promise<Result>;
  };
  execute: (execution: AgentExecutionEnrollment, balance: AgentRunBalance) => Promise<Result>;
  handleExecutionError?: (error: unknown, signal?: AbortSignal) => Result | Promise<Result>;
  beforeSettle?: (
    execution: AgentExecutionEnrollment,
    executionError: unknown,
  ) => void | Promise<void>;
  onSettlementError?: (error: unknown) => void;
}

/**
 * Owns admission, balance, cancellation, provider-start fencing, and settlement for a
 * validated Agent run. Protocol implementations own only execution semantics;
 * ingress adapters own transport validation and final rendering.
 */
export async function executeAgentRun<Result>({
  envelope,
  runId,
  conversationId,
  connection,
  isPrincipalActive,
  balance,
  execute,
  handleExecutionError,
  beforeSettle,
  onSettlementError,
}: ExecuteAgentRunParams<Result>): Promise<Result> {
  const agentId = envelope.payload.model;
  const runBalance =
    balance == null
      ? disabledAgentRunBalance()
      : createAgentRunBalance({
          user: envelope.principal.userId,
          config: balance.config,
          deps: balance.deps,
        });
  let execution: AgentExecutionEnrollment | undefined;
  let executionError: unknown;
  let responseClosed = connection?.isClosed() ?? false;
  const removeCloseListener =
    connection?.onClose(() => {
      responseClosed = true;
      execution?.abort();
    }) ?? (() => undefined);

  try {
    await runBalance.precheck();
    execution = await enrollAgentExecution({
      runId,
      userId: envelope.principal.userId,
      conversationId,
      agentId,
      protocol: envelope.protocol,
      isPrincipalActive,
    });
    if (responseClosed || connection?.isClosed() === true) {
      execution.abort();
    }
    await execution.beginProviderExecution();
    return await execute(execution, runBalance);
  } catch (error) {
    if (balance != null && error instanceof AgentRunBalanceRefusal) {
      return await balance.refuse(error);
    }
    executionError = error;
    if (handleExecutionError != null) {
      return await handleExecutionError(error, execution?.signal);
    }
    throw error;
  } finally {
    removeCloseListener();
    if (execution != null) {
      try {
        await beforeSettle?.(execution, executionError);
      } catch (error) {
        executionError ??= error;
      }
      execution.track(runBalance.release());
      await execution.settle(executionError).catch((error: unknown) => {
        onSettlementError?.(error);
      });
    }
  }
}
