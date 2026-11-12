import { EModelEndpoint } from 'librechat-data-provider';
import type { BalanceConfig } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { BalanceReservations, CheckBalanceDeps } from '~/middleware/checkBalance';
import type { ServerRequest } from '~/types/http';
import { checkBalance, InsufficientBalanceError } from '~/middleware/checkBalance';
import { countFormattedMessageTokens } from '~/agents/client';

export const INSUFFICIENT_QUOTA = 'insufficient_quota';

export type AgentRunBalanceAdmission =
  | { ok: true }
  | { ok: false; error: { code: typeof INSUFFICIENT_QUOTA; message: string } };

export interface AdmitAgentRunBalanceParams {
  req: ServerRequest;
  res: Response;
  user: string;
  /** `getBalanceConfig(appConfig)`; a missing or disabled config admits without a reservation. */
  balanceConfig?: BalanceConfig | null;
  model?: string;
  endpointTokenConfig?: unknown;
  /** The prompt as plain `{ role, content }` objects, before the run formats it. */
  messages: Partial<Record<string, unknown>>[];
  /** Holds the admitted reservation; the caller releases it once usage is recorded. */
  reservations: BalanceReservations;
}

/**
 * Admits a remote agent run (`/v1/chat/completions`, `/v1/responses`) against the user's
 * balance before any provider call, with the chat path's estimate: prompt tokens counted per
 * message like `AgentClient`, priced at the agent's prompt rate. An insufficient balance is a
 * refusal the HTTP boundary maps to 402; a failed balance read throws.
 */
export async function admitAgentRunBalance(
  {
    req,
    res,
    user,
    balanceConfig,
    model,
    endpointTokenConfig,
    messages,
    reservations,
  }: AdmitAgentRunBalanceParams,
  deps: Omit<CheckBalanceDeps, 'balanceConfig'>,
): Promise<AgentRunBalanceAdmission> {
  if (!balanceConfig?.enabled) {
    return { ok: true };
  }
  const encoding = model?.toLowerCase().includes('claude') ? 'claude' : 'o200k_base';
  let amount = 0;
  for (const message of messages) {
    amount += countFormattedMessageTokens(message, encoding);
  }
  try {
    await reservations.track(
      checkBalance(
        {
          req,
          res,
          txData: {
            user,
            tokenType: 'prompt',
            amount,
            endpoint: EModelEndpoint.agents,
            model,
            endpointTokenConfig,
          },
        },
        { ...deps, balanceConfig },
      ),
    );
    return { ok: true };
  } catch (error) {
    if (error instanceof InsufficientBalanceError) {
      return {
        ok: false,
        error: {
          code: INSUFFICIENT_QUOTA,
          message: 'Insufficient balance to run this agent.',
        },
      };
    }
    throw error;
  }
}
