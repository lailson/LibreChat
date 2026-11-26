import type { TokenCountFn } from '~/utils/text';
import { resolveRecipientContextWindow } from '~/files/context';

/** What the turn's attachment text is sized against; see `allocateFileTokenLimits`. */
export interface FileContextBudget {
  /** The primary agent's window, which the shared text must fit. */
  maxContextTokens?: number;
  /** The smallest window among the other graph agents; it never cuts below the legacy limit. */
  recipientContextTokens?: number;
}

/** The fields of a loaded agent the budget reads; storage documents never reach it. */
export interface FileContextBudgetAgent {
  maxContextTokens?: number | null;
}

/**
 * Budget for the text a turn's attachments share. The primary agent answers the turn, so the
 * text is sized for its window; a smaller agent elsewhere in the graph only narrows it down to
 * the legacy per-file limit, so adding a handoff never reads less than before budgets existed.
 */
export async function resolveFileContextBudget({
  agent,
  agents = [],
  maxContextTokens,
}: {
  agent?: FileContextBudgetAgent | null;
  agents?: readonly (FileContextBudgetAgent | null | undefined)[];
  maxContextTokens?: number | null;
  text?: string | null;
  tokenCountFn: TokenCountFn;
}): Promise<FileContextBudget> {
  return {
    maxContextTokens: resolveRecipientContextWindow([maxContextTokens ?? agent?.maxContextTokens]),
    recipientContextTokens: resolveRecipientContextWindow(
      agents.map((other) => other?.maxContextTokens),
    ),
  };
}
