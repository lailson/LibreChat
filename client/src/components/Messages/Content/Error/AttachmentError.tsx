import { ErrorTypes } from 'librechat-data-provider';
import type { ErrorRendererProps } from './parts';
import type { TranslationKeys } from '~/hooks';
import { ErrorBody, formatNumber, readNumber, readString } from './parts';
import { useLocalize } from '~/hooks';

const limitKeys: Record<string, TranslationKeys> = {
  count: 'com_error_attachment_limit_count',
  bytes: 'com_error_attachment_limit_bytes',
  extracted_text: 'com_error_attachment_limit_extracted_text',
};

/** A turn whose attachments the server refused before the model ran, by limit or by policy. */
export default function AttachmentError({ json }: ErrorRendererProps) {
  const localize = useLocalize();

  if (readString(json, 'type') === ErrorTypes.ATTACHMENT_POLICY_UNSUPPORTED) {
    return localize('com_error_attachment_policy');
  }

  const key = limitKeys[readString(json, 'limitType') ?? ''];
  const observed = readNumber(json, 'observed');
  const limit = readNumber(json, 'limit');
  const headline =
    key != null && observed != null && limit != null
      ? localize(key, { 0: formatNumber(observed), 1: formatNumber(limit) })
      : localize('com_error_attachment_limit_unknown');

  return (
    <ErrorBody>
      <p>{headline}</p>
      <p className="text-text-secondary">{localize('com_error_attachment_limit_next_steps')}</p>
    </ErrorBody>
  );
}
