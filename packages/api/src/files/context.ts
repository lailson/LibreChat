import { logger } from '@librechat/data-schemas';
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
 * Token budget for one attachment's extracted text.
 *
 * An explicit `fileTokenLimit` (request body, preset, or `fileConfig`) wins. Otherwise the budget
 * is `fileTokenContextRatio` of the model's context window, never below the default
 * `fileTokenLimit`, so a 1M-token model reads a long paste whole instead of its first 100k tokens.
 * The per-turn `fileContextCharLimit` still caps the aggregate.
 */
export function resolveFileTokenLimit({
  req,
  maxContextTokens,
}: {
  req?: ServerRequest;
  maxContextTokens?: number;
}): number | undefined {
  const explicitLimit = req?.body?.fileTokenLimit ?? req?.config?.fileConfig?.fileTokenLimit;
  if (explicitLimit != null) {
    return explicitLimit;
  }

  const fileConfig = mergeFileConfig(req?.config?.fileConfig);
  const floor = fileConfig.fileTokenLimit;
  const ratio = fileConfig.fileTokenContextRatio ?? 0;
  if (!floor || !maxContextTokens || maxContextTokens <= 0 || ratio <= 0) {
    return floor;
  }
  return Math.max(floor, Math.floor(maxContextTokens * ratio));
}

/**
 * Extracts text context from attachments and returns formatted text.
 * This handles text that was already extracted from files (OCR, transcriptions, document text, etc.)
 * @param params - The parameters object
 * @param params.attachments - Array of file attachments
 * @param params.req - Express request object for config access
 * @param params.tokenCountFn - Function to count tokens in text
 * @param params.maxContextTokens - The model's effective context window, used to size the per-file limit
 * @returns The formatted file context text, or undefined if no text found
 */
export async function extractFileContext({
  attachments,
  req,
  tokenCountFn,
  maxContextTokens,
}: {
  attachments: readonly (Pick<TFile, 'text' | 'filename'> & {
    source?: string;
    llmDeliveryPath?: string;
  })[];
  req?: ServerRequest;
  tokenCountFn: TokenCountFn;
  maxContextTokens?: number;
}): Promise<string | undefined> {
  if (!attachments || attachments.length === 0) {
    return undefined;
  }

  const fileTokenLimit = resolveFileTokenLimit({ req, maxContextTokens });

  if (!fileTokenLimit) {
    // If no token limit, return undefined (no processing)
    return undefined;
  }

  let resultText = '';

  for (const file of attachments) {
    const source = file.source ?? FileSources.local;
    if (file.llmDeliveryPath === 'none') {
      continue;
    }

    const hasTextDelivery = file.llmDeliveryPath === 'text' || source === FileSources.text;
    if (hasTextDelivery && file.text) {
      const { text: limitedText, ...counts } = await processTextWithTokenLimit({
        text: file.text,
        tokenLimit: fileTokenLimit,
        tokenCountFn,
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
  }

  if (resultText) {
    resultText += '\n```';
    return resultText;
  }

  return undefined;
}
