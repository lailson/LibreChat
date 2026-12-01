import type { TranslationKeys } from '~/hooks';
import { getShareOfferErrorCode } from '~/data-provider';

/** Stable server codes of a refused permission update that the dialog explains in its own words. */
const FAILURE_KEYS: Record<string, TranslationKeys> = {
  PUBLIC_SHARE_ADMIN_ONLY: 'com_ui_share_admin_only',
};

/** The copy for a failed permission update: a known refusal by its code, anything else generic. */
export function permissionsFailureKey(error: unknown): TranslationKeys {
  const code = getShareOfferErrorCode(error);
  return (code != null ? FAILURE_KEYS[code] : undefined) ?? 'com_ui_permissions_failed_update';
}
