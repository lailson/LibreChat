import { logger } from '@librechat/data-schemas';
import { EModelEndpoint } from 'librechat-data-provider';
import type { AppConfig, IBalance } from '@librechat/data-schemas';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { CheckBalanceDeps } from '~/middleware/checkBalance';
import type { EndpointTokenConfig } from '~/types/tokens';
import type { RecordUsageDeps } from '~/agents/usage';
import {
  checkBalance,
  isBalanceRefillDue,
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
import Tokenizer from '~/utils/tokenizer';

export const INSUFFICIENT_QUOTA = 'insufficient_quota' as const;

/** A run the user's balance cannot cover; the execution host renders it in the protocol's shape. */
export class AgentRunBalanceRefusal extends Error {
  readonly status = 402 as const;
  readonly code: typeof INSUFFICIENT_QUOTA = INSUFFICIENT_QUOTA;

  constructor() {
    super('Insufficient balance to run this agent.');
    this.name = 'AgentRunBalanceRefusal';
  }
}

/** The store methods a run's billing reads and writes; the app's `db` satisfies it as is. */
export interface AgentRunBillingDb
  extends Omit<CheckBalanceDeps, 'balanceConfig' | 'logViolation' | 'getMultiplier'>,
    Pick<RecordUsageDeps, 'spendTokens' | 'spendStructuredTokens'> {
  /** Prices both the reservation and the recorded usage. */
  getMultiplier: CheckBalanceDeps['getMultiplier'] &
    NonNullable<RecordUsageDeps['pricing']>['getMultiplier'];
  findBalanceByUser: (
    user: string,
    options?: { includeReservedCredits?: boolean },
  ) => Promise<IBalance | null>;
  getCacheMultiplier: NonNullable<RecordUsageDeps['pricing']>['getCacheMultiplier'];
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
    instructions?: unknown;
    additional_instructions?: unknown;
    toolDefinitions?: ReadonlyArray<ToolDefinition>;
  };
  /** Formatted messages (plain or LangChain), skill primes and stored history included. */
  messages: ReadonlyArray<object>;
}

export interface AgentRunUsage {
  collectedUsage: UsageMetadata[];
  conversationId: string;
  messageId: string;
  model?: string;
  endpointTokenConfig?: EndpointTokenConfig;
  resolveEndpointTokenConfig?: (usage: UsageMetadata) => EndpointTokenConfig | undefined;
}

export type StreamHandler = {
  handle: (event: string, data: unknown, ...rest: unknown[]) => unknown;
};

const METERED_EVENTS = ['on_message_delta', 'on_reasoning_delta'] as const;
export type MeteredHandlers<Handlers> = Handlers &
  Record<(typeof METERED_EVENTS)[number], StreamHandler>;

/** The billing of one remote agent run, created by the execution host after enrollment. */
export interface AgentRunBilling {
  /** Refuses a balance that is already below zero; awaits a read started at enrollment. */
  precheck: () => Promise<void>;
  /** Estimates the prompt and reserves its cost; throws {@link AgentRunBalanceRefusal}. */
  admit: (prompt: AgentRunPrompt) => Promise<void>;
  /** Wraps the run's handlers so the text it streams is counted for the fallback charge. */
  meter: <Handlers extends Record<string, unknown>>(
    handlers: Handlers,
  ) => MeteredHandlers<Handlers>;
  /**
   * Runs the provider work and records its usage on every outcome, aborted or failed included.
   * A response with no provider-reported usage is charged by text count (prompt estimate plus
   * the text streamed so far), as the chat does. The admission is held until the write lands.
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
export function estimatePromptTokens({ model, agent, messages }: AgentRunPrompt): number {
  const encoding = getTokenizerEncoding(model);
  const system = [agent?.instructions, agent?.additional_instructions].filter(
    (text): text is string => typeof text === 'string' && text !== '',
  );
  const tools = (agent?.toolDefinitions ?? []).map((tool) =>
    JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }),
  );
  let tokens = 0;
  for (const message of [
    ...(system.length > 0 ? [{ role: 'system', content: system.join('\n\n') }] : []),
    ...(tools.length > 0 ? [{ role: 'system', content: tools.join('\n') }] : []),
    ...messages,
  ]) {
    tokens += countFormattedMessageTokens(toPromptSurface(message as PromptMessage), encoding);
  }
  return tokens;
}

/**
 * Whether the reservation is certain to refuse whatever the prompt costs: it admits while the
 * unreserved balance covers the cost, a cost can be zero, so only a balance below zero with no
 * refill due is refused before the cost is known. A missing record is created at admission.
 */
function isOverdrawn(record: IBalance | null): boolean {
  if (record == null) {
    return false;
  }
  const available = (record.tokenCredits ?? 0) - (record.reservedCredits ?? 0);
  return available < 0 && !isBalanceRefillDue(record);
}

function collectText(data: unknown, into: string[]): void {
  const content = (data as { delta?: { content?: unknown } } | undefined)?.delta?.content;
  if (!Array.isArray(content)) {
    return;
  }
  for (const part of content as Array<{ text?: unknown; think?: unknown }>) {
    const text = part?.think ?? part?.text;
    if (typeof text === 'string' && text !== '') {
      into.push(text);
    }
  }
}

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
}: {
  user: string;
  appConfig?: AppConfig;
  db: AgentRunBillingDb;
  /** The execution's signal: an aborted run records its usage as `abort`. */
  signal: AbortSignal;
  /** Registers a trailing write the execution's settlement waits for. */
  track: <T>(write: Promise<T>) => Promise<T>;
}): AgentRunBilling {
  const balance = getBalanceConfig(appConfig);
  const transactions = getTransactionsConfig(appConfig);
  const enabled = balance?.enabled === true;
  const reservations = createBalanceReservations();
  const streamed: string[] = [];
  let promptTokens = 0;
  let encoding = getTokenizerEncoding();

  const logRefusal = async (
    _req: unknown,
    _res: unknown,
    _type: string,
    details: Record<string, unknown>,
  ) => {
    logger.warn('[AgentRunBilling] Refused a run the balance cannot cover', {
      user,
      balance: details.balance,
      tokenCost: details.tokenCost,
    });
  };

  const precheckRead = enabled
    ? db.findBalanceByUser(user, { includeReservedCredits: true })
    : Promise.resolve(null);
  /** The run may stop on its own validation before awaiting the read. */
  precheckRead.catch(() => undefined);

  const recordUsage = async (usage: AgentRunUsage) => {
    const aborted = signal.aborted;
    await recordCollectedUsage(
      {
        spendTokens: db.spendTokens,
        spendStructuredTokens: db.spendStructuredTokens,
        pricing: { getMultiplier: db.getMultiplier, getCacheMultiplier: db.getCacheMultiplier },
        bulkWriteOps: { insertMany: db.bulkInsertTransactions, updateBalance: db.updateBalance },
      },
      {
        user,
        conversationId: usage.conversationId,
        collectedUsage: usage.collectedUsage,
        context: resolveRunUsageContext(aborted),
        messageId: usage.messageId,
        balance,
        transactions,
        model: usage.model,
        endpointTokenConfig: usage.endpointTokenConfig,
        resolveEndpointTokenConfig: usage.resolveEndpointTokenConfig,
      },
    ).catch((error) => {
      logger.error('[AgentRunBilling] Error recording usage', { user, error });
    });
    await recordFallbackTokenUsage(
      { spendTokens: db.spendTokens },
      {
        collectedUsage: usage.collectedUsage,
        promptTokens,
        completionTokens: Tokenizer.getTokenCount(streamed.join(''), encoding),
        aborted,
        txMetadata: {
          user,
          model: usage.model,
          conversationId: usage.conversationId,
          messageId: usage.messageId,
          balance,
          transactions,
          endpointTokenConfig: usage.endpointTokenConfig,
        },
      },
    );
  };

  return {
    precheck: async () => {
      if (isOverdrawn(await precheckRead)) {
        await logRefusal(null, null, '', { balance: 0, tokenCost: 0 });
        throw new AgentRunBalanceRefusal();
      }
    },
    admit: async (prompt) => {
      encoding = getTokenizerEncoding(prompt.model);
      promptTokens = estimatePromptTokens(prompt);
      if (!enabled) {
        return;
      }
      try {
        await reservations.track(
          checkBalance(
            {
              txData: {
                user,
                tokenType: 'prompt',
                amount: promptTokens,
                endpoint: EModelEndpoint.agents,
                model: prompt.model,
                endpointTokenConfig: prompt.endpointTokenConfig,
              },
            },
            {
              getMultiplier: db.getMultiplier,
              reserveBalance: db.reserveBalance,
              renewBalanceReservation: db.renewBalanceReservation,
              releaseBalanceReservation: db.releaseBalanceReservation,
              logViolation: logRefusal,
              balanceConfig: balance,
            },
          ),
        );
      } catch (error) {
        if (error instanceof InsufficientBalanceError) {
          throw new AgentRunBalanceRefusal();
        }
        throw error;
      }
    },
    meter: (handlers) => {
      const metered: Record<string, unknown> = { ...handlers };
      for (const event of METERED_EVENTS) {
        const handler = handlers[event] as StreamHandler | undefined;
        metered[event] = {
          handle: (name: string, data: unknown, ...rest: unknown[]) => {
            collectText(data, streamed);
            return handler?.handle(name, data, ...rest);
          },
        };
      }
      return metered as MeteredHandlers<typeof handlers>;
    },
    run: async (work, usage) => {
      try {
        return await work();
      } finally {
        reservations.holdUntil(track(recordUsage(usage)));
      }
    },
    release: () => reservations.release(),
  };
}
