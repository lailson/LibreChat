import type { TInterfaceConfig } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';

export type PolicyConfigKey = 'cookiesPolicy' | 'termsOfService' | 'privacyPolicy';

export type TPolicyConfig = NonNullable<TInterfaceConfig[PolicyConfigKey]>;

export interface PolicyDescriptor {
  configKey: PolicyConfigKey;
  titleKey: TranslationKeys;
}

export const policyDescriptors: Record<string, PolicyDescriptor> = {
  cookies: { configKey: 'cookiesPolicy', titleKey: 'com_ui_cookies_policy' },
  tos: { configKey: 'termsOfService', titleKey: 'com_ui_terms_of_service' },
  privacy: { configKey: 'privacyPolicy', titleKey: 'com_ui_privacy_policy' },
};

export type PolicyResolution =
  | { kind: 'external'; url: string; newTab: boolean }
  | { kind: 'internal' }
  | { kind: 'none' };

export const normalizePolicyContent = (raw: TPolicyConfig['modalContent']): string => {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Array.isArray(raw)) {
    return raw.join('\n');
  }
  return '';
};

/**
 * Resolves the page/menu target for a policy, driven by the explicit `external`
 * toggle in `librechat.yaml`. This is independent of the terms acceptance modal
 * (`modalContent`); the dedicated page renders `pageContent`.
 * - `external: true` → link/redirect to `externalUrl`; if `externalUrl` is
 *   unset the policy is misconfigured, so we fail open with `none` and the
 *   entry disappears from menus/pages (a visible signal of the mistake).
 * - otherwise → render the internal page when `pageContent` exists, else fall
 *   back to `externalUrl` (legacy external-only configs), else `none`.
 */
export const resolvePolicy = (policy: TPolicyConfig | undefined): PolicyResolution => {
  if (policy == null) {
    return { kind: 'none' };
  }

  const asExternal = (): PolicyResolution =>
    policy.externalUrl != null
      ? { kind: 'external', url: policy.externalUrl, newTab: policy.openNewTab === true }
      : { kind: 'none' };

  if (policy.external === true) {
    return asExternal();
  }
  if (normalizePolicyContent(policy.pageContent) !== '') {
    return { kind: 'internal' };
  }
  return asExternal();
};
