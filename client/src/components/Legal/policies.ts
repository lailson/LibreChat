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
