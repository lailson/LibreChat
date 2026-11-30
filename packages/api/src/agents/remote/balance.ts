import { logger, balanceAdmission } from '@librechat/data-schemas';
import { EModelEndpoint, resolveWeeklyPolicy, classifyWeeklyModel } from 'librechat-data-provider';
import type { AppConfig, IBalance } from '@librechat/data-schemas';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { CheckBalanceDeps } from '~/middleware/checkBalance';
import type { UserFacingErrorDetails } from '~/agents/errors';
import type { ProviderEventEmitter } from '~/events/types';
import type { EndpointTokenConfig } from '~/types/tokens';
import type { ModelBoundAgent } from '~/balance/reach';
import type { RecordUsageDeps } from '~/agents/usage';
import {
  checkBalance,
  checkReachableBars,
  weeklyChargeContext,
  InsufficientBalanceError,
  createBalanceReservations,
} from '~/middleware/checkBalance';
import {
  recordCollectedUsage,
  recordFallbackTokenUsage,
  resolveRunUsageContext,
} from '~/agents/usage';
import { countFormattedMessageTokens, getTokenizerEncoding } from '~/agents/client';
import { getBalanceConfig, getTransactionsConfig } from '~/app/config';
import { collectReachableModels } from '~/balance/reach';
import Tokenizer from '~/utils/tokenizer';

export const INSUFFICIENT_QUOTA = 'insufficient_quota' as const;

/** A run the user's balance cannot cover; the execution host renders it in the protocol's shape. */
export class AgentRunBalanceRefusal extends Error {
  readonly status = 402 as const;
  readonly code: typeof INSUFFICIENT_QUOTA = INSUFFICIENT_QUOTA;
  /**
   * The weekly refusal (`{ type, weekly: { bar, resetsAt, timezone, connected? } }`) when a weekly
   * bar refused the run; the same safe contract the chat client receives. Absent otherwise.
   */
  readonly details?: UserFacingErrorDetails;

  constructor(details?: UserFacingErrorDetails) {
    super('Insufficient balance to run this agent.');
    this.name = 'AgentRunBalanceRefusal';
    if (details != null) {
      this.details = details;
    }
  }
}

/** Only a weekly refusal's payload is forwarded: it carries no amounts or balances. */
function weeklyRefusalDetails(error: InsufficientBalanceError): UserFacingErrorDetails | undefined {
  const { type, weekly } = error.details;
  return typeof type === 'string' && weekly != null && typeof weekly === 'object'
    ? { type, weekly }
    : undefined;
}

type ReservationDeps = Omit<CheckBalanceDeps, 'balanceConfig' | 'logViolation' | 'getMultiplier'>;
type SpendDeps = Pick<RecordUsageDeps, 'spendTokens' | 'spendStructuredTokens'>;

/** The store methods a run's billing reads and writes; the app's `db` satisfies it as is. */
export interface AgentRunBillingDb extends ReservationDeps, SpendDeps {
  /** Prices both the reservation and the recorded usage. */
  getMultiplier: CheckBalanceDeps['getMultiplier'] &
    NonNullable<RecordUsageDeps['pricing']>['getMultiplier'];
  findBalanceByUser: (
    user: string,
    options?: { includeReservedCredits?: boolean },
  ) => Promise<IBalance | null>;
  getCacheMultiplier: NonNullable<RecordUsageDeps['pricing']>['getCacheMultiplier'];
  getValueKey?: NonNullable<RecordUsageDeps['pricing']>['getValueKey'];
  bulkInsertTransactions: NonNullable<RecordUsageDeps['bulkWriteOps']>['insertMany'];
  updateBalance: NonNullable<RecordUsageDeps['bulkWriteOps']>['updateBalance'];
}

type PromptMessage = Partial<Record<string, unknown>>;
type ToolDefinition = { name?: unknown; description?: unknown; parameters?: unknown };

/** What the run is about to send, read from the resolved primary agent and formatted messages. */
export interface AgentRunPrompt {
  model?: string;
  endpointTokenConfig?: EndpointTokenConfig;
  /** The primary agent after context was applied: its instructions and declared tools. */
  agent?: {
    id?: string;
    /** Handoff edges and subagents: a run with any streams output of more than one agent. */
    edges?: ReadonlyArray<unknown>;
    subagentAgentConfigs?: { size: number };
    subagentGraphConfigs?: ReadonlyArray<unknown>;
    instructions?: unknown;
    additional_instructions?: unknown;
    toolDefinitions?: ReadonlyArray<ToolDefinition>;
  };
  /**
   * Every agent the run starts with (the primary and its handoff and chain agents); their
   * subagents are reached through them. Each model's weekly bar is admitted with the primary's.
   */
  agents?: ReadonlyArray<ModelBoundAgent>;
  /** The conversation summary the run opens with, from `formatAgentMessages`. */
  summary?: { text?: unknown } | null;
  /** Formatted messages (plain or LangChain), skill primes and stored history included. */
  messages: ReadonlyArray<object>;
}

/** What is known before the agent is initialized: its stored model and the submitted messages. */
export interface AgentRunFloor {
  model?: string;
  /** The agent's provider; a custom endpoint may price below the built-in tables. */
  provider?: string;
  messages: ReadonlyArray<object>;
}

export interface AgentRunUsage {
  collectedUsage: UsageMetadata[];
  conversationId: string;
  messageId: string;
  model?: string;
  endpointTokenConfig?: EndpointTokenConfig;
  resolveEndpointTokenConfig?: (usage: UsageMetadata) => EndpointTokenConfig | undefined;
  /** The messages the run produced (`run.getRunMessages()`), read only when nothing streamed. */
  getRunMessages?: () => ReadonlyArray<object> | undefined;
}

export type StreamHandler = {
  handle: (event: string, data: unknown, ...rest: unknown[]) => unknown;
};

const METERED_EVENTS = ['on_message_delta', 'on_reasoning_delta', 'on_run_step_delta'] as const;
export type MeteredHandlers<Handlers> = Handlers &
  Record<(typeof METERED_EVENTS)[number], StreamHandler>;

/** The billing of one remote agent run, created by the execution host after enrollment. */
export interface AgentRunBilling {
  /**
   * Refuses, before the agent is initialized, a balance the run cannot fit: below zero, or at
   * zero when the submitted messages alone already cost something. Awaits a read started at
   * enrollment.
   */
  precheck: (floor?: AgentRunFloor) => Promise<void>;
  /** Estimates the prompt and reserves its cost; throws {@link AgentRunBalanceRefusal}. */
  admit: (prompt: AgentRunPrompt) => Promise<void>;
  /** Wraps the run's handlers so the text it streams is counted for the fallback charge. */
  meter: <Handlers extends Record<string, unknown>>(
    handlers: Handlers,
  ) => MeteredHandlers<Handlers>;
  /**
   * Runs the provider work and records its usage on every outcome, aborted or failed included.
   * A response with no provider-reported usage that was aborted or had streamed output is
   * charged by text count (prompt estimate plus the primary agent's streamed text and tool
   * arguments), as the chat does; a provider failure that produced nothing is not charged. The
   * admission is held until the write lands.
   */
  run: <T>(work: () => Promise<T>, usage: AgentRunUsage) => Promise<T>;
  release: () => Promise<void>;
}

type ToolCall = {
  name?: unknown;
  args?: unknown;
  function?: { name?: unknown; arguments?: unknown };
};

/**
 * The fields of a prompt message that reach the model. Stored history also carries `text`
 * (a copy of `content`), ids and flags, and a LangChain message keeps its kwargs beside its
 * content, which a key-by-key count would bill twice; tool calls keep their name and arguments
 * in either the OpenAI or the LangChain shape, which the content-part counter does not read.
 */
function toPromptSurface(message: PromptMessage): Record<string, unknown> {
  const surface: Record<string, unknown> = {
    role: message.role,
    content: message.content ?? message.text ?? '',
  };
  if (typeof message.name === 'string') {
    surface.name = message.name;
  }
  if (typeof message.tool_call_id === 'string') {
    surface.tool_call_id = message.tool_call_id;
  }
  if (Array.isArray(message.tool_calls)) {
    surface.tool_calls = (message.tool_calls as ToolCall[])
      .flatMap((call) => {
        const args = call?.function?.arguments ?? call?.args;
        return [
          call?.function?.name ?? call?.name,
          typeof args === 'string' || args == null ? args : JSON.stringify(args),
        ];
      })
      .filter((value): value is string => typeof value === 'string' && value !== '')
      .join('\n');
  }
  return surface;
}

/**
 * The chat's prompt estimate (tokens per message, `AgentClient`'s encoding rule) over the whole
 * prompt: the primary agent's instructions, which carry the memory and file context applied to
 * it, its tool definitions, and the formatted messages. Subagents and handoff targets are left
 * out: they only cost when the run calls them, and their usage is billed then.
 */
export function estimatePromptTokens({ model, agent, summary, messages }: AgentRunPrompt): number {
  const encoding = getTokenizerEncoding(model);
  const count = (message: PromptMessage) =>
    countFormattedMessageTokens(toPromptSurface(message), encoding);
  const system = [agent?.instructions, agent?.additional_instructions, summary?.text].filter(
    (text): text is string => typeof text === 'string' && text !== '',
  );
  let tokens = system.length > 0 ? count({ role: 'system', content: system.join('\n\n') }) : 0;
  const tools = agent?.toolDefinitions ?? [];
  if (tools.length > 0) {
    const declared = tools.map(({ name, description, parameters }) =>
      JSON.stringify({ name, description, parameters }),
    );
    tokens += count({ role: 'system', content: declared.join('\n') });
  }
  for (const message of messages) {
    tokens += count(message as PromptMessage);
  }
  return tokens;
}

/** Credits not held by in-flight runs; `undefined` for a record not created yet. */
function availableCredits(record: IBalance | null): number | undefined {
  return record == null ? undefined : (record.tokenCredits ?? 0) - (record.reservedCredits ?? 0);
}

/** Built-in endpoints price from the shared tables; a custom one may configure a lower rate. */
const BUILT_IN_ENDPOINTS: ReadonlySet<string> = new Set(Object.values(EModelEndpoint));

type Delta = {
  delta?: {
    content?: Array<{ text?: unknown; think?: unknown }>;
    tool_calls?: Array<{ name?: unknown; args?: unknown }>;
  };
};

/** Streamed output of a delta: message and reasoning text, and tool call names and arguments. */
function collectOutput(data: unknown, into: string[]): void {
  const delta = (data as Delta | undefined)?.delta;
  for (const part of Array.isArray(delta?.content) ? delta.content : []) {
    const text = part?.think ?? part?.text;
    if (typeof text === 'string' && text !== '') {
      into.push(text);
    }
  }
  for (const call of Array.isArray(delta?.tool_calls) ? delta.tool_calls : []) {
    for (const value of [call?.name, call?.args]) {
      if (typeof value === 'string' && value !== '') {
        into.push(value);
      }
    }
  }
}

type TypedMessage = { getType?: () => string; _getType?: () => string };

/** Output tokens of the assistant messages a run produced, for a response that streamed nothing. */
function countProducedOutput(messages: ReadonlyArray<object> | undefined, model?: string): number {
  const encoding = getTokenizerEncoding(model);
  let tokens = 0;
  for (const message of messages ?? []) {
    const typed = message as TypedMessage;
    if ((typed.getType?.() ?? typed._getType?.()) === 'ai') {
      tokens += countFormattedMessageTokens(toPromptSurface(message as PromptMessage), encoding);
    }
  }
  return tokens;
}

type AgentGraph = { getAgentContext?: (metadata: unknown) => { agentId?: string } | undefined };

/**
 * Builds the billing of a remote agent run (`/v1/chat/completions`, `/v1/responses`) with the
 * chat's mechanisms: a reservation through `checkBalance` held until usage is recorded, usage
 * recorded on every outcome, and the text-count fallback for a response with no provider usage.
 * With balance off nothing is read or reserved; usage is still recorded.
 *
 * Refusals are logged rather than recorded as violations: they carry no ban score, and the
 * violation log keeps every entry without expiry, so a client retrying a 402 would grow it
 * without bound.
 */
export function createAgentRunBilling({
  user,
  appConfig,
  db,
  signal,
  track,
  events,
}: {
  user: string;
  appConfig?: AppConfig;
  db: AgentRunBillingDb;
  /** `provider_request_cost` sink, present only while structured events are enabled. */
  events?: ProviderEventEmitter;
  /** The execution's signal: an aborted run records its usage as `abort`. */
  signal: AbortSignal;
  /** Registers a trailing write the execution's settlement waits for. */
  track: <T>(write: Promise<T>) => Promise<T>;
}): AgentRunBilling {
  const balance = getBalanceConfig(appConfig);
  let weekly = weeklyChargeContext(balance);
  const transactions = getTransactionsConfig(appConfig);
  const enabled = balance?.enabled === true;
  const reservations = createBalanceReservations();
  const streamed: string[] = [];
  let promptTokens = 0;
  let primaryAgentId: string | undefined;
  let singleAgent = false;
  let encoding = getTokenizerEncoding();

  const logRefusal = async (
    _req: unknown,
    _res: unknown,
    _type: string,
    details: Record<string, unknown>,
  ) => {
    logger.warn('[AgentRunBilling] Refused a run the balance cannot cover', {
      user,
      available: details.available ?? details.balance,
      tokenCost: details.tokenCost,
    });
  };

  const precheckRead = enabled
    ? db.findBalanceByUser(user, { includeReservedCredits: true })
    : Promise.resolve(null);
  /** The run may stop on its own validation before awaiting the read. */
  precheckRead.catch(() => undefined);

  const recordUsage = async (usage: AgentRunUsage, succeeded: boolean) => {
    const aborted = signal.aborted;
    let completionTokens = Tokenizer.getTokenCount(streamed.join(''), encoding);
    await recordCollectedUsage(
      {
        spendTokens: db.spendTokens,
        spendStructuredTokens: db.spendStructuredTokens,
        pricing: {
          getMultiplier: db.getMultiplier,
          getCacheMultiplier: db.getCacheMultiplier,
          getValueKey: db.getValueKey,
        },
        bulkWriteOps: { insertMany: db.bulkInsertTransactions, updateBalance: db.updateBalance },
        events,
      },
      {
        user,
        conversationId: usage.conversationId,
        collectedUsage: usage.collectedUsage,
        context: resolveRunUsageContext(aborted),
        messageId: usage.messageId,
        balance,
        weekly,
        transactions,
        model: usage.model,
        endpointTokenConfig: usage.endpointTokenConfig,
        resolveEndpointTokenConfig: usage.resolveEndpointTokenConfig,
      },
    ).catch((error) => {
      logger.error('[AgentRunBilling] Error recording usage', { user, error });
    });
    /** A provider that failed before producing anything (401, 429, context too long) cost
     *  nothing to bill; an abort, a partial answer or a completed run did. A completed run
     *  that streamed nothing (streaming off, a gateway without `usage`) is charged its prompt
     *  and the answer it produced. */
    if (!succeeded && !aborted && completionTokens === 0) {
      return;
    }
    if (succeeded && completionTokens === 0) {
      completionTokens = countProducedOutput(usage.getRunMessages?.(), usage.model);
    }
    await recordFallbackTokenUsage(
      { spendTokens: db.spendTokens },
      {
        collectedUsage: usage.collectedUsage,
        promptTokens,
        completionTokens,
        aborted,
        txMetadata: {
          user,
          model: usage.model,
          conversationId: usage.conversationId,
          messageId: usage.messageId,
          balance,
          weekly,
          transactions,
          endpointTokenConfig: usage.endpointTokenConfig,
        },
      },
    );
  };

  return {
    precheck: async (floor) => {
      const record = await precheckRead;
      const weekly = resolveWeeklyPolicy(balance?.weekly);
      if (weekly && record) {
        const bars =
          floor?.model != null
            ? [classifyWeeklyModel(floor.model, weekly.premiumModels, db.getValueKey)]
            : (['general', 'premium'] as const);
        if (bars.some((bar) => balanceAdmission(record, { weekly, bar }).available > 0)) {
          return;
        }
        await logRefusal(null, null, '', { available: 0 });
        throw new AgentRunBalanceRefusal();
      }
      const available = availableCredits(record);
      if (
        record == null ||
        available == null ||
        available > 0 ||
        balanceAdmission(record).refillDue
      ) {
        return;
      }
      /** The reservation admits a cost the balance covers, and a cost can be zero, so a zero
       *  balance is refused here only when the submitted messages alone already cost something
       *  at the agent's built-in rate. */
      const floorCost =
        available === 0 && floor != null && BUILT_IN_ENDPOINTS.has(floor.provider ?? '')
          ? estimatePromptTokens({ model: floor.model, messages: floor.messages }) *
            db.getMultiplier({
              model: floor.model,
              tokenType: 'prompt',
              endpoint: EModelEndpoint.agents,
            })
          : 0;
      if (available < 0 || floorCost > 0) {
        await logRefusal(null, null, '', { available, tokenCost: floorCost });
        throw new AgentRunBalanceRefusal();
      }
    },
    admit: async (prompt) => {
      encoding = getTokenizerEncoding(prompt.model);
      promptTokens = estimatePromptTokens(prompt);
      primaryAgentId = prompt.agent?.id;
      singleAgent =
        (prompt.agent?.edges?.length ?? 0) === 0 &&
        (prompt.agent?.subagentAgentConfigs?.size ?? 0) === 0 &&
        (prompt.agent?.subagentGraphConfigs?.length ?? 0) === 0;
      if (!enabled) {
        return;
      }
      const txData = {
        user,
        tokenType: 'prompt',
        amount: promptTokens,
        endpoint: EModelEndpoint.agents,
        model: prompt.model,
        endpointTokenConfig: prompt.endpointTokenConfig,
      };
      const deps = {
        getMultiplier: db.getMultiplier,
        reserveBalance: db.reserveBalance,
        renewBalanceReservation: db.renewBalanceReservation,
        releaseBalanceReservation: db.releaseBalanceReservation,
        logViolation: logRefusal,
        balanceConfig: balance ?? undefined,
      };
      try {
        const reservation = await reservations.track(checkBalance({ txData }, deps));
        const connected = await checkReachableBars(
          { txData, models: collectReachableModels(prompt.agents ?? []) },
          { ...deps, priceKey: (model: string) => db.getValueKey?.(model) },
          reservations,
        );
        weekly = weeklyChargeContext(balance, reservation, connected);
      } catch (error) {
        /** A refused or failed admission runs nothing: free whatever bar it already held. */
        await reservations.release();
        if (error instanceof InsufficientBalanceError) {
          throw new AgentRunBalanceRefusal(weeklyRefusalDetails(error));
        }
        throw error;
      }
    },
    meter: (handlers) => {
      const metered: Record<string, unknown> = { ...handlers };
      for (const event of METERED_EVENTS) {
        const handler = handlers[event] as StreamHandler | undefined;
        metered[event] = {
          handle: (
            name: string,
            data: unknown,
            metadata?: unknown,
            graph?: unknown,
            ...rest: unknown[]
          ) => {
            /** Handoff and subagent output carries its own reported usage. */
            const agentId = (graph as AgentGraph | undefined)?.getAgentContext?.(metadata)?.agentId;
            /** A delta with no agent context is the primary's only when no other agent can
             *  stream; otherwise it is left out rather than risk billing another agent's
             *  output twice. */
            if (agentId == null ? singleAgent : agentId === primaryAgentId) {
              collectOutput(data, streamed);
            }
            return handler?.handle(name, data, metadata, graph, ...rest);
          },
        };
      }
      return metered as MeteredHandlers<typeof handlers>;
    },
    run: async (work, usage) => {
      let succeeded = false;
      try {
        const result = await work();
        succeeded = true;
        return result;
      } finally {
        reservations.holdUntil(track(recordUsage(usage, succeeded)));
      }
    },
    release: () => reservations.release(),
  };
}
