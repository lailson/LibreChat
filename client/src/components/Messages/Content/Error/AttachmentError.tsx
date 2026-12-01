import { useTranslation } from 'react-i18next';
import { ErrorTypes } from 'librechat-data-provider';
import type { ErrorRendererProps } from './parts';
import type { TranslationKeys } from '~/hooks';
import { ErrorBody, formatByteSizes, formatNumber, readNumber, readString } from './parts';
import { useLocalize } from '~/hooks';

const limitKeys: Record<string, TranslationKeys> = {
  count: 'com_error_attachment_limit_count',
  bytes: 'com_error_attachment_limit_bytes',
  extracted_text: 'com_error_attachment_limit_extracted_text',
};

/** Sizes read as `32.6 MB` in the app's language; counts and characters stay plain numbers. */
function formatLimitValues(
  json: ErrorRendererProps['json'],
  observed: number,
  limit: number,
  language?: string,
): { 0: string; 1: string } {
  if (readString(json, 'limitType') !== 'bytes') {
    return { 0: formatNumber(observed), 1: formatNumber(limit) };
  }
  const sizes = formatByteSizes(observed, limit, language);
  return { 0: sizes.observed, 1: sizes.limit };
}

/** A turn whose attachments the server refused before the model ran, by limit or by policy. */
export default function AttachmentError({ json }: ErrorRendererProps) {
  const localize = useLocalize();
  const { i18n } = useTranslation();

  if (readString(json, 'type') === ErrorTypes.ATTACHMENT_POLICY_UNSUPPORTED) {
    return localize('com_error_attachment_policy');
  }

  const key = limitKeys[readString(json, 'limitType') ?? ''];
  const observed = readNumber(json, 'observed');
  const limit = readNumber(json, 'limit');
  const headline =
    key != null && observed != null && limit != null
      ? localize(key, formatLimitValues(json, observed, limit, i18n?.language))
      : localize('com_error_attachment_limit_unknown');

  return (
    <ErrorBody>
      <p>{headline}</p>
      <p className="text-text-secondary">{localize('com_error_attachment_limit_next_steps')}</p>
    </ErrorBody>
  );
}
