import { useNavigate } from 'react-router-dom';
import { Cookie } from 'lucide-react';
import { LinkIcon } from '@librechat/client';

import type { TStartupConfig } from 'librechat-data-provider';
import type { PolicyConfigKey } from '~/components/Legal/policies';
import type { TranslationKeys } from '~/hooks';
import { resolvePolicy } from '~/components/Legal/policies';
import { useLocalize } from '~/hooks';

export interface PolicyLink {
  id: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}

interface PolicyMenuEntry {
  slug: string;
  configKey: PolicyConfigKey;
  titleKey: TranslationKeys;
  icon: React.ReactNode;
}

const policyMenu: PolicyMenuEntry[] = [
  {
    slug: 'privacy',
    configKey: 'privacyPolicy',
    titleKey: 'com_ui_privacy_policy',
    icon: <LinkIcon aria-hidden="true" />,
  },
  {
    slug: 'tos',
    configKey: 'termsOfService',
    titleKey: 'com_ui_terms_of_service',
    icon: <LinkIcon aria-hidden="true" />,
  },
  {
    slug: 'cookies',
    configKey: 'cookiesPolicy',
    titleKey: 'com_ui_cookies_policy',
    icon: <Cookie className="size-4" aria-hidden="true" />,
  },
];

const openExternal = (url: string, newTab: boolean) => {
  if (newTab) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  window.location.assign(url);
};

export default function usePolicyLinks(
  startupConfig: TStartupConfig | null | undefined,
): PolicyLink[] {
  const localize = useLocalize();
  const navigate = useNavigate();
  const iface = startupConfig?.interface;

  return policyMenu.flatMap((entry) => {
    const resolution = resolvePolicy(iface?.[entry.configKey]);
    if (resolution.kind === 'none') {
      return [];
    }

    const onClick =
      resolution.kind === 'external'
        ? () => openExternal(resolution.url, resolution.newTab)
        : () => navigate(`/policies/${entry.slug}`);

    return [{ id: entry.slug, label: localize(entry.titleKey), icon: entry.icon, onClick }];
  });
}
