import { logger } from '@librechat/data-schemas';
import { EModelEndpoint } from 'librechat-data-provider';
import type { BalanceConfig, IBalance } from '@librechat/data-schemas';
import type { CheckBalanceDeps } from '~/middleware/checkBalance';
import {
  checkBalance,
  isBalanceRefillDue,
  InsufficientBalanceError,
  createBalanceReservations,
} from '~/middleware/checkBalance';
import { countFormattedMessageTokens, getTokenizerEncoding } from '~/agents/client';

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

export interface AgentRunBalanceDeps
  extends Omit<CheckBalanceDeps, 'balanceConfig' | 'logViolation'> {
  findBalanceByUser: (
    user: string,
    options?: { includeReservedCredits?: boolean },
  ) => Promise<IBalance | null>;
}

export interface AgentRunAdmission {
  model?: string;
  endpointTokenConfig?: unknown;
  /** The prompt the run will send: `{ role, content }` objects, stored history included. */
  messages: ReadonlyArray<Partial<Record<string, unknown>>>;
}

/** The balance side of one remote agent run, owned by the execution host. */
export interface AgentRunBalance {
  /** Read-only refusal of an exhausted balance, before any agent, tool or history load. */
  precheck: () => Promise<void>;
  /** Reserves the prompt's estimated cost; throws {@link AgentRunBalanceRefusal} when it cannot. */
  admit: (admission: AgentRunAdmission) => Promise<void>;
  /** Keeps the admission held until `work` (the run's usage write) settles. */
  hold: (work: Promise<unknown>) => void;
  release: () => Promise<void>;
}

type ToolCall = { function?: { name?: unknown; arguments?: unknown } };

/**
 * The fields of a prompt message that reach the model. Stored history also carries `text`
 * (a copy of `content`), ids and flags, which a key-by-key count would bill as prompt; OpenAI
 * `tool_calls` keep their name and arguments, which the content-part counter does not read.
 */
function toPromptSurface(message: Partial<Record<string, unknown>>): Record<string, unknown> {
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
      .flatMap((call) => [call?.function?.name, call?.function?.arguments])
      .filter((value): value is string => typeof value === 'string' && value !== '')
      .join('\n');
  }
  return surface;
}

/** The chat's prompt estimate: tokens per message, with `AgentClient`'s encoding rule. */
export function estimatePromptTokens(
  messages: ReadonlyArray<Partial<Record<string, unknown>>>,
  model?: string,
): number {
  const encoding = getTokenizerEncoding(model);
  let tokens = 0;
  for (const message of messages) {
    tokens += countFormattedMessageTokens(toPromptSurface(message), encoding);
  }
  return tokens;
}

/** A record with nothing left to spend and no refill due; a missing record is not exhausted. */
function isExhausted(record: IBalance | null): boolean {
  if (record == null) {
    return false;
  }
  const available = (record.tokenCredits ?? 0) - (record.reservedCredits ?? 0);
  return available <= 0 && !isBalanceRefillDue(record);
}

/** The balance of a run with balance off: admits everything and holds nothing. */
export function disabledAgentRunBalance(): AgentRunBalance {
  return {
    precheck: async () => undefined,
    admit: async () => undefined,
    hold: () => undefined,
    release: async () => undefined,
  };
}

/**
 * Builds the balance cycle of a remote agent run (`/v1/chat/completions`, `/v1/responses`) with
 * the chat's mechanism: a reservation through `checkBalance`, held until usage is recorded. A
 * missing or disabled balance config admits everything without reading the store.
 *
 * Refusals are logged rather than recorded as violations: they carry no ban score, and the
 * violation log keeps every entry without expiry, so a client retrying a 402 would grow it
 * without bound.
 */
export function createAgentRunBalance({
  user,
  config,
  deps,
}: {
  user: string;
  config?: BalanceConfig | null;
  deps: AgentRunBalanceDeps;
}): AgentRunBalance {
  if (!config?.enabled) {
    return disabledAgentRunBalance();
  }
  const reservations = createBalanceReservations();

  const logRefusal = async (
    _req: unknown,
    _res: unknown,
    _type: string,
    details: Record<string, unknown>,
  ) => {
    logger.warn('[AgentRunBalance] Refused a run the balance cannot cover', {
      user,
      balance: details.balance,
      tokenCost: details.tokenCost,
    });
  };

  return {
    precheck: async () => {
      const record = await deps.findBalanceByUser(user, { includeReservedCredits: true });
      if (isExhausted(record)) {
        await logRefusal(null, null, '', { balance: 0, tokenCost: 0 });
        throw new AgentRunBalanceRefusal();
      }
    },
    admit: async ({ model, endpointTokenConfig, messages }) => {
      try {
        await reservations.track(
          checkBalance(
            {
              txData: {
                user,
                tokenType: 'prompt',
                amount: estimatePromptTokens(messages, model),
                endpoint: EModelEndpoint.agents,
                model,
                endpointTokenConfig,
              },
            },
            { ...deps, logViolation: logRefusal, balanceConfig: config },
          ),
        );
      } catch (error) {
        if (error instanceof InsufficientBalanceError) {
          throw new AgentRunBalanceRefusal();
        }
        throw error;
      }
    },
    hold: (work) => reservations.holdUntil(work),
    release: () => reservations.release(),
  };
}
