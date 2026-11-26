import { logger } from '@librechat/data-schemas';
import { DEFAULT_RESERVE_RATIO } from '@librechat/agents';
import { FileSources, mergeFileConfig } from 'librechat-data-provider';
import type { TFile } from 'librechat-data-provider';
import type { TokenCountFn } from '~/utils/text';
import type { ServerRequest } from '~/types';
import { processTextWithTokenLimit } from '~/utils/text';

/**
 * Stand-in text for a user turn that carries attachments but no typed message.
 * Anthropic and the Assistants API both reject empty user content, and files
 * that reach the model out-of-band (RAG, code environment) leave nothing else
 * in the turn, so the payload needs this minimal note. The stored message keeps
 * its empty text so the UI still renders the attachment on its own.
 */
export const ATTACHMENT_ONLY_TEXT = 'Please refer to the attached file(s).';

/**
 * Stand-in text for a user turn that reaches prompt assembly with no usable
 * content: a promptless send whose attachments were not resolved during
 * history replay (failed rehydration, warm-resumed run), so
 * `ATTACHMENT_ONLY_TEXT` would claim an attachment the model cannot see.
 * Strict providers (Maritaca, Anthropic, Bedrock) reject an empty user
 * message — or an empty text part inside one — for the whole request, while
 * lenient ones (OpenAI, Google, xAI) accept it silently; the stand-in keeps
 * both classes of provider working from the same payload. Mirrors the legacy
 * `EMPTY_MESSAGE_PLACEHOLDER` of the non-agents formatter.
 */
export const EMPTY_MESSAGE_PLACEHOLDER = '(no text)';

/**
 * Title-generation input for a turn the user sent without typing anything.
 * Immediate title timing runs before any response exists, so the attachment
 * filenames are the only conversation-specific signal available; without them
 * the title model is prompted with an empty string and invents a topic.
 */
export function getAttachmentTitleText(files?: TFile[] | null): string {
  if (!files?.length) {
    return '';
  }

  const filenames = files.map((file) => file.filename).filter(Boolean);
  return filenames.length > 0 ? `Attached file(s): ${filenames.join(', ')}` : '';
}

/**
 * Note appended to an attachment that `fileTokenLimit` cut, so the model knows it holds only
 * the start of the file and how much is missing, instead of answering as if it read it all.
 */
export function getTruncationNotice({
  filename,
  shownTokens,
  totalTokens,
  shownChars,
  totalChars,
}: {
  filename?: string | null;
  shownTokens: number;
  totalTokens: number;
  shownChars: number;
  totalChars: number;
}): string {
  return (
    `[Attachment truncated: "${filename ?? 'file'}" was cut to fit the context limit. ` +
    `Only the beginning was included: ${shownTokens} of ${totalTokens} tokens ` +
    `(${shownChars} of ${totalChars} characters). The rest of the file was not provided; ` +
    'tell the user the content was cut before answering about the whole file.]'
  );
}

/**
 * Tokens reserved per attachment for its `# "file"` header and truncation marker, so the
 * turn's formatted context stays inside the budget the file texts were cut to.
 */
export const FILE_CONTEXT_OVERHEAD_TOKENS = 128;

/**
 * The context window that text shared by several agents must fit: the smallest known one among
 * them, so a file sized for the largest model does not overflow a smaller one in the same graph.
 * `undefined` when no recipient reports a window, which keeps the legacy per-file limit.
 */
export function resolveRecipientContextWindow(
  windows: Iterable<number | null | undefined>,
): number | undefined {
  let smallest: number | undefined;
  for (const window of windows) {
    if (window == null || !Number.isFinite(window) || window <= 0) {
      continue;
    }
    smallest = smallest == null ? window : Math.min(smallest, window);
  }
  return smallest;
}

/**
 * Max-min fair split: the smallest needs are met whole, and what is left goes in equal shares
 * to the larger ones, so a short note is never cut because a long paste shares its turn.
 */
function shareBudget(needs: readonly number[], budget: number): number[] {
  const order = needs.map((_, index) => index).sort((a, b) => needs[a] - needs[b]);
  const limits = needs.map(() => 0);
  let remaining = Math.max(0, budget);
  order.forEach((index, position) => {
    const share = Math.floor(remaining / (order.length - position));
    const limit = Math.min(needs[index], share);
    limits[index] = limit;
    remaining -= limit;
  });
  return limits;
}

/**
 * The text budget a turn's attachments share inside one context window: `ratio` of it, raised to
 * the legacy total when that is larger, and never above `ceiling` of it. Whatever the ceiling, it
 * also leaves out what the pruner needs beside the files: its own headroom
 * (`DEFAULT_RESERVE_RATIO`), the `reservedTokens` already measured for the turn (instructions,
 * tool schemas, typed text, reply), the `unmeasuredTokens` margin for context the run adds later
 * and the per-file marker reserve. Never negative.
 */
function windowBudget({
  contextTokens,
  reservedTokens,
  unmeasuredTokens,
  fileCount,
  legacyTotal,
  ratio,
  ceiling,
}: {
  contextTokens: number;
  reservedTokens: number;
  unmeasuredTokens: number;
  fileCount: number;
  legacyTotal: number;
  ratio: number;
  ceiling: number;
}): number {
  const markers = fileCount * FILE_CONTEXT_OVERHEAD_TOKENS;
  const wanted = Math.max(Math.floor(contextTokens * ratio), legacyTotal);
  const headroom = Math.floor(contextTokens * (1 - DEFAULT_RESERVE_RATIO));
  const fit = headroom - reservedTokens - unmeasuredTokens - markers;
  const cap = ceiling > 0 ? Math.min(fit, Math.floor(contextTokens * ceiling) - markers) : fit;
  return Math.max(0, Math.min(wanted, cap));
}

/** An attachment whose extracted text may reach the model as file context. */
export type TextContextAttachment = Pick<TFile, 'text' | 'filename'> & {
  source?: string;
  llmDeliveryPath?: string;
};

/** The attachments `extractFileContext` delivers as text: text sources and text deliveries. */
export function selectTextAttachments<T extends TextContextAttachment>(
  attachments: readonly T[],
): (T & { text: string })[] {
  return attachments.filter(
    (file): file is T & { text: string } =>
      file.llmDeliveryPath !== 'none' &&
      (file.llmDeliveryPath === 'text' ||
        (file.source ?? FileSources.local) === FileSources.text) &&
      Boolean(file.text),
  );
}

/** Token counts of the attachments `extractFileContext` would deliver, in their order. */
export function countTextAttachmentTokens(
  attachments: readonly TextContextAttachment[],
  tokenCountFn: TokenCountFn,
): Promise<number[]> {
  return Promise.all(selectTextAttachments(attachments).map((file) => tokenCountFn(file.text)));
}

/**
 * Token limit for each of a turn's text attachments, in the order of `tokenCounts`.
 *
 * Without a known context window this is the legacy behavior: every file is capped at
 * `fileTokenLimit` on its own. With one, the turn's attachments share a single budget:
 * `fileTokenContextRatio` of the window, raised to the legacy total (each file at
 * `fileTokenLimit`) when that is larger, and never above `fileTokenContextCeiling` of the window.
 * The split keeps small files whole. An explicit `fileTokenLimit` (request body, preset or
 * `fileConfig`) still caps each file. Returns `undefined` when the limit disables extraction.
 *
 * `maxContextTokens` is the window of the agent that answers the turn, `reservedTokens` what
 * that turn already spends besides the files and `unmeasuredTokens` the margin for what the run
 * adds after sizing (see `windowBudget`). `recipientContextTokens`,
 * the smallest window among other agents that receive the same text, narrows each file only down
 * to its legacy limit: a smaller agent in the graph never reads less than before budgets existed.
 *
 * `peerTokenCounts` are the other text attachments the same agent reads this turn, delivered on
 * another path (shared text in the user turn, exclusive text in its run context). They take part
 * in the split, so both paths share one budget, and only the limits for `tokenCounts` return.
 */
export function allocateFileTokenLimits({
  tokenCounts,
  req,
  maxContextTokens,
  reservedTokens = 0,
  unmeasuredTokens = 0,
  recipientContextTokens,
  peerTokenCounts = [],
}: {
  tokenCounts: readonly number[];
  req?: ServerRequest;
  maxContextTokens?: number;
  reservedTokens?: number;
  unmeasuredTokens?: number;
  recipientContextTokens?: number;
  peerTokenCounts?: readonly number[];
}): number[] | undefined {
  const limits = allocateTurnLimits({
    tokenCounts: [...tokenCounts, ...peerTokenCounts],
    req,
    maxContextTokens,
    reservedTokens,
    unmeasuredTokens,
    recipientContextTokens,
  });
  return limits?.slice(0, tokenCounts.length);
}

function allocateTurnLimits({
  tokenCounts,
  req,
  maxContextTokens,
  reservedTokens,
  unmeasuredTokens,
  recipientContextTokens,
}: {
  tokenCounts: readonly number[];
  req?: ServerRequest;
  maxContextTokens?: number;
  reservedTokens: number;
  unmeasuredTokens: number;
  recipientContextTokens?: number;
}): number[] | undefined {
  const explicitLimit = req?.body?.fileTokenLimit ?? req?.config?.fileConfig?.fileTokenLimit;
  const fileConfig = mergeFileConfig(req?.config?.fileConfig);
  const perFileLimit = explicitLimit ?? fileConfig.fileTokenLimit;
  if (!perFileLimit) {
    return undefined;
  }

  const legacyLimits = tokenCounts.map((count) => Math.min(count, perFileLimit));
  const contextTokens =
    maxContextTokens && maxContextTokens > 0 ? maxContextTokens : recipientContextTokens;
  if (!contextTokens || contextTokens <= 0) {
    return legacyLimits;
  }

  const shape = {
    fileCount: tokenCounts.length,
    legacyTotal: legacyLimits.reduce((sum, limit) => sum + limit, 0),
    ratio: fileConfig.fileTokenContextRatio ?? 0,
    ceiling: fileConfig.fileTokenContextCeiling ?? 0,
  };
  const needs =
    explicitLimit != null ? legacyLimits : tokenCounts.map((count) => Math.max(0, count));
  const limits = shareBudget(
    needs,
    windowBudget({ contextTokens, reservedTokens, unmeasuredTokens, ...shape }),
  );
  if (!recipientContextTokens || recipientContextTokens >= contextTokens) {
    return limits;
  }

  const recipientLimits = shareBudget(
    needs,
    windowBudget({
      contextTokens: recipientContextTokens,
      reservedTokens: 0,
      unmeasuredTokens: 0,
      ...shape,
    }),
  );
  return limits.map((limit, index) =>
    Math.min(limit, Math.max(recipientLimits[index], legacyLimits[index])),
  );
}

/**
 * Extracts text context from attachments and returns formatted text.
 * This handles text that was already extracted from files (OCR, transcriptions, document text, etc.)
 * @param params - The parameters object
 * @param params.attachments - Array of file attachments
 * @param params.req - Express request object for config access
 * @param params.tokenCountFn - Function to count tokens in text
 * @param params.maxContextTokens - The effective context window of the agent that answers the
 *   turn; the turn's attachments share a budget sized from it
 * @param params.reservedTokens - What the answering agent's turn spends besides the files:
 *   instructions, tool schemas, typed text and the reply
 * @param params.unmeasuredTokens - Margin for context the run adds after the files are sized
 * @param params.peerTokenCounts - Token counts of the other text attachments the same agent
 *   reads this turn on another path; they share the budget
 * @param params.recipientContextTokens - The smallest window among other agents that receive the
 *   same text; it narrows each file down to the legacy limit, never below
 * @returns The formatted file context text, or undefined if no text found
 */
export async function extractFileContext({
  attachments,
  req,
  tokenCountFn,
  maxContextTokens,
  reservedTokens,
  unmeasuredTokens,
  recipientContextTokens,
  peerTokenCounts,
}: {
  attachments: readonly TextContextAttachment[];
  req?: ServerRequest;
  tokenCountFn: TokenCountFn;
  maxContextTokens?: number;
  reservedTokens?: number;
  unmeasuredTokens?: number;
  recipientContextTokens?: number;
  peerTokenCounts?: readonly number[];
}): Promise<string | undefined> {
  if (!attachments || attachments.length === 0) {
    return undefined;
  }

  const textFiles = selectTextAttachments(attachments);
  if (textFiles.length === 0) {
    return undefined;
  }

  const tokenCounts = await Promise.all(textFiles.map((file) => tokenCountFn(file.text)));
  const tokenLimits = allocateFileTokenLimits({
    tokenCounts,
    req,
    maxContextTokens,
    reservedTokens,
    unmeasuredTokens,
    recipientContextTokens,
    peerTokenCounts,
  });
  if (!tokenLimits) {
    // If no token limit, return undefined (no processing)
    return undefined;
  }

  let resultText = '';

  for (const [index, file] of textFiles.entries()) {
    const { text: limitedText, ...counts } = await processTextWithTokenLimit({
      text: file.text,
      tokenLimit: tokenLimits[index],
      tokenCountFn,
      originalTokenCount: tokenCounts[index],
    });

    const notice = counts.wasTruncated
      ? `\n\n${getTruncationNotice({
          filename: file.filename,
          shownTokens: counts.tokenCount,
          totalTokens: counts.originalTokenCount,
          shownChars: limitedText.length,
          totalChars: file.text.length,
        })}`
      : '';
    if (counts.wasTruncated) {
      logger.debug(
        `[extractFileContext] Text content truncated for file: ${file.filename} due to token limits`,
      );
    }

    resultText += `${!resultText ? 'Attached document(s):\n```md' : '\n\n---\n\n'}# "${file.filename}"\n${limitedText}${notice}\n`;
  }

  if (resultText) {
    resultText += '\n```';
    return resultText;
  }

  return undefined;
}
