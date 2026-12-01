import { ErrorTypes } from 'librechat-data-provider';
import type { ErrorRendererProps } from './parts';
import type { TranslationKeys } from '~/hooks';
import { ErrorBody, formatByteSize, formatNumber, readNumber, readString } from './parts';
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
  /** Sizes read as `32.6 MB`; counts and characters stay plain numbers. */
  const format = readString(json, 'limitType') === 'bytes' ? formatByteSize : formatNumber;
  const headline =
    key != null && observed != null && limit != null
      ? localize(key, { 0: format(observed), 1: format(limit) })
      : localize('com_error_attachment_limit_unknown');

  return (
    <ErrorBody>
      <p>{headline}</p>
      <p className="text-text-secondary">{localize('com_error_attachment_limit_next_steps')}</p>
    </ErrorBody>
  );
}
