import type { AppConfig } from '@librechat/data-schemas';
import type { AgentRunBilling, AgentRunBillingDb } from './balance';
import type { AgentExecutionEnrollment } from './lifecycle';
import type { ProviderEventEmitter } from '~/events/types';
import type { AgentRunEnvelope } from '../envelope';
import { AgentRunBalanceRefusal, createAgentRunBilling } from './balance';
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
   * Billing of the run, built once the deletion fence admitted it. `execute` awaits
   * `billing.precheck` after its own request validation, reserves the prompt with
   * `billing.admit` before the provider call and runs the provider work through `billing.run`,
   * which records usage on every outcome; the hold is released when the execution settles.
   * A refusal renders through `refuse` and is not an execution failure.
   */
  billing: {
    appConfig?: AppConfig;
    db: AgentRunBillingDb;
    /** `provider_request_cost` sink, present only while structured events are enabled. */
    events?: ProviderEventEmitter;
    refuse: (refusal: AgentRunBalanceRefusal) => Result | Promise<Result>;
  };
  execute: (execution: AgentExecutionEnrollment, billing: AgentRunBilling) => Promise<Result>;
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
  billing,
  execute,
  handleExecutionError,
  beforeSettle,
  onSettlementError,
}: ExecuteAgentRunParams<Result>): Promise<Result> {
  const agentId = envelope.payload.model;
  let execution: AgentExecutionEnrollment | undefined;
  let runBilling: AgentRunBilling | undefined;
  let executionError: unknown;
  let responseClosed = connection?.isClosed() ?? false;
  const removeCloseListener =
    connection?.onClose(() => {
      responseClosed = true;
      execution?.abort();
    }) ?? (() => undefined);

  try {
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
    const enrolled = execution;
    runBilling = createAgentRunBilling({
      user: envelope.principal.userId,
      appConfig: billing.appConfig,
      db: billing.db,
      events: billing.events,
      signal: enrolled.signal,
      track: (write) => enrolled.track(write),
    });
    await execution.beginProviderExecution();
    return await execute(execution, runBilling);
  } catch (error) {
    if (error instanceof AgentRunBalanceRefusal) {
      return await billing.refuse(error);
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
      if (runBilling != null) {
        execution.track(runBilling.release());
      }
      await execution.settle(executionError).catch((error: unknown) => {
        onSettlementError?.(error);
      });
    }
  }
}
