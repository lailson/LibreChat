import type { TokenCountFn } from '~/utils/text';
import { resolveRecipientContextWindow } from '~/files/context';

/**
 * Tokens kept free for the reply when the agent's output limit is unknown, so the window the
 * files are sized against is not spent to the last token before the model answers.
 */
export const DEFAULT_RESPONSE_RESERVE_TOKENS = 4096;

/**
 * Largest share of the window the fixed reply reserve takes, so a small model whose output limit
 * is unknown still reads the attachments it read before the reserve existed.
 */
export const MAX_RESPONSE_RESERVE_SHARE = 0.25;

/** What the turn's attachment text is sized against; see `allocateFileTokenLimits`. */
export interface FileContextBudget {
  /** The primary agent's window, which the shared text must fit. */
  maxContextTokens?: number;
  /** What the primary agent's turn spends besides the files. */
  reservedTokens?: number;
  /** The smallest window among the other graph agents; it never cuts below the legacy limit. */
  recipientContextTokens?: number;
}

/** The fields of a loaded agent the budget reads; storage documents never reach it. */
export interface FileContextBudgetAgent {
  maxContextTokens?: number | null;
  /** The window before the reserve ratio: the model's context less its output tokens. */
  baseContextTokens?: number | null;
  maxOutputTokens?: number | null;
  instructions?: string | null;
  additional_instructions?: string | null;
  toolDefinitions?: readonly object[] | null;
}

/**
 * Reply tokens the window does not already leave out. `initializeAgent` derives the default
 * window from `baseContextTokens`, the model's context less its output tokens, so the reply is
 * already outside it; a hand-set window above that base only leaves out the difference.
 */
function responseReserve(agent: FileContextBudgetAgent | null | undefined, window: number): number {
  const maxOutputTokens = agent?.maxOutputTokens;
  if (!maxOutputTokens || maxOutputTokens <= 0) {
    return Math.min(
      DEFAULT_RESPONSE_RESERVE_TOKENS,
      Math.floor(window * MAX_RESPONSE_RESERVE_SHARE),
    );
  }
  const base = agent?.baseContextTokens;
  return base == null ? maxOutputTokens : Math.max(0, window - base);
}

/**
 * What the primary agent's turn spends besides the attachments, as far as it is known before the
 * run starts: its instructions, its tool schemas, the typed text and the reply. Context the run
 * adds later (memory, MCP server instructions, skills) is not measured here; the window ceiling
 * leaves room for it.
 */
async function measureReserve({
  agent,
  window,
  text,
  tokenCountFn,
}: {
  agent?: FileContextBudgetAgent | null;
  window: number;
  text?: string | null;
  tokenCountFn: TokenCountFn;
}): Promise<number> {
  const tools = agent?.toolDefinitions?.length ? JSON.stringify(agent.toolDefinitions) : '';
  const parts = [agent?.instructions, agent?.additional_instructions, tools, text].filter(
    (part): part is string => Boolean(part),
  );
  const counts = await Promise.all(parts.map((part) => tokenCountFn(part)));
  return counts.reduce((sum, count) => sum + count, responseReserve(agent, window));
}

/**
 * Budget for the text a turn's attachments share. The primary agent answers the turn, so the
 * text is sized for its window less what its turn already spends; a smaller agent elsewhere in
 * the graph only narrows it down to the legacy per-file limit, so adding a handoff never reads
 * less than before budgets existed.
 */
export async function resolveFileContextBudget({
  agent,
  agents = [],
  maxContextTokens,
  text,
  tokenCountFn,
}: {
  agent?: FileContextBudgetAgent | null;
  agents?: readonly (FileContextBudgetAgent | null | undefined)[];
  maxContextTokens?: number | null;
  text?: string | null;
  tokenCountFn: TokenCountFn;
}): Promise<FileContextBudget> {
  const window = resolveRecipientContextWindow([maxContextTokens ?? agent?.maxContextTokens]);
  const recipientContextTokens = resolveRecipientContextWindow(
    agents.map((other) => other?.maxContextTokens),
  );
  if (window == null) {
    return { recipientContextTokens };
  }
  return {
    maxContextTokens: window,
    reservedTokens: await measureReserve({ agent, window, text, tokenCountFn }),
    recipientContextTokens,
  };
}
